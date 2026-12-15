//! Normal (STANDARD) hits for an equipped profile. Use the same chart,
//! skill resolution and native shuffle weights as regular team building.
use super::{OriginalPlacement, Placement, PreparedTeam, Result};
use bangdream_optimize_core::{
    hit_timing::{layouts::physical_layouts, lazy_orders::reachable_orders},
    scoring::DeckPower,
    skill_shuffle::{MaxScoreTeamOrder, SHUFFLE_PATH_COUNT},
    Chart, SongMode, TeamCardSkill,
};
use std::{
    cmp::Reverse,
    collections::{hash_map::Entry, HashMap},
};

fn resolve_skills(team: &PreparedTeam) -> Result<[TeamCardSkill; 5]> {
    let cards = &team.cards;
    let band = cards[0].band_id;
    let attribute = cards[0].attribute;
    let mode = match (
        cards.iter().all(|card| card.band_id == band),
        cards.iter().all(|card| card.attribute == attribute),
    ) {
        (true, true) => SongMode::UnifiedBandAttribute(band, attribute),
        (true, false) => SongMode::UnifiedBand(band),
        (false, true) => SongMode::UnifiedAttribute(attribute),
        (false, false) => SongMode::Mixed,
    };
    cards
        .iter()
        .map(|card| mode.resolve_skill(card))
        .collect::<std::result::Result<Vec<_>, _>>()?
        .try_into()
        .map_err(|_| "队伍成员数量错误".into())
}

pub(super) fn placement(chart: &Chart, team: &PreparedTeam) -> Result<Placement> {
    let skills = resolve_skills(team)?;
    let orders = reachable_orders();
    let mut scores = HashMap::new();
    let mut original = None;
    let mut best = None;
    for layout in physical_layouts() {
        let deck = DeckPower::from_members(&layout.map(|i| team.members[i]))?;
        let power = deck.scoring();
        let ids = layout.map(|i| team.card_ids[i]);
        let mut order = MaxScoreTeamOrder {
            recommended_team_card_ids: ids,
            skill_order_card_ids: [0; 5],
            skill_order_path_count: 0,
            max_score_path_count: 0,
            optimal_order_count: 0,
            total_path_count: SHUFFLE_PATH_COUNT as u16,
        };
        let mut maximum = i32::MIN;
        let mut weighted_sum = 0_i64;
        for activation in &orders {
            // Identical activation sequences can share an exact score across
            // layouts only if the unrounded f32 power matches as well.
            let slots = activation.slots.map(|s| layout[s]);
            let score = match scores.entry((power.cache_key(), slots)) {
                Entry::Occupied(entry) => *entry.get(),
                Entry::Vacant(entry) => *entry.insert(chart.get_score(
                    &slots.map(|i| skills[i]),
                    power.value(),
                    chart.score_as_medley,
                )?),
            };
            weighted_sum += i64::from(score) * i64::from(activation.paths);
            if score > maximum {
                maximum = score;
                order.max_score_path_count = 0;
                order.optimal_order_count = 0;
                order.skill_order_path_count = 0;
            }
            if score == maximum {
                order.max_score_path_count += activation.paths;
                order.optimal_order_count += 1;
                let first = std::array::from_fn(|i| team.card_ids[slots[i]]);
                if (activation.paths, Reverse(first))
                    > (
                        order.skill_order_path_count,
                        Reverse(order.skill_order_card_ids),
                    )
                {
                    order.skill_order_path_count = activation.paths;
                    order.skill_order_card_ids = first;
                }
            }
        }
        if ids == team.card_ids {
            original = Some(OriginalPlacement {
                score: maximum,
                max_score_path_count: order.max_score_path_count,
                total_path_count: order.total_path_count,
            });
        }
        // Mirror skill_shuffle::recommend_max_score within each captain.
        // For fully tied captains take the lower card ID before the layout.
        let key = (
            maximum,
            order.max_score_path_count,
            order.skill_order_path_count,
            weighted_sum,
            Reverse(ids[2]),
            Reverse(ids),
        );
        if best.as_ref().is_none_or(|(old, _, _)| key > *old) {
            best = Some((key, order, deck));
        }
    }
    let ((score, ..), order, deck) = best.ok_or("没有可用站位")?;
    Ok(Placement {
        order,
        deck,
        score,
        original: original.ok_or("无法计算原站位")?,
    })
}
