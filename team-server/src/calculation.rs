use crate::main_deck::{joint_timing, FixedTeams, MainDeck, TimingTeams};
use bangdream_optimize_core::{BuildResult, ScoreRangeChartMeta, ScoreRangeChartMetaFile};
use bangdream_optimize_data::chart_from_bestdori;
use bangdream_optimize_web_wasm::{
    calculate_payload, calculate_payload_with_progress, pt_evaluate_payload, pt_maximize_payload,
    score_range_payload, WebCalculationPayload, WebPtEvaluatePayload, WebPtMaximizePayload,
    WebScoreRangePayload,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Mode {
    Maximize,
    PtMaximize,
    PtEvaluate,
    ScoreRange,
}

// All four entry points use the same player, Bestdori data and raw chart format.
// Only the operation-specific part of the request differs.
#[derive(Deserialize)]
pub struct Calculation {
    #[serde(flatten)]
    pub input: WebCalculationPayload,
    #[serde(default, rename = "mainDeck")]
    main_deck: Option<MainDeck>,
    #[serde(default, rename = "normalMainDeck")]
    normal_main_deck: bool,
    #[serde(
        default,
        rename = "timingTeams",
        deserialize_with = "read_timing_teams"
    )]
    timing_teams: Option<TimingTeams>,
    #[serde(default)]
    request: Value,
    #[serde(default, rename = "scoreRangeChartMeta")]
    score_range_chart_meta: Option<ScoreRangeChartMetaFile>,
    #[serde(default, rename = "nowMillis")]
    now_millis: Option<u64>,
    #[serde(rename = "timeLimitMs")]
    pub time_limit_ms: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartMetaBatchRequest {
    pub charts: Vec<ChartMetaInput>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartMetaInput {
    pub song_id: u32,
    pub difficulty: u8,
    pub play_level: i32,
    pub data: Value,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChartMetaBatchError {
    key: String,
    message: String,
}

pub fn build_score_range_chart_meta(
    request: ChartMetaBatchRequest,
) -> Result<Value, Box<dyn std::error::Error>> {
    let mut file = ScoreRangeChartMetaFile::new();
    let mut unsearchable = Vec::new();
    let mut errors = Vec::new();

    for chart in request.charts {
        let key = format!("{}:{}", chart.song_id, chart.difficulty);
        let parsed = chart_from_bestdori(chart.play_level, &chart.data)
            .map_err(|err| err.to_string())
            .and_then(|parsed| ScoreRangeChartMeta::from_chart(parsed).map_err(|err| err.to_string()));
        match parsed {
            Ok(template) if template.is_searchable() => {
                file.insert(chart.song_id, chart.difficulty, template);
            }
            Ok(_) => unsearchable.push(key),
            Err(message) => errors.push(ChartMetaBatchError { key, message }),
        }
    }

    let file_value = serde_json::to_value(&file)?;
    Ok(json!({
        "schemaVersion": file.schema_version,
        "durationsMillis": file.durations_millis,
        "charts": file_value["charts"],
        "unsearchable": unsearchable,
        "errors": errors,
    }))
}

// Only omission selects the full-pool solver. A malformed selection must fail
// instead of silently running a different, much larger search.
fn read_timing_teams<'de, D: serde::Deserializer<'de>>(
    de: D,
) -> Result<Option<TimingTeams>, D::Error> {
    TimingTeams::deserialize(de).map(Some)
}

pub(crate) fn serialize_build(build: &BuildResult, baselines: &[i32]) -> Value {
    let mut output = json!(build);
    if build.hit_timing.is_some() {
        assert_eq!(baselines.len(), build.songs.len());
        output["baselineRevision"] = json!("standard-v1");
        for (i, score) in baselines.iter().enumerate() {
            output["songs"][i]["baselineScore"] = json!(score);
        }
    }
    output
}

impl Calculation {
    pub fn needs_deadline(&self, mode: &Mode) -> bool {
        self.main_deck.is_none()
            && match mode {
                Mode::Maximize => {
                    self.time_limit_ms.is_some() || self.input.event["eventType"] == "medley"
                }
                Mode::PtMaximize | Mode::ScoreRange => self.time_limit_ms.is_some(),
                _ => false,
            }
    }

    pub fn run(self, mode: Mode) -> Result<Value, Box<dyn std::error::Error>> {
        self.run_with_progress(mode, None)
    }

    pub fn run_with_progress(
        self,
        mode: Mode,
        progress: Option<&mut dyn FnMut(&BuildResult)>,
    ) -> Result<Value, Box<dyn std::error::Error>> {
        let Self {
            input,
            request,
            main_deck,
            normal_main_deck,
            timing_teams,
            score_range_chart_meta,
            now_millis,
            ..
        } = self;
        if normal_main_deck && (main_deck.is_none() || input.options.hit_timing) {
            return Err("正常击打需要指定主队并关闭击打优化".into());
        }
        let fixed = match (main_deck, timing_teams) {
            (Some(_), Some(_)) => return Err("mainDeck 和 timingTeams 不能同时指定".into()),
            (Some(deck), None) => Some(FixedTeams::Main(deck)),
            (None, Some(selected)) => Some(FixedTeams::Selected(selected)),
            (None, None) => None,
        };
        if let Some(teams) = fixed {
            if !matches!(mode, Mode::Maximize) || !(input.options.hit_timing || normal_main_deck) {
                return Err("指定队伍只能用于击打计算，请检查计算模式".into());
            }
            return teams.calculate(input);
        }
        let result = match mode {
            Mode::Maximize if input.options.hit_timing => joint_timing(input)?,
            Mode::Maximize => {
                let result = match progress {
                    Some(report) => calculate_payload_with_progress(input, report)?,
                    None => calculate_payload(input)?,
                };
                json!(result)
            }
            Mode::PtMaximize => json!(pt_maximize_payload(WebPtMaximizePayload {
                cards: input.cards,
                characters: input.characters,
                skills: input.skills,
                area_items: input.area_items,
                cards_fix: input.cards_fix,
                skills_fix: input.skills_fix,
                area_items_fix: input.area_items_fix,
                player: input.player,
                server: input.server,
                event_id: input.event_id,
                event: input.event,
                songs: input.songs,
                charts: input.charts,
                request: serde_json::from_value(request)?,
            })?),
            Mode::PtEvaluate => json!(pt_evaluate_payload(WebPtEvaluatePayload {
                cards: input.cards,
                characters: input.characters,
                skills: input.skills,
                area_items: input.area_items,
                cards_fix: input.cards_fix,
                skills_fix: input.skills_fix,
                area_items_fix: input.area_items_fix,
                player: input.player,
                server: input.server,
                event_id: input.event_id,
                event: input.event,
                songs: input.songs,
                charts: input.charts,
                request: serde_json::from_value(request)?,
            })?),
            Mode::ScoreRange => {
                // Merge any submitted raw charts into prebuilt chart meta when provided.
                let mut meta = score_range_chart_meta.unwrap_or_default();
                for chart in input.charts {
                    let level = input
                        .songs
                        .get(&chart.song_id.to_string())
                        .and_then(|song| {
                            song["difficulty"][chart.difficulty.to_string()]["playLevel"].as_i64()
                        })
                        .ok_or("missing chart level")?;
                    let template = ScoreRangeChartMeta::from_chart(chart_from_bestdori(
                        i32::try_from(level)?,
                        &chart.data,
                    )?)?;
                    if template.is_searchable() {
                        meta.insert(chart.song_id, chart.difficulty, template);
                    }
                }
                let now_millis = match now_millis {
                    Some(ms) => ms,
                    None => SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64,
                };
                json!(score_range_payload(WebScoreRangePayload {
                    cards: input.cards,
                    characters: input.characters,
                    skills: input.skills,
                    area_items: input.area_items,
                    cards_fix: input.cards_fix,
                    skills_fix: input.skills_fix,
                    area_items_fix: input.area_items_fix,
                    player: input.player,
                    server: input.server,
                    event_id: input.event_id,
                    event: input.event,
                    songs: input.songs,
                    score_range_chart_meta: meta,
                    now_millis,
                    request: serde_json::from_value(request)?,
                })?)
            }
        };
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_chart(skill_count: usize) -> Value {
        let mut nodes = vec![json!({ "type": "BPM", "beat": 0.0, "bpm": 120.0 })];
        for i in 0..skill_count {
            nodes.push(json!({ "type": "Single", "beat": (i + 1) as f64 * 20.0, "lane": 3, "skill": true }));
        }
        for i in 1..=20 {
            nodes.push(json!({ "type": "Single", "beat": i as f64 * 0.5, "lane": 1 }));
        }
        json!(nodes)
    }

    #[test]
    fn builds_chart_meta_batch_and_separates_unsearchable_and_errors() {
        let request: ChartMetaBatchRequest = serde_json::from_value(json!({
            "charts": [
                { "songId": 10, "difficulty": 3, "playLevel": 25, "data": sample_chart(6) },
                { "songId": 11, "difficulty": 3, "playLevel": 25, "data": sample_chart(5) },
                { "songId": 12, "difficulty": 3, "playLevel": 25, "data": { "invalid": true } }
            ]
        }))
        .unwrap();

        let output = build_score_range_chart_meta(request).unwrap();
        assert_eq!(output["schemaVersion"], 2);
        assert!(output["charts"]["10:3"].is_array());
        assert!(output["charts"]["11:3"].is_null());
        assert_eq!(output["unsearchable"], json!(["11:3"]));
        assert_eq!(output["errors"].as_array().unwrap().len(), 1);
        assert_eq!(output["errors"][0]["key"], "12:3");
    }

    #[test]
    fn prebuilt_meta_and_auto_base_multiplier_drive_score_range() {
        let meta_output = build_score_range_chart_meta(
            serde_json::from_value(json!({
                "charts": [
                    { "songId": 10, "difficulty": 3, "playLevel": 25, "data": sample_chart(6) }
                ]
            }))
            .unwrap(),
        )
        .unwrap();

        let mut cards = serde_json::Map::new();
        let mut card_list = serde_json::Map::new();
        let mut character_bouns = serde_json::Map::new();
        for id in 1..=5 {
            cards.insert(
                id.to_string(),
                json!({
                    "characterId": id,
                    "rarity": 4,
                    "attribute": "cool",
                    "skillId": 1,
                    "stat": {
                        "60": { "performance": 10000, "technique": 10000, "visual": 10000 }
                    }
                }),
            );
            card_list.insert(
                id.to_string(),
                json!({
                    "skillLevel": 5,
                    "limitBreakRank": 4,
                    "level": 60,
                    "training": true,
                    "illustTrainingStatus": true,
                    "episodes": [true, true]
                }),
            );
            character_bouns.insert(
                id.to_string(),
                json!({
                    "potential": { "performance": 0, "technique": 0, "visual": 0 },
                    "characterTask": { "performance": 0, "technique": 0, "visual": 0 }
                }),
            );
        }

        let base_payload = |server: &str, target_pt: u64, auto_multiplier: Option<f64>| {
            let mut request = json!({
                "eventType": "versus",
                "currentPt": 0,
                "targetTotalPt": target_pt,
                "maxResults": 1
            });
            if let Some(multiplier) = auto_multiplier {
                request["autoBaseMultiplier"] = json!(multiplier);
            }
            json!({
                "cards": Value::Object(cards.clone()),
                "characters": {
                    "1": { "bandId": 1 }, "2": { "bandId": 1 }, "3": { "bandId": 1 },
                    "4": { "bandId": 1 }, "5": { "bandId": 1 }
                },
                "skills": {
                    "1": {
                        "duration": [3.0, 4.0, 5.0, 6.0, 7.0],
                        "onceEffect": { "onceEffectValue": [100] }
                    }
                },
                "areaItems": {},
                "event": { "eventType": "versus", "attributes": [], "characters": [] },
                "songs": {
                    "10": {
                        "publishedAt": ["1000", "1000", "1000", "1000", "1000"],
                        "closedAt": [null, null, null, null, null],
                        "difficulty": { "3": { "playLevel": 25 } }
                    }
                },
                "charts": [],
                "scoreRangeChartMeta": {
                    "schemaVersion": meta_output["schemaVersion"],
                    "durationsMillis": meta_output["durationsMillis"],
                    "charts": meta_output["charts"]
                },
                "nowMillis": 2000,
                "eventId": 1,
                "server": server,
                "player": {
                    "playerId": 0,
                    "currentEvent": 1,
                    "eventSongs": {},
                    "cardList": Value::Object(card_list.clone()),
                    "areaItem": {},
                    "characterBouns": Value::Object(character_bouns.clone())
                },
                "request": request
            })
        };

        // Compute the exact 1x PT on CN (0.5) and JP (0.75) by checking target_pt = 100..200.
        let run_one = |payload: Value| -> Option<Value> {
            let calc: Calculation = serde_json::from_value(payload).unwrap();
            let res = calc.run(Mode::ScoreRange).unwrap();
            let arr = res.as_array().unwrap();
            arr.first().cloned()
        };

        let mut cn_default_hit = None;
        for pt in 100..=150 {
            if let Some(plan) = run_one(base_payload("cn", pt, None)) {
                cn_default_hit = Some((pt, plan["plays"][0]["score"].as_i64().unwrap()));
                break;
            }
        }
        let (cn_pt, cn_score) = cn_default_hit.expect("CN default (0.5) should find a 1-play plan");

        let cn_explicit_half = run_one(base_payload("cn", cn_pt, Some(0.5)))
            .expect("CN explicit 0.5 should match CN default");
        assert_eq!(cn_explicit_half["plays"][0]["score"].as_i64().unwrap(), cn_score);

        let mut jp_default_hit = None;
        for pt in 100..=150 {
            if let Some(plan) = run_one(base_payload("jp", pt, None)) {
                jp_default_hit = Some((pt, plan["plays"][0]["score"].as_i64().unwrap()));
                break;
            }
        }
        let (jp_pt, jp_score) = jp_default_hit.expect("JP default (0.75) should find a 1-play plan");
        assert_ne!(jp_score, cn_score);

        let cn_explicit_three_quarter = run_one(base_payload("cn", jp_pt, Some(0.75)))
            .expect("CN explicit 0.75 should match JP default");
        assert_eq!(
            cn_explicit_three_quarter["plays"][0]["score"].as_i64().unwrap(),
            jp_score
        );
    }

    #[test]
    fn score_range_uses_deadline_worker_only_when_time_limit_is_set() {
        let mut calc: Calculation = serde_json::from_value(json!({
            "cards": {},
            "characters": {},
            "skills": {},
            "areaItems": {},
            "event": { "eventType": "versus" },
            "songs": {},
            "charts": [],
            "server": "cn",
            "player": { "playerId": 0, "eventSongs": {}, "cardList": {}, "areaItem": {}, "characterBouns": {} }
        }))
        .unwrap();
        assert!(!calc.needs_deadline(&Mode::ScoreRange));
        calc.time_limit_ms = Some(30_000);
        assert!(calc.needs_deadline(&Mode::ScoreRange));
    }
}
