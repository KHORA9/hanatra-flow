//! Step 1 of the night-shift plan: measure before changing anything.
//!
//! Two numbers, per day, kept for the last weeks:
//! - **Agent hours**: how long Claude Code agents (every account, inside Flow or
//!   not, subagents included) were actually working. Read from Claude Code's own
//!   session logs: the time between consecutive log lines, counted only while an
//!   agent is busy: not the wait before the next human prompt, and not a pause
//!   longer than five minutes (a permission prompt, a stalled session).
//! - **Your active minutes**: time a person was using this computer (a key or the
//!   mouse within the last minute), whatever window was in front.
//!
//! The ratio of the two over a week is the number the night shift must raise.
//! Other agents (opencode, Codex, Antigravity) don't keep comparable logs yet,
//! so they are not counted: agent hours are a floor.

use chrono::{Local, TimeZone};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// A gap longer than this inside a session is a pause, not work.
const MAX_GAP_MS: u64 = 5 * 60 * 1000;
/// Input this recent means a person is at the computer.
const ACTIVE_WITHIN_MS: u64 = 60 * 1000;
/// Days of attention kept on disk.
const KEEP_DAYS: usize = 60;
const WEEK_MS: u64 = 7 * 24 * 3600 * 1000;

#[derive(Clone, Default, Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Week {
    /// Claude Code agent hours over the last 7 days.
    pub agent_hours: f64,
    /// Minutes a person was active at this computer over the last 7 days.
    pub active_minutes: f64,
    pub today_agent_hours: f64,
    pub today_active_minutes: f64,
    /// First day with attention on record ("2026-12-08"): before it, unknown.
    pub measuring_since: Option<String>,
}

fn day_of(ms: u64) -> String {
    Local
        .timestamp_millis_opt(ms as i64)
        .single()
        .map(|t| t.format("%Y-%m-%d").to_string())
        .unwrap_or_default()
}

/// One log line's time, and whether it is a person's prompt (which ends a stretch of work).
fn event(line: &str) -> Option<(u64, bool)> {
    if !line.contains("\"timestamp\"") {
        return None;
    }
    let v: Value = serde_json::from_str(line).ok()?;
    // Only real conversation lines carry an id; bookkeeping lines (queue notes,
    // summaries) have a time too and would bridge pauses.
    v["uuid"].as_str()?;
    let at = chrono::DateTime::parse_from_rfc3339(v["timestamp"].as_str()?).ok()?.timestamp_millis() as u64;
    let human = v["type"] == "user"
        && v["isMeta"] != true
        && match &v["message"]["content"] {
            // "[Request interrupted by user]" ends work the agent was doing: that work counts.
            Value::String(text) => !text.starts_with("[Request interrupted"),
            Value::Array(parts) => !parts.iter().any(|p| p["type"] == "tool_result"),
            _ => false,
        };
    Some((at, human))
}

/// Seconds of agent work per local day in one session log, from `since` on.
pub fn agent_seconds(text: &str, since: u64, out: &mut BTreeMap<String, f64>) {
    let mut events: Vec<(u64, bool)> = text.lines().filter_map(event).collect();
    events.sort_by_key(|e| e.0);
    for pair in events.windows(2) {
        let ((a, _), (b, human)) = (pair[0], pair[1]);
        if human || a < since || b - a > MAX_GAP_MS {
            continue;
        }
        *out.entry(day_of(a)).or_default() += (b - a) as f64 / 1000.0;
    }
}

/// Every session log changed since `since`, under the Claude Code homes given.
fn session_logs(dir: &Path, since: u64, out: &mut Vec<PathBuf>, depth: u8) {
    let Ok(d) = fs::read_dir(dir) else { return };
    for e in d.flatten() {
        let p = e.path();
        let Ok(meta) = e.metadata() else { continue };
        if meta.is_dir() {
            if depth < 4 {
                session_logs(&p, since, out, depth + 1);
            }
        } else if p.extension().is_some_and(|x| x == "jsonl") {
            let changed = meta.modified().ok().and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok());
            if changed.is_some_and(|c| c.as_millis() as u64 >= since) {
                out.push(p);
            }
        }
    }
}

pub fn agent_seconds_by_day(roots: &[PathBuf], since: u64) -> BTreeMap<String, f64> {
    let mut files = Vec::new();
    for r in roots {
        session_logs(r, since, &mut files, 0);
    }
    let mut out = BTreeMap::new();
    for f in files {
        if let Ok(bytes) = fs::read(&f) {
            agent_seconds(&String::from_utf8_lossy(&bytes), since, &mut out);
        }
    }
    out
}

/// Active seconds per day, kept on disk so a restart doesn't lose the week.
#[derive(Default)]
pub struct Attention {
    path: PathBuf,
    days: BTreeMap<String, f64>,
}

impl Attention {
    pub fn load(path: PathBuf) -> Self {
        let days = fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Self { path, days }
    }

    /// Count `elapsed` as active time if the last input was recent enough.
    pub fn tick(&mut self, idle: Duration, elapsed: Duration, now: u64) {
        if (idle.as_millis() as u64) < ACTIVE_WITHIN_MS {
            *self.days.entry(day_of(now)).or_default() += elapsed.as_secs_f64();
        }
    }

    pub fn save(&mut self) {
        while self.days.len() > KEEP_DAYS {
            let first = self.days.keys().next().cloned().unwrap_or_default();
            self.days.remove(&first);
        }
        if let Some(dir) = self.path.parent() {
            let _ = fs::create_dir_all(dir);
        }
        // Write then rename: a crash mid-write never leaves a broken file.
        let tmp = self.path.with_extension("tmp");
        if let Ok(json) = serde_json::to_vec(&self.days) {
            if fs::write(&tmp, json).is_ok() {
                let _ = fs::rename(&tmp, &self.path);
            }
        }
    }
}

/// The week's numbers from agent seconds and attention seconds per day.
pub fn week(agent: &BTreeMap<String, f64>, attention: &Attention, now: u64) -> Week {
    let first = day_of(now.saturating_sub(WEEK_MS - 24 * 3600 * 1000));
    let today = day_of(now);
    let sum = |m: &BTreeMap<String, f64>| m.range(first.clone()..).map(|(_, s)| s).sum::<f64>();
    Week {
        agent_hours: sum(agent) / 3600.0,
        active_minutes: sum(&attention.days) / 60.0,
        today_agent_hours: agent.get(&today).copied().unwrap_or(0.0) / 3600.0,
        today_active_minutes: attention.days.get(&today).copied().unwrap_or(0.0) / 60.0,
        measuring_since: attention.days.keys().next().cloned(),
    }
}

pub fn attention_file(boardroom: &Path) -> PathBuf {
    boardroom.join("measure").join("attention.json")
}

pub fn week_start(now: u64) -> u64 {
    now.saturating_sub(WEEK_MS)
}

/// How long since the last key press or mouse move, anywhere on this computer.
#[cfg(windows)]
pub fn idle() -> Option<Duration> {
    #[repr(C)]
    struct LastInputInfo {
        size: u32,
        time: u32,
    }
    #[link(name = "user32")]
    extern "system" {
        fn GetLastInputInfo(info: *mut LastInputInfo) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetTickCount() -> u32;
    }
    let mut info = LastInputInfo { size: std::mem::size_of::<LastInputInfo>() as u32, time: 0 };
    // SAFETY: a plain out-struct with its size set, as the API requires.
    let ok = unsafe { GetLastInputInfo(&mut info) } != 0;
    // Both counters wrap after ~49 days; the wrapping difference stays right.
    ok.then(|| Duration::from_millis(unsafe { GetTickCount() }.wrapping_sub(info.time) as u64))
}

#[cfg(not(windows))]
pub fn idle() -> Option<Duration> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(at: &str, kind: &str, content: &str) -> String {
        format!(r#"{{"type":"{kind}","uuid":"u-{at}","timestamp":"{at}","message":{{"content":{content}}}}}"#)
    }

    #[test]
    fn bookkeeping_lines_and_interrupts_are_handled() {
        let log = [
            line("2026-12-08T10:00:00Z", "user", r#""go""#),
            r#"{"type":"queue-operation","timestamp":"2026-12-08T10:04:00Z"}"#.to_string(), // no id: ignored
            line("2026-12-08T10:08:00Z", "assistant", "[]"), // 8 min after "go": a pause, not work
            line("2026-12-08T10:09:00Z", "user", r#""[Request interrupted by user]""#), // 60 s of work, counted
        ]
        .join("
");
        let mut out = BTreeMap::new();
        agent_seconds(&log, 0, &mut out);
        assert_eq!(out.values().sum::<f64>(), 60.0);
    }

    #[test]
    fn counts_busy_time_but_not_waiting_for_a_person_or_long_pauses() {
        let log = [
            line("2026-12-08T10:00:00Z", "user", r#""fix the bug""#), // a person: work starts
            line("2026-12-08T10:00:30Z", "assistant", "[]"),           // 30 s
            line("2026-12-08T10:01:30Z", "user", r#"[{"type":"tool_result"}]"#), // 60 s, a tool result is work
            line("2026-12-08T10:02:00Z", "assistant", "[]"),           // 30 s
            line("2026-12-08T10:30:00Z", "user", r#""thanks, next""#), // waiting for the person: not counted
            line("2026-12-08T10:31:00Z", "assistant", "[]"),           // 60 s
            line("2026-12-08T10:50:00Z", "assistant", "[]"),           // a 19-minute pause: not counted
            "not json".to_string(),
        ]
        .join("\n");
        let mut out = BTreeMap::new();
        agent_seconds(&log, 0, &mut out);
        assert_eq!(out.values().sum::<f64>(), 180.0);
    }

    #[test]
    fn work_before_the_window_is_left_out() {
        let log = [line("2026-12-01T10:00:00Z", "assistant", "[]"), line("2026-12-01T10:01:00Z", "assistant", "[]")].join("\n");
        let mut out = BTreeMap::new();
        let after = chrono::DateTime::parse_from_rfc3339("2026-12-02T00:00:00Z").unwrap().timestamp_millis() as u64;
        agent_seconds(&log, after, &mut out);
        assert!(out.is_empty());
    }

    #[test]
    fn attention_counts_only_recent_input_and_survives_a_restart() {
        let dir = std::env::temp_dir().join(format!("flow-measure-{}", std::process::id()));
        let path = attention_file(&dir);
        let now = 1_765_000_000_000;
        let mut a = Attention::load(path.clone());
        a.tick(Duration::from_secs(5), Duration::from_secs(2), now);
        a.tick(Duration::from_secs(120), Duration::from_secs(2), now); // away: not counted
        a.save();
        let b = Attention::load(path);
        let w = week(&BTreeMap::new(), &b, now);
        assert!((w.today_active_minutes - 2.0 / 60.0).abs() < 1e-9);
        assert_eq!(w.measuring_since, Some(day_of(now)));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn the_week_is_seven_days_including_today() {
        let now = chrono::DateTime::parse_from_rfc3339("2026-12-08T12:00:00+00:00").unwrap().timestamp_millis() as u64;
        let mut agent = BTreeMap::new();
        agent.insert(day_of(now), 3600.0);
        agent.insert(day_of(now - 6 * 24 * 3600 * 1000), 3600.0);
        agent.insert(day_of(now - 7 * 24 * 3600 * 1000), 3600.0); // eight days back: out
        let w = week(&agent, &Attention::default(), now);
        assert_eq!(w.agent_hours, 2.0);
        assert_eq!(w.today_agent_hours, 1.0);
    }
}
