use bangdream_optimize_core::{ScoreRangeChartMeta, ScoreRangeChartMetaFile};
use bangdream_optimize_data::chart_from_bestdori;
use bangdream_optimize_web_wasm::{
    calculate_payload, pt_evaluate_payload, pt_maximize_payload, score_range_payload,
    WebCalculationPayload, WebPtEvaluatePayload, WebPtMaximizePayload, WebScoreRangePayload,
};
use serde::Deserialize;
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
    #[serde(default)]
    request: Value,
}

impl Calculation {
    pub fn run(self, mode: Mode) -> Result<Value, Box<dyn std::error::Error>> {
        let Self { input, request } = self;
        let result = match mode {
            Mode::Maximize => json!(calculate_payload(input)?),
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
                // Build the native Auto templates for the submitted charts only.
                let mut meta = ScoreRangeChartMetaFile::new();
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
                    now_millis: SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64,
                    request: serde_json::from_value(request)?,
                })?)
            }
        };
        Ok(result)
    }
}
