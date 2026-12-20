mod calculation;
mod main_deck;
mod search_worker;

use axum::{
    body::to_bytes,
    extract::{Path, Request, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use bangdream_optimize_web_wasm::WebCalculationPayload;
use calculation::{build_score_range_chart_meta, Calculation, ChartMetaBatchRequest, Mode};
use serde_json::{json, Value};
use std::{env, net::SocketAddr, sync::Arc};
use tokio::sync::Semaphore;

const MAX_BODY_BYTES: usize = 32 * 1024 * 1024;

#[derive(Clone)]
struct App {
    jobs: Arc<Semaphore>,
    authorization: Option<String>,
    repairs: Arc<Repairs>,
}

struct Repairs {
    area_items: Value,
    cards: Value,
    events: Value,
}

impl Repairs {
    fn load() -> Self {
        // The binary is self-contained, including the kernel's corrected Bestdori IDs.
        Self {
            area_items: serde_json::from_str(include_str!("../../bangdream-optimize-portTsugu/var/game-data/areaItemFix.json")).unwrap(),
            cards: serde_json::from_str(include_str!("../../bangdream-optimize-portTsugu/var/game-data/cardsCNfix.json")).unwrap(),
            events: serde_json::from_str(include_str!("../../bangdream-optimize-portTsugu/var/game-data/eventCharacterParameterBonusFix.json")).unwrap(),
        }
    }

    fn apply(&self, payload: &mut WebCalculationPayload) {
        if payload.area_items_fix.is_none() {
            payload.area_items_fix = Some(self.area_items.clone());
        }
        if payload.cards_fix.is_none() {
            let mut fixes = serde_json::Map::new();
            for id in payload.player.card_list.keys() {
                if let Some(card) = self.cards.get(id) {
                    fixes.insert(id.clone(), card.clone());
                }
            }
            payload.cards_fix = Some(Value::Object(fixes));
        }
        if let Some(id) = payload.event_id.or(payload.player.current_event) {
            if let Some(event) = payload.event.as_object_mut() {
                if event
                    .get("eventCharacterParameterBonus")
                    .is_none_or(Value::is_null)
                {
                    if let Some(bonus) = self.events.get(id.to_string()) {
                        event.insert("eventCharacterParameterBonus".into(), bonus.clone());
                    }
                }
            }
        }
    }
}

fn error(code: StatusCode, message: impl ToString) -> Response {
    (
        code,
        Json(json!({"status":"error", "message":message.to_string()})),
    )
        .into_response()
}

fn is_authorized(app: &App, request: &Request) -> bool {
    let Some(expected) = &app.authorization else {
        return true;
    };
    request
        .headers()
        .get(header::AUTHORIZATION)
        .map(|h| h.as_bytes())
        == Some(expected.as_bytes())
}

async fn calculate(State(app): State<App>, Path(mode): Path<Mode>, request: Request) -> Response {
    if !is_authorized(&app, &request) {
        return error(StatusCode::UNAUTHORIZED, "invalid token");
    }
    let Ok(permit) = app.jobs.try_acquire_owned() else {
        return error(StatusCode::TOO_MANY_REQUESTS, "calculator busy");
    };
    let started = std::time::Instant::now();
    let body = match tokio::time::timeout(
        std::time::Duration::from_secs(30),
        to_bytes(request.into_body(), MAX_BODY_BYTES),
    )
    .await
    {
        Ok(Ok(bytes)) => bytes,
        Ok(Err(_)) => {
            return error(
                StatusCode::PAYLOAD_TOO_LARGE,
                "cannot read payload (32 MiB limit)",
            )
        }
        Err(_) => return error(StatusCode::REQUEST_TIMEOUT, "request body timeout"),
    };
    // Keep the permit until the CPU job has exited, including worker termination.
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let mut job: Calculation = match serde_json::from_slice(&body) {
            Ok(input) => input,
            Err(err) => return error(StatusCode::BAD_REQUEST, err),
        };
        if job.needs_deadline(&mode) {
            let budget = search_worker::budget(job.time_limit_ms);
            drop(job);
            return search_worker::solve(mode, &body, started, budget);
        }
        app.repairs.apply(&mut job.input);
        match job.run(mode) {
            Ok(result) => Json(json!({"status":"ok", "data":result})).into_response(),
            Err(err) => error(StatusCode::UNPROCESSABLE_ENTITY, err),
        }
    })
    .await
    .unwrap_or_else(|_| error(StatusCode::INTERNAL_SERVER_ERROR, "calculation failed"))
}

async fn score_range_chart_meta(State(app): State<App>, request: Request) -> Response {
    if !is_authorized(&app, &request) {
        return error(StatusCode::UNAUTHORIZED, "invalid token");
    }
    let body = match tokio::time::timeout(
        std::time::Duration::from_secs(30),
        to_bytes(request.into_body(), MAX_BODY_BYTES),
    )
    .await
    {
        Ok(Ok(bytes)) => bytes,
        Ok(Err(_)) => {
            return error(
                StatusCode::PAYLOAD_TOO_LARGE,
                "cannot read payload (32 MiB limit)",
            )
        }
        Err(_) => return error(StatusCode::REQUEST_TIMEOUT, "request body timeout"),
    };
    let batch: ChartMetaBatchRequest = match serde_json::from_slice(&body) {
        Ok(input) => input,
        Err(err) => return error(StatusCode::BAD_REQUEST, err),
    };
    tokio::task::spawn_blocking(move || match build_score_range_chart_meta(batch) {
        Ok(result) => Json(json!({"status":"ok", "data":result})).into_response(),
        Err(err) => error(StatusCode::UNPROCESSABLE_ENTITY, err),
    })
    .await
    .unwrap_or_else(|_| error(StatusCode::INTERNAL_SERVER_ERROR, "chart meta build failed"))
}

fn simd() -> &'static str {
    #[cfg(target_arch = "x86_64")]
    if std::is_x86_feature_detected!("avx2") {
        return "avx2";
    }
    #[cfg(target_arch = "aarch64")]
    if std::arch::is_aarch64_feature_detected!("neon") {
        return "neon";
    }
    "scalar"
}

async fn health(State(app): State<App>) -> Json<Value> {
    Json(
        json!({"status":"ok", "arch":env::consts::ARCH, "simd":simd(),
                "available":app.jobs.available_permits()}),
    )
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    match env::args_os().nth(1).as_deref().and_then(|s| s.to_str()) {
        Some("--search-worker") => search_worker::worker(Mode::Maximize),
        Some("--pt-search-worker") => search_worker::worker(Mode::PtMaximize),
        Some("--score-range-worker") => search_worker::worker(Mode::ScoreRange),
        _ => serve(),
    }
}

#[tokio::main]
async fn serve() -> Result<(), Box<dyn std::error::Error>> {
    let addr: SocketAddr = env::var("TEAM_SERVER_BIND")
        .unwrap_or_else(|_| "127.0.0.1:3100".into())
        .parse()?;
    let concurrency: usize = env::var("TEAM_SERVER_CONCURRENCY")
        .unwrap_or_else(|_| "1".into())
        .parse()?;
    if !(1..=Semaphore::MAX_PERMITS).contains(&concurrency) {
        return Err("invalid TEAM_SERVER_CONCURRENCY".into());
    }
    let authorization = env::var("TEAM_SERVER_TOKEN")
        .ok()
        .filter(|t| !t.trim().is_empty())
        .map(|t| format!("Bearer {}", t.trim()));
    if !addr.ip().is_loopback() && authorization.is_none() {
        return Err("set TEAM_SERVER_TOKEN when binding outside loopback".into());
    }
    let app = Router::new()
        .route("/health", get(health))
        .route("/v1/score-range/chart-meta", post(score_range_chart_meta))
        .route("/v1/{mode}/from-data", post(calculate))
        .with_state(App {
            jobs: Arc::new(Semaphore::new(concurrency)),
            authorization,
            repairs: Arc::new(Repairs::load()),
        });
    let listener = tokio::net::TcpListener::bind(addr).await?;
    println!(
        "tsugu-team-server {} {} {}",
        listener.local_addr()?,
        env::consts::ARCH,
        simd()
    );
    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}
