//! Vitals for the left bar: how hard the computer and graphics card work, how
//! much AI work was done today, and each current project's pulse.
//!
//! One background thread samples them; the bar asks for the latest copy. Load is
//! sampled every 2 s, the slower things (AI logs, git) every 30 s.

use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const TICK: Duration = Duration::from_secs(2);
const SLOW_EVERY: u32 = 15; // ticks: 30 s
/// An agent counts as "at work" on a project if it touched it this recently.
const AT_WORK_MS: u64 = 10 * 60 * 1000;

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Vitals {
    /// Percent, like Task Manager's CPU figure.
    cpu: Option<f64>,
    mem_used_gb: f64,
    mem_total_gb: f64,
    /// Percent of the graphics card's 3D engine in use.
    gpu: Option<f64>,
    vram_gb: Option<f64>,
    /// Claude Code, all accounts on this computer, since local midnight.
    /// None until the logs have been read once (a few seconds after start).
    ai_tokens: Option<u64>,
    ai_replies: Option<u64>,
    projects: Vec<Pulse>,
    /// The night-shift measure: agent hours against a person's active minutes.
    /// None until the logs have been read once.
    week: Option<crate::measure::Week>,
}

#[derive(Clone, Default, Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Pulse {
    name: String,
    /// Milliseconds since 1970 of the newest commit or uncommitted file.
    last_change: Option<u64>,
    /// Flow windows (panel ids) whose agent touched this project lately.
    /// "outside" for an agent working outside Flow.
    agents: Vec<String>,
}

static LATEST: Mutex<Option<Vitals>> = Mutex::new(None);

#[tauri::command]
pub async fn cmd_vitals() -> Option<Vitals> {
    LATEST.lock().ok().and_then(|v| v.clone())
}

pub fn start() {
    std::thread::Builder::new()
        .name("vitals".into())
        .spawn(run)
        .map_err(|e| tracing::warn!("Vitals did not start: {e}"))
        .ok();
}

fn run() {
    let mut load = load::Sampler::new();
    let mut ai = AiUsage::default();
    let mut projects = Vec::new();
    let mut attention = crate::measure::Attention::load(crate::measure::attention_file(&crate::boardroom::root()));
    // A week of logs takes seconds to read: its own thread, so the bar never stalls.
    let agent: std::sync::Arc<Mutex<Option<std::collections::BTreeMap<String, f64>>>> = Default::default();
    let reader = agent.clone();
    let _ = std::thread::Builder::new().name("measure".into()).spawn(move || loop {
        let read = crate::measure::agent_seconds_by_day(&claude_dirs(), crate::measure::week_start(now_ms()));
        *reader.lock().unwrap_or_else(|e| e.into_inner()) = Some(read);
        std::thread::sleep(Duration::from_secs(600));
    });
    let mut tick = 0u32;
    loop {
        if let Some(idle) = crate::measure::idle() {
            attention.tick(idle, TICK, now_ms());
        }
        if tick % SLOW_EVERY == 0 {
            attention.save();
        }
        // Tick 0 publishes the load at once; the slow first read of the logs follows.
        if tick % SLOW_EVERY == 1 {
            ai.refresh(&claude_dirs(), today_start_ms());
            projects = pulses(&crate::boardroom::root(), now_ms());
            if tick % (SLOW_EVERY * 2) == 1 {
                load.renew(); // picks up graphics work from programs started since
            }
        }
        let l = load.sample();
        let v = Vitals {
            cpu: l.cpu,
            mem_used_gb: l.mem_used_gb,
            mem_total_gb: l.mem_total_gb,
            gpu: l.gpu,
            vram_gb: l.vram_gb,
            ai_tokens: (ai.day != 0).then_some(ai.tokens),
            ai_replies: (ai.day != 0).then_some(ai.replies),
            projects: projects.clone(),
            week: agent.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|a| crate::measure::week(a, &attention, now_ms())),
        };
        if let Ok(mut slot) = LATEST.lock() {
            *slot = Some(v);
        }
        tick = tick.wrapping_add(1);
        std::thread::sleep(TICK);
    }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn today_start_ms() -> u64 {
    use chrono::{Local, TimeZone};
    let midnight = Local::now().date_naive().and_hms_opt(0, 0, 0).unwrap_or_default();
    Local.from_local_datetime(&midnight).earliest().map(|t| t.timestamp_millis() as u64).unwrap_or(0)
}

// ---------- AI use today ----------

/// Every Claude Code home on this computer (~/.claude, ~/.claude-a, ...).
fn claude_dirs() -> Vec<PathBuf> {
    let Some(home) = dirs::home_dir() else { return vec![] };
    fs::read_dir(&home)
        .map(|d| {
            d.flatten()
                .filter(|e| e.file_name().to_string_lossy().starts_with(".claude"))
                .map(|e| e.path().join("projects"))
                .filter(|p| p.is_dir())
                .collect()
        })
        .unwrap_or_default()
}

/// Reads Claude Code's session logs a little at a time: each file from where it
/// stopped last, so the big logs are read once.
#[derive(Default)]
struct AiUsage {
    day: u64,
    offsets: HashMap<PathBuf, u64>,
    seen: HashSet<String>,
    tokens: u64,
    replies: u64,
}

impl AiUsage {
    fn refresh(&mut self, roots: &[PathBuf], day: u64) {
        if day != self.day {
            *self = AiUsage { day, ..Default::default() };
        }
        let mut files = Vec::new();
        for r in roots {
            logs(r, day, &mut files, 0);
        }
        for f in files {
            let from = self.offsets.get(&f).copied().unwrap_or(0);
            if let Some(to) = self.read(&f, from, day) {
                self.offsets.insert(f, to);
            }
        }
    }

    /// Reads whole lines from `from`; returns where the next read starts.
    fn read(&mut self, file: &Path, from: u64, day: u64) -> Option<u64> {
        let mut fh = fs::File::open(file).ok()?;
        let len = fh.metadata().ok()?.len();
        let from = if len < from { 0 } else { from };
        fh.seek(SeekFrom::Start(from)).ok()?;
        let mut r = BufReader::new(fh);
        let mut pos = from;
        let mut line = Vec::new();
        loop {
            line.clear();
            let n = r.read_until(b'\n', &mut line).ok()?;
            if n == 0 || line.last() != Some(&b'\n') {
                return Some(pos); // a half-written line is read next time
            }
            pos += n as u64;
            if let Some((id, tokens)) = usage_of(&line, day) {
                if self.seen.insert(id) {
                    self.tokens += tokens;
                    self.replies += 1;
                }
            }
        }
    }
}

fn logs(dir: &Path, day: u64, out: &mut Vec<PathBuf>, depth: u8) {
    let Ok(d) = fs::read_dir(dir) else { return };
    for e in d.flatten() {
        let p = e.path();
        let Ok(meta) = e.metadata() else { continue };
        if meta.is_dir() {
            if depth < 4 {
                logs(&p, day, out, depth + 1);
            }
        } else if p.extension().is_some_and(|x| x == "jsonl") {
            let changed = meta.modified().ok().and_then(|m| m.duration_since(UNIX_EPOCH).ok());
            if changed.is_some_and(|c| c.as_millis() as u64 >= day) {
                out.push(p);
            }
        }
    }
}

/// One reply's id and the tokens it used (fresh input, cache writes, output;
/// cache reads are cheap re-reads and left out), if it was written today.
/// A reply is logged once per part, all with the same id and usage.
fn usage_of(line: &[u8], day: u64) -> Option<(String, u64)> {
    if !line.windows(8).any(|w| w == b"\"usage\":") {
        return None;
    }
    let v: Value = serde_json::from_slice(line).ok()?;
    let at = chrono::DateTime::parse_from_rfc3339(v["timestamp"].as_str()?).ok()?.timestamp_millis() as u64;
    if at < day {
        return None;
    }
    let m = &v["message"];
    let u = &m["usage"];
    let n = |k: &str| u[k].as_u64().unwrap_or(0);
    let tokens = n("input_tokens") + n("cache_creation_input_tokens") + n("output_tokens");
    Some((m["id"].as_str()?.to_owned(), tokens))
}

// ---------- Project pulse ----------

fn pulses(root: &Path, now: u64) -> Vec<Pulse> {
    let working = at_work(root, now);
    crate::boardroom::project_list(root)
        .into_iter()
        .map(|(name, folder)| Pulse {
            last_change: last_change(Path::new(&folder)),
            agents: working.get(&crate::boardroom::project_key(&name)).cloned().unwrap_or_default(),
            name,
        })
        .collect()
}

/// Project key -> windows whose agents touched it in the last few minutes,
/// read from the Boardroom gate's journals.
fn at_work(root: &Path, now: u64) -> HashMap<String, Vec<String>> {
    let mut out: HashMap<String, Vec<String>> = HashMap::new();
    let Ok(d) = fs::read_dir(root.join("gate")) else { return out };
    for e in d.flatten() {
        if e.path().extension().is_none_or(|x| x != "jsonl") {
            continue;
        }
        // A journal untouched for longer than the window can't hold recent work.
        let fresh = e.metadata().ok().and_then(|m| m.modified().ok()).and_then(|m| m.duration_since(UNIX_EPOCH).ok());
        if fresh.is_some_and(|m| now.saturating_sub(m.as_millis() as u64) > AT_WORK_MS) {
            continue;
        }
        let Ok(text) = fs::read_to_string(e.path()) else { continue };
        let events: Vec<Value> = text.lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
        let panel = events.iter().find_map(|e| e["panel"].as_str()).unwrap_or("outside").to_owned();
        for ev in &events {
            if now.saturating_sub(ev["t"].as_u64().unwrap_or(0)) > AT_WORK_MS {
                continue;
            }
            for key in ev["about"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                let list = out.entry(key.to_owned()).or_default();
                if !list.contains(&panel) {
                    list.push(panel.clone());
                }
            }
        }
    }
    out
}

fn git(folder: &Path, args: &[&str]) -> Option<String> {
    let mut cmd = std::process::Command::new("git");
    cmd.arg("-C").arg(folder).args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // no console window
    }
    let out = cmd.output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// The newest commit, or the newest file not committed yet, whichever is later.
fn last_change(folder: &Path) -> Option<u64> {
    let commit = git(folder, &["log", "-1", "--format=%ct", "--", "."])
        .and_then(|s| s.trim().parse::<u64>().ok())
        .map(|s| s * 1000);
    let top = git(folder, &["rev-parse", "--show-toplevel"]).map(|s| PathBuf::from(s.trim()));
    let dirty = top.and_then(|top| {
        git(folder, &["status", "--porcelain", "--", "."])?
            .lines()
            .take(300)
            .filter_map(|l| l.get(3..))
            .map(|p| p.rsplit(" -> ").next().unwrap_or(p).trim_matches('"'))
            .filter_map(|p| fs::metadata(top.join(p)).ok()?.modified().ok())
            .filter_map(|m| m.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .max()
    });
    commit.max(dirty)
}

// ---------- Computer and graphics card load ----------

mod load {
    #[derive(Default)]
    pub struct Load {
        pub cpu: Option<f64>,
        pub mem_used_gb: f64,
        pub mem_total_gb: f64,
        pub gpu: Option<f64>,
        pub vram_gb: Option<f64>,
    }

    const GB: f64 = 1024.0 * 1024.0 * 1024.0;

    #[cfg(windows)]
    pub use win::Sampler;

    #[cfg(windows)]
    mod win {
        use super::{Load, GB};
        use windows_sys::Win32::System::Performance::*;
        use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

        /// Lets "% Processor Utility" pass 100 while boosting; clamped after.
        const NOCAP100: u32 = 0x8000;

        struct Query {
            q: isize,
            cpu: isize,
            gpu: isize,
            vram: isize,
        }

        impl Drop for Query {
            fn drop(&mut self) {
                unsafe { PdhCloseQuery(self.q) };
            }
        }

        fn wide(s: &str) -> Vec<u16> {
            s.encode_utf16().chain(Some(0)).collect()
        }

        fn add(q: isize, path: &str) -> isize {
            let mut c = 0;
            let ok = unsafe { PdhAddEnglishCounterW(q, wide(path).as_ptr(), 0, &mut c) } == 0;
            if ok { c } else { 0 }
        }

        fn open() -> Option<Query> {
            let mut q = 0;
            if unsafe { PdhOpenQueryW(std::ptr::null(), 0, &mut q) } != 0 {
                return None;
            }
            let query = Query {
                q,
                cpu: add(q, r"\Processor Information(_Total)\% Processor Utility"),
                gpu: add(q, r"\GPU Engine(*engtype_3D)\Utilization Percentage"),
                vram: add(q, r"\GPU Adapter Memory(*)\Dedicated Usage"),
            };
            unsafe { PdhCollectQueryData(q) }; // rates need a first sample...
            std::thread::sleep(std::time::Duration::from_millis(1000)); // ...and time before the second
            Some(query)
        }

        fn one(c: isize) -> Option<f64> {
            if c == 0 {
                return None;
            }
            let mut v: PDH_FMT_COUNTERVALUE = unsafe { std::mem::zeroed() };
            let ok = unsafe { PdhGetFormattedCounterValue(c, PDH_FMT_DOUBLE | NOCAP100, std::ptr::null_mut(), &mut v) } == 0;
            (ok && v.CStatus == 0).then(|| unsafe { v.Anonymous.doubleValue })
        }

        /// The sum over every instance of a wildcard counter.
        fn sum(c: isize) -> Option<f64> {
            if c == 0 {
                return None;
            }
            let (mut size, mut count) = (0u32, 0u32);
            let r = unsafe { PdhGetFormattedCounterArrayW(c, PDH_FMT_DOUBLE, &mut size, &mut count, std::ptr::null_mut()) };
            if r != PDH_MORE_DATA || size == 0 {
                return None;
            }
            let items = size as usize / std::mem::size_of::<PDH_FMT_COUNTERVALUE_ITEM_W>() + 1;
            let mut buf: Vec<PDH_FMT_COUNTERVALUE_ITEM_W> = Vec::with_capacity(items);
            let r = unsafe { PdhGetFormattedCounterArrayW(c, PDH_FMT_DOUBLE, &mut size, &mut count, buf.as_mut_ptr()) };
            if r != 0 {
                return None;
            }
            unsafe { buf.set_len(count as usize) };
            Some(buf.iter().filter(|i| i.FmtValue.CStatus == 0).map(|i| unsafe { i.FmtValue.Anonymous.doubleValue }).sum())
        }

        pub struct Sampler {
            q: Option<Query>,
        }

        impl Sampler {
            pub fn new() -> Self {
                Sampler { q: open() }
            }

            /// Wildcard counters list the programs that existed when they were added.
            pub fn renew(&mut self) {
                self.q = None;
                self.q = open();
            }

            pub fn sample(&mut self) -> Load {
                let mut l = Load::default();
                let mut m: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
                m.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
                if unsafe { GlobalMemoryStatusEx(&mut m) } != 0 {
                    l.mem_total_gb = m.ullTotalPhys as f64 / GB;
                    l.mem_used_gb = (m.ullTotalPhys - m.ullAvailPhys) as f64 / GB;
                }
                if let Some(q) = &self.q {
                    if unsafe { PdhCollectQueryData(q.q) } == 0 {
                        l.cpu = one(q.cpu).map(|v| v.clamp(0.0, 100.0));
                        l.gpu = sum(q.gpu).map(|v| v.clamp(0.0, 100.0));
                        l.vram_gb = sum(q.vram).map(|v| v / GB);
                    }
                }
                l
            }
        }
    }

    #[cfg(not(windows))]
    pub struct Sampler;

    #[cfg(not(windows))]
    impl Sampler {
        pub fn new() -> Self {
            Sampler
        }
        pub fn renew(&mut self) {}
        pub fn sample(&mut self) -> Load {
            Load::default()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("flow-vitals-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    const DAY: u64 = 1_796_428_800_000; // 2026-12-05 00:00 UTC

    fn reply(id: &str, at: &str, out: u64) -> String {
        format!(
            r#"{{"timestamp":"{at}","message":{{"id":"{id}","usage":{{"input_tokens":2,"cache_creation_input_tokens":100,"cache_read_input_tokens":9999,"output_tokens":{out}}}}}}}"#
        ) + "\n"
    }

    #[test]
    fn counts_each_reply_once_from_today_only() {
        let d = tmp("ai");
        let f = d.join("s.jsonl");
        let text = reply("a", "2026-12-04T23:59:00Z", 5) // yesterday
            + &reply("b", "2026-12-05T10:00:00Z", 10)
            + &reply("b", "2026-12-05T10:00:01Z", 10) // same reply, second part
            + r#"{"type":"user","timestamp":"2026-12-05T10:00:02Z"}"# + "\n";
        fs::write(&f, text).unwrap();
        let mut ai = AiUsage::default();
        ai.refresh(&[d.clone()], DAY);
        assert_eq!((ai.tokens, ai.replies), (112, 1));

        // Appended later, and a half-written line: only whole lines count, once.
        let mut more = fs::OpenOptions::new().append(true).open(&f).unwrap();
        use std::io::Write;
        write!(more, "{}{}", reply("c", "2026-12-05T11:00:00Z", 20), r#"{"timestamp":"2026-12-05T11"#).unwrap();
        ai.refresh(&[d.clone()], DAY);
        assert_eq!((ai.tokens, ai.replies), (234, 2));
        ai.refresh(&[d.clone()], DAY);
        assert_eq!((ai.tokens, ai.replies), (234, 2));

        // A new day starts from nothing.
        ai.refresh(&[d.clone()], DAY + 86_400_000);
        assert_eq!((ai.tokens, ai.replies), (0, 0));
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn agents_at_work_come_from_recent_journal_entries() {
        let root = tmp("gate");
        fs::create_dir_all(root.join("gate")).unwrap();
        let now = 10_000_000u64;
        fs::write(
            root.join("gate/s1.jsonl"),
            format!(
                "{}\n{}\n",
                r#"{"t":1,"panel":"p1","about":["tenant"]}"#,
                format_args!(r#"{{"t":{},"panel":"p1","about":["zeromeridian","hanatraflow"]}}"#, now - 1000)
            ),
        )
        .unwrap();
        fs::write(root.join("gate/s2.jsonl"), format!(r#"{{"t":{},"about":["zeromeridian"]}}"#, now - 5000) + "\n").unwrap();
        let w = at_work(&root, now);
        let mut zm = w["zeromeridian"].clone();
        zm.sort();
        assert_eq!(zm, ["outside", "p1"]);
        assert_eq!(w["hanatraflow"], ["p1"]);
        assert!(!w.contains_key("tenant"), "touched too long ago");
        fs::remove_dir_all(root).unwrap();
    }

    /// `cargo test live_vitals -- --ignored --nocapture`: real numbers from this computer.
    #[test]
    #[ignore] // reads this computer's real Claude Code logs
    fn live_week_measure() {
        let now = now_ms();
        let agent = crate::measure::agent_seconds_by_day(&claude_dirs(), crate::measure::week_start(now));
        for (day, s) in &agent {
            println!("{day}: {:.1} agent hours", s / 3600.0);
        }
        let w = crate::measure::week(&agent, &crate::measure::Attention::default(), now);
        println!("week: {:.1} agent hours", w.agent_hours);
        assert!(w.agent_hours > 0.0);
    }

    #[test]
    #[ignore]
    fn live_vitals() {
        let mut s = load::Sampler::new();
        std::thread::sleep(Duration::from_secs(2));
        let l = s.sample();
        println!("cpu {:?} mem {:.1}/{:.1} gpu {:?} vram {:?}", l.cpu, l.mem_used_gb, l.mem_total_gb, l.gpu, l.vram_gb);
        let t = std::time::Instant::now();
        let mut ai = AiUsage::default();
        ai.refresh(&claude_dirs(), today_start_ms());
        println!("ai {} tokens {} replies in {:?}", ai.tokens, ai.replies, t.elapsed());
        let t = std::time::Instant::now();
        ai.refresh(&claude_dirs(), today_start_ms());
        println!("again in {:?}", t.elapsed());
        println!("{:?}", pulses(&crate::boardroom::root(), now_ms()));
    }

    #[test]
    fn load_reads_memory() {
        let l = load::Sampler::new().sample();
        if cfg!(windows) {
            assert!(l.mem_total_gb > 0.5 && l.mem_used_gb > 0.0);
        }
    }
}
