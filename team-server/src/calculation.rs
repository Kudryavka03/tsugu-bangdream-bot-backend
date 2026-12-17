use crate::main_deck::{joint_timing, FixedTeams, MainDeck, TimingTeams};
use bangdream_optimize_core::{BuildResult, ScoreRangeChartMeta, ScoreRangeChartMetaFile};
use bangdream_optimize_data::chart_from_bestdori;
use bangdream_optimize_web_wasm::{
    calculate_payload, calculate_payload_with_progress, pt_evaluate_payload, pt_maximize_payload,
    score_range_payload, WebCalculationPayload, WebPtEvaluatePayload, WebPtMaximizePayload,
    WebScoreRangePayload,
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
    #[serde(rename = "timeLimitMs")]
    pub time_limit_ms: Option<u64>,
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
                Mode::PtMaximize => self.time_limit_ms.is_some(),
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
