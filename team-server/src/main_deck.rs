//! Placement and optional timing search for a profile deck or selected inventory teams.
mod normal;

use crate::calculation::serialize_build;
use bangdream_optimize_core::{
    hit_timing::{
        bounds::{TimingUpperCache, TimingUpperScratch},
        compiled::{TimingCompileCache, TimingScoreScratch},
        independent::JointTimeline,
        layouts::TimingLayouts,
        lazy_orders, replay,
        search::SearchError,
        ReplayInput, ReplayResult, ReplaySkill, REPLAY_FPS, TIMING_REVISION,
    },
    prepare_cards,
    scoring::{
        preparation::{selected_equipment, EquippedAreaItem, PreparedPowerCard},
        DeckPower, MemberPower, ScoringPower, ARITHMETIC_REVISION,
    },
    skill_shuffle::MaxScoreTeamOrder,
    AreaItemType, BuildResult, CalculationMetrics, EventBonus, EventType, HitTimingBuildResult,
    HitTimingSongResult, LiveVariant, PlayerConfig, PreparedCard, SelectedAreaItems, Server,
    SkillQueueNotice, SongBuildResult, StatValue,
};
use bangdream_optimize_data::{
    bestdori::timing_skill::TimingTeamCard,
    chart_from_bestdori, event_bonus, event_songs,
    timing_chart::time_distance::{
        TimeDistanceChart, TimeDistanceScoring, TIME_DISTANCE_PREPARATION_REVISION,
    },
    BestdoriData,
};
use bangdream_optimize_web_wasm::{calculate_payload, WebCalculationPayload};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeSet, HashMap},
    time::Instant,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
type MemberStats = HashMap<String, [u32; 3]>;

// An omitted field is the legacy format. Explicit null or partial stats must
// fail rather than silently falling back to growth estimates.
fn read_member_stats<'de, D: serde::Deserializer<'de>>(
    de: D,
) -> std::result::Result<Option<MemberStats>, D::Error> {
    MemberStats::deserialize(de).map(Some)
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MainDeck {
    /// Left to right in game. Position three is the captain and encore.
    card_ids: [u32; 5],
    /// Per-card [performance, technique, visual] before items and event buffs.
    #[serde(default, deserialize_with = "read_member_stats", skip_serializing)]
    member_stats: Option<MemberStats>,
    /// Optional one-based display hint; all medley charts are evaluated.
    #[serde(default = "first_slot")]
    slot: usize,
}

/// One regular solver recommendation per song, in physical slot order.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TimingTeams {
    teams: Vec<[u32; 5]>,
    items: SelectedAreaItems,
    /// Legacy activation orders are validated against their supplied layouts.
    skill_orders: Option<Vec<[u32; 5]>>,
}

pub enum FixedTeams {
    Main(MainDeck),
    Selected(TimingTeams),
}

fn first_slot() -> usize {
    1
}

// The grouped inventory chooser assumes a full set, but the profile contains
// the actual installed pieces. A missing piece cannot cancel another bonus.
fn equipped(
    data: &BestdoriData,
    player: &PlayerConfig,
    server: Server,
) -> Result<(Vec<EquippedAreaItem>, Value)> {
    let definitions = data.area_item_definitions(server)?;
    let mut equipment = Vec::new();
    let mut bands = BTreeSet::new();
    let mut attributes = BTreeSet::new();
    let mut magazine = None;
    for (key, config) in &player.area_item {
        if config.level == 0 {
            continue;
        }
        let id = key.parse::<u32>()?;
        let def = definitions.get(&id).ok_or("缺少主队区域道具资料")?;
        let target = def.target_key()?;
        match def.item_type() {
            AreaItemType::Band => {
                for band in target.split(',') {
                    bands.insert(band.parse::<u32>()?);
                }
            }
            AreaItemType::Attribute => {
                attributes.extend(target.split(',').map(str::to_owned));
            }
            AreaItemType::Magazine => {
                if magazine.replace(target).is_some() {
                    return Err("主队不能同时装备多本杂志".into());
                }
            }
        }
        equipment.push(EquippedAreaItem {
            item_id: id,
            band_ids: def.target_band_ids.clone(),
            attributes: def.target_attributes.clone(),
            percent_points: *def
                .percent_points
                .get(&config.level)
                .ok_or("区域道具等级无效")?,
        });
    }
    // Use the same accumulation order as the full-pool solver.
    equipment.sort_unstable_by_key(|item| item.item_id);
    let band = (!bands.is_empty()).then(|| {
        bands
            .iter()
            .map(u32::to_string)
            .collect::<Vec<_>>()
            .join(",")
    });
    let attribute = (!attributes.is_empty()).then(|| {
        if attributes.contains("~all") {
            "~all".to_string()
        } else {
            attributes.into_iter().collect::<Vec<_>>().join(",")
        }
    });
    Ok((
        equipment,
        json!({ "band": band, "attribute": attribute, "magazine": magazine }),
    ))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OriginalPlacement {
    score: i32,
    max_score_path_count: u16,
    total_path_count: u16,
}

struct Placement {
    order: MaxScoreTeamOrder,
    deck: DeckPower,
    score: i32,
    original: OriginalPlacement,
}

fn materialize(
    compiler: &mut TimingCompileCache,
    input: &mut ReplayInput,
    score: u64,
    deck: &DeckPower,
) -> Result<ReplayResult> {
    input.power = deck.scoring().value();
    let witness = compiler
        .prepare(&input.skills)?
        .materialize(deck.scoring())?;
    let result = JointTimeline::simplest_maximum(input, &vec![None; input.notes.len()], &witness)?;
    input.hit_frames.clone_from(&result.hit_frames);
    input.hit_order.clone_from(&result.hit_order);
    if result.total != score || replay(input)? != result {
        return Err("微操结果无法精确回放".into());
    }
    Ok(result)
}

/// The native solver visits all 120 layouts, returning the first one tied
/// on both score and total winning paths. Give the solver a stable index
/// order, independent of whether the cards came from a profile or a run.
fn optimize_placement(
    mut input: ReplayInput,
    team: &PreparedTeam,
    actual_skills: &[ReplaySkill; 5],
) -> Result<(Placement, ReplayInput, ReplayResult)> {
    let mut indices = [0, 1, 2, 3, 4];
    indices.sort_unstable_by_key(|&i| team.card_ids[i]);
    let cards = indices.map(|i| team.card_ids[i]);
    let skills = indices.map(|i| actual_skills[i].clone());
    let members = indices.map(|i| team.members[i]);

    // Recompute the actual f32 power in each physical layout. A different
    // accumulation order can change the score even with the same five cards.
    let axes = members.map(MemberPower::final_parameters);
    let layouts = TimingLayouts::for_skills(&skills, |layout| {
        ScoringPower::from_member_parameters(&layout.map(|i| axes[i]))
    })?;
    let requests = layouts.requests();
    let sequence = |i: usize| requests[i].slots.map(|slot| skills[slot].clone());
    // Compare the original physical order using its own power bits.
    let original_power = DeckPower::from_members(&team.members)?.scoring();
    let mut original_ids = HashMap::new();
    let mut bounds = vec![0; requests.len()];
    let mut upper_cache = TimingUpperCache::new(&input);
    let mut upper_scratch = TimingUpperScratch::default();
    for group in layouts.configurations() {
        let current = sequence(group[0]);
        let bound = upper_cache.prepare(&current)?;
        for &i in group {
            bounds[i] = bound.score(requests[i].power, &mut upper_scratch)?;
            if requests[i].power == original_power {
                original_ids.insert(current.each_ref().map(ReplaySkill::cache_key), i);
            }
        }
    }

    // Share exact scores between the global and original-layout searches.
    // A request identifies a complete skill sequence and exact power bits.
    let mut compiler = TimingCompileCache::new(&input, Default::default());
    let mut scratch = TimingScoreScratch::default();
    let mut scores = vec![None; requests.len()];
    let mut score = |i: usize| -> std::result::Result<u64, SearchError> {
        if let Some(value) = scores[i] {
            return Ok(value);
        }
        let value = compiler
            .prepare_for_score(&sequence(i))?
            .score(requests[i].power, &mut scratch)?;
        scores[i] = Some(value);
        Ok(value)
    };
    let best = layouts.maximize(&bounds, |i, _| score(i))?;
    let orders = lazy_orders::reachable_orders();
    let original = {
        let original_requests = orders
            .iter()
            .map(|order| {
                let key = order.slots.map(|i| actual_skills[i].cache_key());
                original_ids.get(&key).copied().ok_or("缺少原站位技能顺序")
            })
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let original_bounds: Vec<_> = original_requests.iter().map(|&i| bounds[i]).collect();
        lazy_orders::maximize(&original_bounds, |i| score(original_requests[i]))?
    };

    let layout = best.recommended_layout;
    let deck = DeckPower::from_members(&layout.map(|i| members[i]))?;
    if requests[best.chosen_request].power != deck.scoring() {
        return Err("推荐站位的计分综合力与求解结果不一致".into());
    }
    // Equal skills can share a numerical request, but the displayed card IDs
    // and the probability of the chosen activation must use the real layout.
    let chosen = orders
        .iter()
        .find(|order| order.slots.map(|slot| layout[slot]) == best.chosen_slots)
        .ok_or("推荐站位无法触发该技能顺序")?;
    input.skills = best.chosen_slots.map(|i| skills[i].clone()).to_vec();
    let result = materialize(&mut compiler, &mut input, best.score, &deck)?;
    let order = MaxScoreTeamOrder {
        recommended_team_card_ids: layout.map(|i| cards[i]),
        skill_order_card_ids: std::array::from_fn(|i| cards[best.chosen_slots[i]]),
        skill_order_path_count: chosen.paths,
        max_score_path_count: best.max_score_path_count,
        optimal_order_count: best.optimal_order_count.try_into()?,
        total_path_count: best.total_path_count,
    };
    let placement = Placement {
        order,
        deck,
        score: result.total.try_into()?,
        original: OriginalPlacement {
            score: original.score.try_into()?,
            max_score_path_count: original.max_score_path_count,
            total_path_count: original.total_path_count,
        },
    };
    Ok((placement, input, result))
}

struct PreparedTeam {
    card_ids: [u32; 5],
    members: [MemberPower; 5],
    cards: [PreparedCard; 5],
}

impl PreparedTeam {
    fn new(
        card_ids: [u32; 5],
        member_stats: Option<&MemberStats>,
        data: &BestdoriData,
        player: &PlayerConfig,
        bonus: &EventBonus,
        equipment: &[EquippedAreaItem],
    ) -> Result<Self> {
        let definitions = card_ids
            .iter()
            .map(|&id| {
                data.card_definition(id).or_else(|error| {
                    player
                        .custom_cards
                        .get(&id.to_string())
                        .filter(|c| c.enabled && c.definition.card_id == id)
                        .map(|c| c.definition.clone())
                        .ok_or(error)
                })
            })
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let mut cards = prepare_cards(
            &definitions,
            &player.card_list,
            &player.character_bouns,
            bonus,
        )?;
        if cards
            .iter()
            .map(|c| c.character_id)
            .collect::<BTreeSet<_>>()
            .len()
            != 5
        {
            return Err("每支队伍需要五名不同角色".into());
        }
        if let Some(stats) = member_stats {
            if stats.len() != cards.len() {
                return Err("主队三围必须与五张卡牌一一对应".into());
            }
            for card in &mut cards {
                let values = stats
                    .get(&card.card_id.to_string())
                    .ok_or("主队三围与卡牌不匹配")?;
                if values.contains(&0) {
                    return Err("主队卡牌三围必须为正整数".into());
                }
                // Card.calcStat already includes individual growth. Rebuild
                // event modifiers below, including the axis-specific bonus.
                let [performance, technique, visual] = values.map(f64::from);
                card.stat = StatValue {
                    performance,
                    technique,
                    visual,
                };
            }
        }
        let members: [MemberPower; 5] = cards
            .iter()
            .map(|c| Ok(PreparedPowerCard::new(c, bonus)?.power(equipment)?))
            .collect::<Result<Vec<_>>>()?
            .try_into()
            .map_err(|_| "队伍成员数量错误")?;
        Ok(Self {
            card_ids,
            members,
            cards: cards.try_into().map_err(|_| "队伍成员数量错误")?,
        })
    }

    fn timing_skills(&self, data: &BestdoriData, server: Server) -> Result<[ReplaySkill; 5]> {
        Ok(data
            .hit_timing_team_skills(
                server,
                &std::array::from_fn(|i| TimingTeamCard {
                    card_id: self.cards[i].card_id,
                    skill_level: self.cards[i].skill_level,
                }),
            )?
            .map(|resolved| resolved.skill))
    }
}

// Both the selected-team endpoint and the full inventory solver use grouped
// equipment. The order of the items matters to native floating-point scoring.
fn inventory_equipment(
    data: &BestdoriData,
    player: &PlayerConfig,
    server: Server,
    items: &SelectedAreaItems,
) -> Result<Vec<EquippedAreaItem>> {
    let mut order = player
        .area_item
        .keys()
        .map(|id| id.parse::<u32>())
        .collect::<std::result::Result<Vec<_>, _>>()?;
    order.sort_unstable();
    Ok(selected_equipment(
        &player.area_item,
        &data.area_item_definitions(server)?,
        items,
        &order,
    )?)
}

// Joint optimization selects the roster and equipment itself. Compute the
// ordinary score only for those winners, never by searching the pool again.
pub(crate) fn joint_timing(input: WebCalculationPayload) -> Result<Value> {
    let mut data = BestdoriData::from_values(
        input.cards.clone(),
        input.characters.clone(),
        input.skills.clone(),
        input.area_items.clone(),
    )?;
    data.apply_repairs(
        input.cards_fix.clone(),
        input.skills_fix.clone(),
        input.area_items_fix.clone(),
    )?;
    let mut player = input.player.clone();
    player.card_list =
        bangdream_optimize_data::custom_cards::calculation_card_configs(&input.player);
    let server = input.server;
    let bonus = event_bonus(&input.event)?;
    let raw = input
        .charts
        .iter()
        .map(|c| c.data.clone())
        .collect::<Vec<_>>();
    let build = calculate_payload(input)?;
    let timing = build.hit_timing.as_ref().ok_or("缺少击打优化回放")?;
    let equipment = inventory_equipment(
        &data,
        &player,
        server,
        build.items.as_ref().ok_or("缺少击打优化道具")?,
    )?;
    let mut baselines = Vec::with_capacity(build.songs.len());
    for ((song, witness), raw) in build.songs.iter().zip(&timing.songs).zip(raw) {
        let ids = song
            .team_card_ids
            .as_slice()
            .try_into()
            .map_err(|_| "队伍成员数量错误")?;
        let team = PreparedTeam::new(ids, None, &data, &player, &bonus, &equipment)?;
        let input = &witness.input;
        let mut chart = chart_from_bestdori(input.play_level, &raw)?;
        chart.init(input.initial_combo.try_into()?, input.medley_combo)?;
        baselines.push(normal::placement(&chart, &team)?.score);
    }
    Ok(serialize_build(&build, &baselines))
}

impl FixedTeams {
    pub fn calculate(self, payload: WebCalculationPayload) -> Result<Value> {
        let start = Instant::now();
        let player = &payload.player;
        let event_id = payload
            .event_id
            .or(player.current_event)
            .ok_or("缺少活动编号")?;
        let event_type: EventType = serde_json::from_value(payload.event["eventType"].clone())?;
        let live = match event_type {
            EventType::Challenge => LiveVariant::ChallengeCp,
            EventType::Versus => LiveVariant::Versus,
            EventType::Medley => LiveVariant::Medley,
            _ => return Err("活动不支持击打计算".into()),
        };
        let medley = live == LiveVariant::Medley;
        let count = if medley { 3 } else { 1 };
        let songs = event_songs(player, event_id)?;
        if songs.len() != count
            || payload.charts.len() != count
            || songs
                .iter()
                .zip(&payload.charts)
                .any(|(s, c)| s.song_id != c.song_id || s.difficulty != c.difficulty)
        {
            return Err("击打选曲和谱面不一致".into());
        }
        if payload.options.hit_timing_ranges.is_some() {
            return Err("微操编辑暂时关闭".into());
        }
        let (team_ids, profile) = match &self {
            Self::Main(deck) => {
                if !(1..=count).contains(&deck.slot) {
                    return Err("主队击打曲位无效".into());
                }
                if player.card_list.len() != 5 {
                    return Err("主队需要五张不同的卡牌".into());
                }
                (std::slice::from_ref(&deck.card_ids), Some(deck))
            }
            Self::Selected(selected) => {
                if selected.teams.len() != count {
                    return Err("指定队伍数量与曲目数量不一致".into());
                }
                if let Some(orders) = &selected.skill_orders {
                    if orders.len() != count {
                        return Err("指定技能顺序数量与曲目数量不一致".into());
                    }
                    let reachable = lazy_orders::reachable_orders();
                    for (cards, first) in selected.teams.iter().zip(orders) {
                        if !reachable.iter().any(|order| {
                            order.slots[..5]
                                .iter()
                                .map(|&i| cards[i])
                                .eq(first.iter().copied())
                        }) {
                            return Err("指定技能顺序与队伍站位不匹配".into());
                        }
                    }
                }
                (selected.teams.as_slice(), None)
            }
        };
        let mut used = BTreeSet::new();
        for &id in team_ids.iter().flatten() {
            if !player.card_list.contains_key(&id.to_string()) || !used.insert(id) {
                return Err("指定队伍的卡牌不在卡池中或重复使用".into());
            }
        }
        let mut data = BestdoriData::from_values(
            payload.cards,
            payload.characters,
            payload.skills,
            payload.area_items,
        )?;
        data.apply_repairs(
            payload.cards_fix,
            payload.skills_fix,
            payload.area_items_fix,
        )?;
        let bonus = event_bonus(&payload.event)?;
        let (equipment, profile_items) = match &self {
            Self::Main(_) => {
                let (equipment, items) = equipped(&data, player, payload.server)?;
                (equipment, Some(items))
            }
            Self::Selected(selected) => (
                inventory_equipment(&data, player, payload.server, &selected.items)?,
                None,
            ),
        };
        let teams = team_ids
            .iter()
            .map(|&ids| {
                PreparedTeam::new(
                    ids,
                    profile.and_then(|deck| deck.member_stats.as_ref()),
                    &data,
                    player,
                    &bonus,
                    &equipment,
                )
            })
            .collect::<Result<Vec<_>>>()?;
        let card_count = teams.len() * 5;

        // With team membership and equipment fixed, the songs are independent
        // except for the preceding visible note count carried into scoring.
        let mut builds = Vec::with_capacity(count);
        let mut witnesses = Vec::with_capacity(count);
        let mut baselines = Vec::with_capacity(count);
        let mut originals = Vec::with_capacity(count);
        let mut skill_queue_notices = Vec::new();
        let mut display = [0.0; 3];
        let mut total_score = 0_i32;
        let mut combo = 0;
        let timed = payload.options.hit_timing;
        for (i, (song, raw)) in songs.iter().zip(payload.charts).enumerate() {
            let team = &teams[if profile.is_some() { 0 } else { i }];
            let level = payload
                .songs
                .get(&song.song_id.to_string())
                .and_then(|s| s["difficulty"][song.difficulty.to_string()]["playLevel"].as_i64())
                .ok_or("缺少谱面等级")?;
            // Use exactly the ordinary (-n) scorer. It selects its own layout,
            // captain and legal skill order on the same five cards and gear.
            let mut standard = chart_from_bestdori(level.try_into()?, &raw.data)?;
            if standard.skill_node_count() != 6 || (medley && combo + standard.count > 9999) {
                return Err("谱面的技能数量或连击数无效".into());
            }
            standard.init(combo.try_into()?, medley)?;
            let ordinary = normal::placement(&standard, team)?;
            let mut skill_queue_risk = false;
            let Placement {
                order,
                deck,
                score,
                original,
            } = if timed {
                let chart = TimeDistanceChart::from_bestdori(&raw.data)?;
                if chart.skill_count() != 6 || (medley && combo + chart.note_count() > 9999) {
                    return Err("谱面的技能数量或连击数无效".into());
                }
                baselines.push(ordinary.score);
                let skills = team.timing_skills(&data, payload.server)?;
                let input = chart.input(TimeDistanceScoring {
                    power: DeckPower::from_members(&team.members)?.scoring().value(),
                    play_level: level.try_into()?,
                    skills: [0, 1, 2, 3, 4, 2].map(|i| skills[i].clone()).to_vec(),
                    initial_combo: combo.try_into()?,
                    medley_combo: medley,
                    fever: false,
                })?;
                combo += chart.note_count();
                let (placement, input, result) = optimize_placement(input, team, &skills)?;
                witnesses.push(HitTimingSongResult {
                    song_id: song.song_id,
                    difficulty: song.difficulty,
                    input,
                    result,
                });
                placement
            } else {
                combo += standard.count;
                let duration = team
                    .cards
                    .iter()
                    .map(|c| c.skill.duration)
                    .fold(0.0, f64::max);
                skill_queue_risk = standard.has_skill_queue_risk(duration)?;
                // Every legal activation is evaluated, including queued skill chains.
                if let Some(notice) = SkillQueueNotice::for_chart(song, &standard, duration, false)
                {
                    skill_queue_notices.push(notice);
                }
                ordinary
            };
            display[i] = deck.display_unrounded();
            originals.push(original);
            total_score = total_score.checked_add(score).ok_or("总分超出可用范围")?;
            builds.push(SongBuildResult {
                song_id: song.song_id,
                difficulty: song.difficulty,
                score,
                stat: deck.display_for_live(live)?,
                team_card_ids: order.recommended_team_card_ids.to_vec(),
                captain_card_id: order.recommended_team_card_ids[2],
                team_order: Some(order),
                skill_queue_risk,
            });
        }
        let (solver, items) = match &self {
            Self::Main(_) if !timed => ("normalMainDeck", None),
            Self::Main(_) => ("fixedMainDeck", None),
            Self::Selected(selected) => ("timingSelectedTeams", Some(selected.items.clone())),
        };
        let build = BuildResult {
            event_id,
            event_type,
            total_score,
            total_stat: if medley {
                DeckPower::display_total_values(display)?
            } else {
                builds[0].stat
            },
            scoring_revision: Some(ARITHMETIC_REVISION.to_owned()),
            skill_queue_notices,
            solver: Some(solver.to_owned()),
            items,
            songs: builds,
            metrics: Some(CalculationMetrics {
                card_count,
                song_count: count,
                item_combinations_before: 1,
                item_combinations_after: 1,
                total_elapsed_ms: start.elapsed().as_secs_f64() * 1000.0,
                ..Default::default()
            }),
            hit_timing: timed.then(|| HitTimingBuildResult {
                range_restrictions: None,
                timing_revision: TIMING_REVISION.to_owned(),
                preparation_revision: TIME_DISTANCE_PREPARATION_REVISION.to_owned(),
                model: "chartTimeVisibleNodes".to_owned(),
                fps: REPLAY_FPS,
                offset_frames: 0,
                complete: true,
                pool_card_count: card_count,
                equipment_combinations: 1,
                probability_semantics: "perOrderOptimized".to_owned(),
                songs: witnesses,
            }),
        };
        let mut output = serialize_build(&build, &baselines);
        if let Some(deck) = profile {
            // Profiles can have no magazine, unlike an inventory-selected set.
            output["items"] = json!(profile_items);
            output["mainDeck"] = json!(deck);
        }
        output["placementRevision"] = json!("canonical-v1");
        for (i, original) in originals.into_iter().enumerate() {
            output["songs"][i]["originalPlacement"] = json!(original);
        }
        Ok(output)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calculation::{Calculation, Mode};

    const CARDS: [u32; 5] = [126, 4, 118, 16, 102];
    const SORTED: [u32; 5] = [4, 16, 102, 118, 126];

    fn inventory_fixture() -> Value {
        serde_json::from_str(include_str!(
            "../../bangdream-optimize-portTsugu/crates/web-wasm/tests/fixtures/timing-medley.json"
        ))
        .unwrap()
    }

    fn fixture(event: &str) -> Value {
        let mut p = inventory_fixture();
        p["mainDeck"] = json!({ "cardIds": CARDS });
        p["event"]["eventType"] = json!(event);
        p["player"]["cardList"]
            .as_object_mut()
            .unwrap()
            .retain(|id, _| CARDS.contains(&id.parse().unwrap()));
        p["player"]["areaItem"] = json!({
            "1": {"level": 1}, "57": {"level": 1}, "80": {"level": 1},
            "3": {"level": 0}, "81": {"level": 0}
        });
        if event != "medley" {
            let id = p["eventId"].to_string();
            p["player"]["eventSongs"][&id]
                .as_array_mut()
                .unwrap()
                .truncate(1);
            p["charts"].as_array_mut().unwrap().truncate(1);
        }
        p
    }

    fn solve(p: Value) -> Result<Value> {
        serde_json::from_value::<Calculation>(p)?.run(Mode::Maximize)
    }

    fn normal_profile(event: &str) -> Value {
        let mut p = fixture(event);
        p["normalMainDeck"] = json!(true);
        p["options"]["hitTiming"] = json!(false);
        p
    }

    #[test]
    fn standard_baseline_counts_the_other_note_of_a_skill_chord() {
        let mut p = fixture("versus");
        // Make the first two notes simultaneous, on different lanes.
        p["charts"][0]["data"][3]["beat"] = p["charts"][0]["data"][2]["beat"].clone();
        let timed = solve(p.clone()).unwrap();
        let mut input: ReplayInput =
            serde_json::from_value(timed["hitTiming"]["songs"][0]["input"].clone()).unwrap();
        input.hit_frames = input.chart_reference_frames().unwrap();
        input.hit_order.clear();
        let zero_offset = replay(&input).unwrap().total;
        p["normalMainDeck"] = json!(true);
        p["options"]["hitTiming"] = json!(false);
        let ordinary = solve(p).unwrap();
        assert_eq!(timed["songs"][0]["baselineScore"], ordinary["totalScore"]);
        assert!(ordinary["totalScore"].as_u64().unwrap() > zero_offset);
    }

    #[test]
    fn normal_profile_matches_the_regular_solver_with_the_same_gear_and_cards() {
        for event in ["challenge", "versus"] {
            for stronger in [&[][..], &[4], &[2, 4]] {
                let mut p = normal_profile(event);
                for &index in stronger {
                    use_stronger_skill(&mut p, index);
                }
                let profile = solve(p.clone()).unwrap();
                p.as_object_mut().unwrap().remove("mainDeck");
                p.as_object_mut().unwrap().remove("normalMainDeck");
                let regular = solve(p).unwrap();
                assert_eq!(profile["solver"], "normalMainDeck");
                assert!(profile.get("hitTiming").is_none());
                assert!(profile["songs"][0].get("baselineScore").is_none());
                assert_eq!(profile["mainDeck"], json!({"cardIds": CARDS, "slot": 1}));
                assert_eq!(profile["totalScore"], regular["totalScore"]);
                assert_eq!(profile["totalStat"], regular["totalStat"]);
                assert_eq!(profile["items"], regular["items"]);
                for key in ["teamOrder", "captainCardId", "score", "stat"] {
                    assert_eq!(profile["songs"][0][key], regular["songs"][0][key]);
                }
            }
        }
    }

    #[test]
    fn normal_profile_medley_reuses_five_cards_and_inherits_combo() {
        let mut p = normal_profile("medley");
        use_stronger_skill(&mut p, 2);
        use_stronger_skill(&mut p, 4);
        p["mainDeck"]["slot"] = json!(3);
        let output = solve(p.clone()).unwrap();
        assert_eq!(output["totalScore"], 3_828_430);
        assert_eq!(output["metrics"]["cardCount"], 5);
        assert!(output.get("hitTiming").is_none());
        for (i, expected) in [1_275_622, 1_277_844, 1_274_964].into_iter().enumerate() {
            let song = &output["songs"][i];
            assert_eq!(song["score"], expected);
            assert_eq!(song["originalPlacement"]["score"], expected);
            assert_eq!(
                song["originalPlacement"]["maxScorePathCount"],
                [288, 288, 688][i]
            );
            assert_eq!(song["teamOrder"]["maxScorePathCount"], [632, 632, 860][i]);
            assert_eq!(song["teamCardIds"][2], song["captainCardId"]);
        }
        p["mainDeck"]["cardIds"] = output["songs"][0]["teamCardIds"].clone();
        let accepted = solve(p).unwrap();
        assert_eq!(
            accepted["songs"][0]["originalPlacement"]["maxScorePathCount"],
            632
        );
        assert_eq!(
            accepted["songs"][0]["teamOrder"],
            output["songs"][0]["teamOrder"]
        );
    }

    #[test]
    fn normal_profile_requires_an_explicit_consistent_maximize_request() {
        let mut p = normal_profile("versus");
        let job = serde_json::from_value::<Calculation>(p.clone()).unwrap();
        assert!(job.run(Mode::PtMaximize).is_err());
        p["options"]["hitTiming"] = json!(true);
        assert!(solve(p.clone()).is_err());
        p["options"]["hitTiming"] = json!(false);
        p.as_object_mut().unwrap().remove("mainDeck");
        assert!(solve(p).is_err());
    }

    #[test]
    fn selected_medley_uses_the_regular_teams_and_items_and_replays_with_combo() {
        let mut p = inventory_fixture();
        p["options"]["hitTiming"] = json!(false);
        let regular = solve(p.clone()).unwrap();
        let teams: Vec<[u32; 5]> = regular["songs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|song| {
                serde_json::from_value(song["teamOrder"]["recommendedTeamCardIds"].clone()).unwrap()
            })
            .collect();
        p["options"]["hitTiming"] = json!(true);
        let skill_orders: Vec<_> = regular["songs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|song| &song["teamOrder"]["skillOrderCardIds"])
            .collect();
        p["timingTeams"] =
            json!({"teams":teams, "items":regular["items"], "skillOrders":skill_orders});
        let result = solve(p).unwrap();
        assert_eq!(result["solver"], "timingSelectedTeams");
        assert_eq!(result["placementRevision"], "canonical-v1");
        assert!(result.get("mainDeck").is_none());
        assert_eq!(result["items"], regular["items"]);
        assert_eq!(result["totalStat"], regular["totalStat"]);
        assert_eq!(result["hitTiming"]["complete"], true);
        assert_eq!(result["hitTiming"]["poolCardCount"], 15);
        assert_eq!(result["hitTiming"]["equipmentCombinations"], 1);
        assert_eq!(result["songs"].as_array().unwrap().len(), 3);
        let mut combo = 0;
        let mut total = 0;
        for (i, team) in teams.iter().enumerate() {
            let song = &result["songs"][i];
            let order: MaxScoreTeamOrder =
                serde_json::from_value(song["teamOrder"].clone()).unwrap();
            assert_eq!(song["teamCardIds"], json!(order.recommended_team_card_ids));
            assert!(team
                .iter()
                .all(|id| order.recommended_team_card_ids.contains(id)));
            assert_eq!(song["captainCardId"], order.recommended_team_card_ids[2]);
            assert_eq!(song["stat"], regular["songs"][i]["stat"]);
            let original = &song["originalPlacement"];
            assert_eq!(original["totalPathCount"], 1024);
            assert!(
                (
                    song["score"].as_u64(),
                    song["teamOrder"]["maxScorePathCount"].as_u64()
                ) >= (
                    original["score"].as_u64(),
                    original["maxScorePathCount"].as_u64()
                )
            );
            let witness: HitTimingSongResult =
                serde_json::from_value(result["hitTiming"]["songs"][i].clone()).unwrap();
            assert!(witness.input.medley_combo);
            assert_eq!(witness.input.initial_combo, combo);
            assert_eq!(witness.result, replay(&witness.input).unwrap());
            assert_eq!(witness.result.total, song["score"].as_u64().unwrap());
            assert_eq!(result["baselineRevision"], "standard-v1");
            assert_eq!(song["baselineScore"], regular["songs"][i]["score"]);
            combo += witness.input.notes.len() as u32;
            total += witness.result.total;
        }
        assert_eq!(result["totalScore"], total);
    }

    #[test]
    fn selected_single_can_improve_the_captain_without_changing_items() {
        let mut p = fixture("challenge");
        use_stronger_skill(&mut p, 4);
        p.as_object_mut().unwrap().remove("mainDeck");
        p["player"]["areaItem"]["6"] = json!({"level":0}); // Same band as item 1.
        p["timingTeams"] = json!({
            "teams":[CARDS],
            "items":{"band":"1","attribute":"cool","magazine":"performance"}
        });
        let result = solve(p.clone()).unwrap();
        assert_eq!(result["solver"], "timingSelectedTeams");
        assert_eq!(result["songs"][0]["captainCardId"], CARDS[4]);
        assert_eq!(result["songs"][0]["teamOrder"]["maxScorePathCount"], 288);
        assert_eq!(
            result["songs"][0]["originalPlacement"]["maxScorePathCount"],
            1024
        );
        assert_eq!(
            result["hitTiming"]["songs"][0]["input"]["medleyCombo"],
            false
        );
        assert!(result.get("mainDeck").is_none());
        assert_eq!(result["items"], p["timingTeams"]["items"]);

        // An unowned part of a band set disables the other parts in the
        // inventory solver. A profile deck would use the installed piece.
        p["player"]["areaItem"]["1"]["level"] = json!(0);
        let disabled = solve(p).unwrap();
        assert_eq!(result["totalStat"], disabled["totalStat"]);
    }

    #[test]
    fn equal_score_and_odds_choose_the_same_layout_without_legacy_order_bias() {
        let mut p = fixture("versus");
        p.as_object_mut().unwrap().remove("mainDeck");
        let native = lazy_orders::reachable_orders();
        let preferred = native.iter().min_by_key(|o| o.paths).unwrap();
        let first: [u32; 5] = std::array::from_fn(|i| CARDS[preferred.slots[i]]);
        p["timingTeams"] = json!({
            "teams":[CARDS], "skillOrders":[first],
            "items":{"band":"1","attribute":"cool","magazine":"performance"}
        });
        let result = solve(p.clone()).unwrap();
        let song = &result["songs"][0];
        assert_eq!(song["teamCardIds"], json!(SORTED));
        assert_eq!(song["originalPlacement"]["score"], song["score"]);
        assert_eq!(song["originalPlacement"]["maxScorePathCount"], 1024);
        assert_eq!(song["teamOrder"]["maxScorePathCount"], 1024);
        assert_eq!(song["teamOrder"]["optimalOrderCount"], 96);
        p["timingTeams"]
            .as_object_mut()
            .unwrap()
            .remove("skillOrders");
        p["timingTeams"]["teams"] = json!([SORTED]);
        let canonical = solve(p).unwrap();
        assert_eq!(song, &canonical["songs"][0]);
    }

    #[test]
    fn identical_rosters_produce_the_same_profile_and_selected_timing_from_different_inputs() {
        let mut p = fixture("versus");
        use_stronger_skill(&mut p, 2);
        use_stronger_skill(&mut p, 4);
        let profile = solve(p.clone()).unwrap();
        assert_eq!(profile["placementRevision"], "canonical-v1");
        let recommended = &profile["songs"][0];
        assert_eq!(recommended["originalPlacement"]["maxScorePathCount"], 288);
        assert_eq!(recommended["teamOrder"]["maxScorePathCount"], 632);

        p.as_object_mut().unwrap().remove("mainDeck");
        p["timingTeams"] = json!({"teams":[CARDS], "items":profile["items"]});
        let same = solve(p.clone()).unwrap();
        assert_eq!(same["songs"][0], *recommended);
        p["timingTeams"]["teams"][0] = recommended["teamCardIds"].clone();
        let selected = solve(p).unwrap();
        let song = &selected["songs"][0];
        assert_eq!(song["originalPlacement"]["maxScorePathCount"], 632);
        assert_eq!(song["originalPlacement"]["score"], song["score"]);
        assert_eq!(song["teamOrder"], recommended["teamOrder"]);
        assert_eq!(song["score"], recommended["score"]);
        assert_eq!(
            profile["hitTiming"]["songs"],
            selected["hitTiming"]["songs"]
        );
        assert_eq!(profile["items"], selected["items"]);
    }

    #[test]
    fn invalid_selected_teams_never_trigger_other_solvers() {
        let mut p = inventory_fixture();
        p["timingTeams"] = json!({
            "teams":[CARDS, [131,146,151,1703,1713], [1725,1737,1754,1770,1779]],
            "items":{"band":"1","attribute":"cool","magazine":"performance"}
        });
        assert!(solve(p.clone()).is_ok());
        let mut malformed_orders = p.clone();
        malformed_orders["timingTeams"]["skillOrders"] = json!([CARDS]);
        assert!(solve(malformed_orders.clone()).is_err());
        // A card in the rightmost slot cannot trigger the fifth skill.
        malformed_orders["timingTeams"]["skillOrders"] = p["timingTeams"]["teams"].clone();
        assert!(solve(malformed_orders).is_err());
        for (path, value) in [
            ("/timingTeams", Value::Null),
            ("/timingTeams/teams", json!([CARDS])),
            ("/timingTeams/teams/1", json!([131, 146, 151, 1703])),
            ("/timingTeams/teams/1/1", json!(131)),
            ("/timingTeams/teams/2/1", json!(131)),
            ("/timingTeams/teams/2/1", json!(999999)),
            ("/timingTeams/items/band", json!("unavailable")),
            ("/options/hitTiming", json!(false)),
            ("/charts/1/songId", json!(0)),
        ] {
            let mut malformed = p.clone();
            *malformed.pointer_mut(path).unwrap() = value;
            assert!(solve(malformed).is_err(), "{path}");
        }
        let mut repeated_character = p.clone();
        // Card 4 and 1703 both represent character 1.
        repeated_character["timingTeams"]["teams"][0][0] = json!(1703);
        repeated_character["timingTeams"]["teams"][1][3] = json!(126);
        assert!(solve(repeated_character).is_err());
        let job = serde_json::from_value::<Calculation>(p.clone()).unwrap();
        assert!(job.run(Mode::PtMaximize).is_err());
        let mut profile = fixture("versus");
        profile["timingTeams"] = json!({"teams":[CARDS], "items":p["timingTeams"]["items"]});
        assert!(solve(profile).is_err());
    }

    #[test]
    fn tied_profiles_report_the_actual_input_and_stable_recommendation() {
        for event in ["challenge", "versus"] {
            let mut input = fixture(event);
            let output = solve(input.clone()).unwrap();
            assert_eq!(output["solver"], "fixedMainDeck");
            assert_eq!(output["mainDeck"], json!({"cardIds":CARDS, "slot":1}));
            assert_eq!(
                output["items"],
                json!({"band":"1","attribute":"cool","magazine":"performance"})
            );
            let song = &output["songs"][0];
            assert_eq!(song["teamCardIds"], json!(SORTED));
            assert_eq!(song["teamOrder"]["recommendedTeamCardIds"], json!(SORTED));
            assert_eq!(song["captainCardId"], SORTED[2]);
            assert_eq!(song["teamOrder"]["totalPathCount"], 1024);
            assert_eq!(song["originalPlacement"]["score"], song["score"]);
            assert_eq!(song["originalPlacement"]["maxScorePathCount"], 1024);
            assert_eq!(song["teamOrder"]["maxScorePathCount"], 1024);
            let order = &song["teamOrder"]["skillOrderCardIds"];
            assert!(lazy_orders::reachable_orders().iter().any(|candidate| {
                let ids = candidate.slots.map(|i| SORTED[i]);
                json!(&ids[..5]) == *order && ids[5] == SORTED[2]
            }));
            let witness: HitTimingSongResult =
                serde_json::from_value(output["hitTiming"]["songs"][0].clone()).unwrap();
            assert_eq!(witness.result, replay(&witness.input).unwrap());
            assert_eq!(witness.result.total, song["score"].as_u64().unwrap());
            assert_eq!(output["baselineRevision"], "standard-v1");
            assert_eq!(
                song["baselineScore"],
                solve(normal_profile(event)).unwrap()["totalScore"]
            );
            assert!(!witness.input.medley_combo);
            input["player"]["areaItem"] = json!({});
            let bare = solve(input).unwrap();
            assert_eq!(
                bare["items"],
                json!({"band":null,"attribute":null,"magazine":null})
            );
            assert!(bare["totalStat"].as_u64().unwrap() < output["totalStat"].as_u64().unwrap());
        }
    }

    fn use_stronger_skill(p: &mut Value, index: usize) {
        let id = CARDS[index].to_string();
        p["cards"][&id]["skillId"] = json!(67);
        p["player"]["cardList"][&id]["skillLevel"] = json!(1);
    }

    #[test]
    fn equal_high_scores_select_more_paths_then_keep_the_winner_on_resubmit() {
        let mut p = fixture("versus");
        use_stronger_skill(&mut p, 2);
        use_stronger_skill(&mut p, 4);
        let result = solve(p.clone()).unwrap();
        let song = &result["songs"][0];
        let original = &song["originalPlacement"];
        assert_eq!(original["score"], song["score"]);
        assert_eq!(original["totalPathCount"], 1024);
        assert_eq!(original["maxScorePathCount"], 288);
        assert_eq!(song["teamOrder"]["maxScorePathCount"], 632);
        assert_eq!(song["teamOrder"]["totalPathCount"], 1024);
        assert_eq!(result["mainDeck"]["cardIds"], json!(CARDS));
        assert_ne!(song["teamCardIds"], json!(CARDS));
        assert_eq!(
            song["teamCardIds"],
            song["teamOrder"]["recommendedTeamCardIds"]
        );
        p["mainDeck"]["cardIds"] = song["teamCardIds"].clone();
        let second = solve(p).unwrap();
        let accepted = &second["songs"][0];
        assert_eq!(accepted["teamCardIds"], song["teamCardIds"]);
        assert_eq!(accepted["originalPlacement"]["score"], song["score"]);
        assert_eq!(accepted["originalPlacement"]["maxScorePathCount"], 632);
        assert_eq!(accepted["teamOrder"]["maxScorePathCount"], 632);
    }

    #[test]
    fn a_higher_score_can_require_a_different_captain_and_lower_local_odds() {
        let mut p = fixture("challenge");
        use_stronger_skill(&mut p, 4);
        let result = solve(p).unwrap();
        let song = &result["songs"][0];
        let original = &song["originalPlacement"];
        assert!(song["score"].as_u64().unwrap() > original["score"].as_u64().unwrap());
        assert_eq!(original["maxScorePathCount"], 1024);
        assert_eq!(song["teamOrder"]["maxScorePathCount"], 288);
        let team: [u32; 5] = serde_json::from_value(song["teamCardIds"].clone()).unwrap();
        assert_eq!(team[2], CARDS[4]);
        assert_eq!(song["captainCardId"], team[2]);
        let order: MaxScoreTeamOrder = serde_json::from_value(song["teamOrder"].clone()).unwrap();
        assert_eq!(order.recommended_team_card_ids, team);
        assert!(lazy_orders::reachable_orders().iter().any(|candidate| {
            let ids = candidate.slots.map(|i| team[i]);
            ids[..5] == order.skill_order_card_ids
                && ids[5] == team[2]
                && candidate.paths == order.skill_order_path_count
        }));
        let hit: HitTimingSongResult =
            serde_json::from_value(result["hitTiming"]["songs"][0].clone()).unwrap();
        assert_eq!(replay(&hit.input).unwrap(), hit.result);
        assert_eq!(hit.result.total, song["score"].as_u64().unwrap());
    }

    #[test]
    fn medley_uses_one_team_and_carries_only_the_preceding_combo() {
        let mut p = fixture("medley");
        p["mainDeck"]["slot"] = json!(2);
        use_stronger_skill(&mut p, 2);
        use_stronger_skill(&mut p, 4);
        let output = solve(p).unwrap();
        assert_eq!(output["songs"].as_array().unwrap().len(), 3);
        let mut combo = 0;
        let mut total = 0;
        for i in 0..3 {
            let song = &output["songs"][i];
            let input = &output["hitTiming"]["songs"][i]["input"];
            assert_eq!(input["initialCombo"], combo);
            assert_eq!(input["medleyCombo"], true);
            assert_eq!(song["baselineScore"], [1_275_622, 1_277_844, 1_274_964][i]);
            assert_eq!(song["captainCardId"], song["teamCardIds"][2]);
            assert_eq!(song["teamOrder"]["maxScorePathCount"], [632, 632, 860][i]);
            assert_eq!(
                song["originalPlacement"]["maxScorePathCount"],
                [288, 288, 688][i]
            );
            assert_eq!(song["originalPlacement"]["score"], song["score"]);
            combo += input["notes"].as_array().unwrap().len();
            total += song["score"].as_u64().unwrap();
        }
        assert_eq!(output["totalScore"], total);
    }

    #[test]
    fn exact_member_stats_replace_growth_before_item_and_event_bonuses() {
        let mut p = fixture("versus");
        p["mainDeck"]["memberStats"] = json!({
            "4": [10000, 12000, 11000], "16": [10000, 12000, 11000],
            "102": [10000, 12000, 11000], "118": [10000, 12000, 11000],
            "126": [11000, 12000, 11000]
        });
        p["player"]["areaItem"] = json!({});
        p["event"]["attributes"] = json!([]);
        p["event"]["characters"] = json!([]);
        let bare = solve(p.clone()).unwrap();
        assert_eq!(bare["totalStat"], 166000);
        assert_eq!(bare["mainDeck"], json!({"cardIds": CARDS, "slot": 1}));

        // Only card 126 matches both bonuses: 50% of 34000 and 50% of 11000.
        p["event"]["attributes"] = json!([{"attribute":"cool","percent":10}]);
        p["event"]["characters"] = json!([{"characterId":7,"percent":20}]);
        p["player"]["areaItem"] = json!({"80":{"level":1}}); // +8% of 51000
        let boosted = solve(p.clone()).unwrap();
        p["normalMainDeck"] = json!(true);
        p["options"]["hitTiming"] = json!(false);
        let normal = solve(p).unwrap();
        assert_eq!(boosted["songs"][0]["baselineScore"], normal["totalScore"]);
        assert_eq!(normal["totalStat"], 192580);
        assert_eq!(normal["mainDeck"], json!({"cardIds": CARDS, "slot": 1}));
        assert_eq!(
            normal["items"],
            json!({"band":null,"attribute":null,"magazine":"performance"})
        );
        assert_eq!(boosted["totalStat"], 166000 + 17000 + 5500 + 4080);
        assert_eq!(boosted["hitTiming"]["songs"][0]["input"]["power"], 192580.0);
        assert_eq!(boosted["songs"][0]["teamCardIds"], json!(SORTED));
        assert_eq!(boosted["songs"][0]["captainCardId"], SORTED[2]);
        assert!(boosted["totalScore"].as_u64() > bare["totalScore"].as_u64());
    }

    #[test]
    fn malformed_member_stats_never_fall_back_to_estimates() {
        let mut p = fixture("challenge");
        p["mainDeck"]["memberStats"] = Value::Null;
        assert!(solve(p.clone()).is_err());
        p["mainDeck"]["memberStats"] = json!({});
        for id in CARDS {
            p["mainDeck"]["memberStats"][id.to_string()] = json!([10000, 12000, 11000]);
        }
        let stats = &mut p["mainDeck"]["memberStats"];
        stats.as_object_mut().unwrap().remove("126");
        assert!(solve(p.clone()).is_err());
        p["mainDeck"]["memberStats"]["999"] = json!([10000, 12000, 11000]);
        assert!(solve(p.clone()).is_err());
        p["mainDeck"]["memberStats"]
            .as_object_mut()
            .unwrap()
            .remove("999");
        for bad in [
            json!([1, 2]),
            json!([1, 2, 0]),
            json!([-1, 2, 3]),
            json!([1.5, 2, 3]),
        ] {
            p["mainDeck"]["memberStats"]["126"] = bad;
            assert!(solve(p.clone()).is_err());
        }
    }

    #[test]
    fn malformed_main_deck_never_falls_back_to_the_team_search() {
        let mut p = fixture("challenge");
        p["mainDeck"]["slot"] = json!(2);
        assert!(solve(p.clone()).is_err());
        p["mainDeck"]["slot"] = json!(1);
        p["options"]["hitTiming"] = json!(false);
        assert!(solve(p.clone()).is_err());
        p["options"]["hitTiming"] = json!(true);
        p["mainDeck"]["cardIds"][2] = json!(CARDS[1]);
        assert!(solve(p).is_err());
    }
}
