//! Isolate a team search so the deadline also stops long native solver loops.
//! Only complete, displayable improvements cross the pipe. A partial frame is
//! never a result, and no player payload is written to disk or the command line.
use crate::{error, Calculation, Mode, Repairs};
use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    io::{self, BufReader, Write},
    process::{Command, Stdio},
    sync::mpsc::{self, RecvTimeoutError},
    time::{Duration, Instant},
};

// Leave room for killing/reaping the worker and delivering the response.
const DEFAULT_MS: u64 = 179_000;
const MAX_MS: u64 = 299_000;

pub fn budget(requested: Option<u64>) -> Duration {
    // This is the remaining time, so the second stage may get less than 20s.
    Duration::from_millis(requested.unwrap_or(DEFAULT_MS).min(MAX_MS))
}

#[derive(Serialize, Deserialize)]
enum Frame {
    Best(Value),
    Done(Value),
    Invalid(String),
}

fn send(frame: Frame) -> io::Result<()> {
    let mut out = io::stdout().lock();
    serde_json::to_writer(&mut out, &frame)?;
    out.write_all(b"\n")?;
    out.flush()
}

pub fn worker(mode: Mode) -> Result<(), Box<dyn std::error::Error>> {
    let mut job: Calculation = serde_json::from_reader(io::stdin().lock())?;
    Repairs::load().apply(&mut job.input);
    let result = job.run_with_progress(
        mode,
        Some(&mut |build| {
            if send(Frame::Best(json!(build))).is_err() {
                // The supervising service has gone away.
                std::process::exit(1);
            }
        }),
    );
    send(match result {
        Ok(data) => Frame::Done(data),
        Err(err) => Frame::Invalid(err.to_string()),
    })?;
    Ok(())
}

fn success(data: Value) -> Response {
    Json(json!({"status":"ok", "data":data})).into_response()
}

fn timeout(best: Option<Value>, elapsed: Duration) -> Response {
    let Some(mut result) = best else {
        return error(
            StatusCode::GATEWAY_TIMEOUT,
            "组队计算超时，尚未得到完整方案，请稍后重试。",
        );
    };
    result["timedOut"] = json!(true);
    result["timeoutStage"] = json!("selection");
    result["metrics"]["totalElapsedMs"] = json!(elapsed.as_secs_f64() * 1000.0);
    result["metrics"]["medley"]["solverQuality"] = json!("approximate");
    success(result)
}

pub fn solve(mode: Mode, body: &[u8], started: Instant, budget: Duration) -> Response {
    let deadline = started + budget;
    if Instant::now() >= deadline {
        return timeout(None, started.elapsed());
    }
    // PT only returns the joint distribution at completion. No score-only
    // Best frame is emitted, so an expired PT job correctly returns 504.
    let worker = match mode {
        Mode::Maximize => "--search-worker",
        Mode::PtMaximize => "--pt-search-worker",
        Mode::ScoreRange => "--score-range-worker",
        _ => unreachable!(),
    };
    supervise(worker, body, started, deadline)
        .unwrap_or_else(|_| error(StatusCode::INTERNAL_SERVER_ERROR, "组队计算进程异常退出"))
}

fn supervise(
    worker: &str,
    body: &[u8],
    started: Instant,
    deadline: Instant,
) -> io::Result<Response> {
    let mut child = Command::new(std::env::current_exe()?)
        .arg(worker)
        .env_remove("TEAM_SERVER_TOKEN")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut input = child.stdin.take().unwrap();
    let output = child.stdout.take().unwrap();
    std::thread::scope(|scope| {
        let (tx, rx) = mpsc::channel();
        // A blocked pipe write or a frame cut in half must not delay the timer.
        scope.spawn(move || {
            if input.write_all(body).is_err() {
                return;
            }
            drop(input);
            let frames =
                serde_json::Deserializer::from_reader(BufReader::new(output)).into_iter::<Frame>();
            for frame in frames {
                let Ok(frame) = frame else { break };
                if tx.send(frame).is_err() {
                    break;
                }
            }
        });
        let mut best = None;
        let answer = loop {
            match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(Frame::Best(snapshot)) => best = Some(snapshot),
                Ok(Frame::Done(data)) => break Ok(success(data)),
                Ok(Frame::Invalid(message)) => {
                    break Ok(error(StatusCode::UNPROCESSABLE_ENTITY, message))
                }
                Err(reason) => {
                    // The permit is still held. Reap the process before any
                    // caller can start another search on this slot.
                    let _ = child.kill();
                    break match reason {
                        RecvTimeoutError::Timeout => Ok(timeout(best, started.elapsed())),
                        RecvTimeoutError::Disconnected => {
                            Err(io::Error::other("worker disconnected"))
                        }
                    };
                }
            }
        };
        child.wait()?;
        answer
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn deadline_cannot_be_extended_and_never_claims_exactness() {
        assert_eq!(budget(None), Duration::from_secs(179));
        assert_eq!(budget(Some(u64::MAX)), Duration::from_secs(299));
        assert_eq!(budget(Some(239_000)), Duration::from_secs(239));
        assert_eq!(budget(Some(350)), Duration::from_millis(350));
        assert_eq!(
            timeout(None, budget(None)).status(),
            StatusCode::GATEWAY_TIMEOUT
        );
        let snapshot = json!({"totalScore": 1000, "metrics": {
            "totalElapsedMs": 70, "medley": {"solverQuality":"exact"}
        }});
        let response = timeout(Some(snapshot), Duration::from_secs(5));
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(response.into_body(), 4096)
            .await
            .unwrap();
        let reply: Value = serde_json::from_slice(&bytes).unwrap();
        let data = &reply["data"];
        assert_eq!(data["timedOut"], true);
        assert_eq!(data["timeoutStage"], "selection");
        assert_eq!(data["totalScore"], 1000);
        assert_eq!(data["metrics"]["totalElapsedMs"], 5000.0);
        assert_eq!(data["metrics"]["medley"]["solverQuality"], "approximate");
    }
}
