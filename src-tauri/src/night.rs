//! The night shift's "Tonight" list (step 3 of docs/NIGHT-SHIFT-PLAN.md).
//!
//! The director adds up to three jobs: a project, one sentence of what to do,
//! and what "done" looks like. At the start hour (or when he presses Start now)
//! Flow prepares each job for the locked `flow-night` user:
//!
//!   D:\FlowNight\jobs\<id>\job.json   what to do, which local model
//!   D:\FlowNight\jobs\<id>\repo\      a clone of the project's last saved
//!                                     version, on branch flow/night/<id>
//!   D:\FlowNight\jobs\<id>\queued     the go-ahead
//!
//! The night runner (scripts/night/night-runner.ps1, every 5 minutes) does the
//! work and marks the job `finished`. Flow then brings the branch back into the
//! project (never merged) and hands the director a Boardroom card: keep it or
//! throw it away. His answer is carried out here.

use chrono::{Local, Timelike};
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::{FromRow, SqlitePool};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// At most this many jobs waiting or under way.
pub const MAX_JOBS: i64 = 3;
/// Local hour the night shift starts on its own.
pub const START_HOUR: u32 = 1;
const MAX_TASK: usize = 500;
const MAX_DONE: usize = 300;
/// The model LM Studio loads for the night, and the name jobs call it by.
const NIGHT_MODEL_KEY: &str = "openai-gpt-oss-20b-heretic-uncensored-neo-imatrix";
const NIGHT_MODEL_NAME: &str = "flow-night";
const LOCAL_MODEL_URL: &str = "http://127.0.0.1:1234/v1";
/// An answer can be taken back for a few seconds; act only after that.
const UNDO_WINDOW: Duration = Duration::from_secs(12);
const TICK: Duration = Duration::from_secs(20);
/// The night shift starts on its own any time from START_HOUR until this hour
/// (Flow may be opened after 01:00).
const START_UNTIL_HOUR: u32 = 6;
/// A handed-over job the runner hasn't picked up by then: something is wrong with the lock.
const PICKUP_WITHIN: Duration = Duration::from_secs(45 * 60);
/// A job still working after this long is stopped.
const WORK_WITHIN: Duration = Duration::from_secs(3 * 3600);

static START_NOW: AtomicBool = AtomicBool::new(false);
static STARTED_ON: Mutex<Option<String>> = Mutex::new(None);

#[derive(Debug, Clone, Serialize, FromRow, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NightJob {
    pub id: String,
    pub project: String,
    pub folder: String,
    pub task: String,
    pub done: String,
    /// waiting · queued · running · ready · kept · discarded · failed
    pub status: String,
    pub created_at: i64,
    pub base: Option<String>,
    pub summary: Option<String>,
    pub error: Option<String>,
    pub changed_files: Option<i64>,
    pub slide_id: Option<String>,
    pub finished_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tonight {
    pub jobs: Vec<NightJob>,
    pub projects: Vec<String>,
    pub start_hour: u32,
    pub max_jobs: i64,
    /// False until the night lock (setup-night-lock.ps1) has been set up.
    pub lock_ready: bool,
}

pub fn night_root() -> PathBuf {
    std::env::var_os("FLOW_NIGHT_ROOT").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"D:\FlowNight"))
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

pub async fn init(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS night_jobs (
            id TEXT PRIMARY KEY,
            project TEXT NOT NULL,
            folder TEXT NOT NULL,
            task TEXT NOT NULL,
            done TEXT NOT NULL,
            status TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            base TEXT,
            summary TEXT,
            error TEXT,
            changed_files INTEGER,
            slide_id TEXT,
            finished_at INTEGER
        )",
    )
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn jobs(pool: &SqlitePool) -> Result<Vec<NightJob>, String> {
    let since = now_ms() - 14 * 24 * 3600 * 1000;
    sqlx::query_as::<_, NightJob>("SELECT * FROM night_jobs WHERE created_at >= ? ORDER BY created_at DESC")
        .bind(since)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())
}

pub async fn tonight(pool: &SqlitePool, boardroom: &Path) -> Result<Tonight, String> {
    Ok(Tonight {
        jobs: jobs(pool).await?,
        projects: crate::boardroom::project_list(boardroom).into_iter().map(|(name, _)| name).collect(),
        start_hour: START_HOUR,
        max_jobs: MAX_JOBS,
        lock_ready: night_root().join("runner").join("night-runner.ps1").is_file(),
    })
}

fn clean(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub async fn add(pool: &SqlitePool, boardroom: &Path, project: &str, task: &str, done: &str) -> Result<NightJob, String> {
    let (task, done) = (clean(task), clean(done));
    if task.is_empty() {
        return Err("Say in one sentence what the job is.".into());
    }
    if task.chars().count() > MAX_TASK || done.chars().count() > MAX_DONE {
        return Err("Keep it shorter: one sentence for the job, one for what done looks like.".into());
    }
    let (name, folder) = crate::boardroom::project_list(boardroom)
        .into_iter()
        .find(|(n, _)| crate::boardroom::project_key(n) == crate::boardroom::project_key(project))
        .ok_or("That isn't one of your current projects.")?;
    if folder.is_empty() || !Path::new(&folder).join(".git").exists() {
        return Err(format!("{name} has no project folder Flow can copy."));
    }
    let id = format!("{}-{}", Local::now().format("%Y%m%d-%H%M%S"), &uuid::Uuid::new_v4().simple().to_string()[..6]);
    // Count and add in one statement, so the desktop and the tablet can't both slip in a fourth.
    let added = sqlx::query(
        "INSERT INTO night_jobs (id, project, folder, task, done, status, created_at)
         SELECT ?,?,?,?,?, 'waiting', ?
         WHERE (SELECT COUNT(*) FROM night_jobs WHERE status IN ('waiting','queued','running')) < ?",
    )
    .bind(&id)
    .bind(&name)
    .bind(&folder)
    .bind(&task)
    .bind(&done)
    .bind(now_ms())
    .bind(MAX_JOBS)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    if added.rows_affected() == 0 {
        return Err(format!("Tonight is full: at most {MAX_JOBS} jobs."));
    }
    get(pool, &id).await
}

async fn get(pool: &SqlitePool, id: &str) -> Result<NightJob, String> {
    sqlx::query_as::<_, NightJob>("SELECT * FROM night_jobs WHERE id = ?")
        .bind(id)
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())
}

pub async fn remove(pool: &SqlitePool, id: &str) -> Result<(), String> {
    let done = sqlx::query("DELETE FROM night_jobs WHERE id = ? AND status = 'waiting'")
        .bind(id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    if done.rows_affected() == 0 {
        return Err("Only a job that hasn't started can be removed.".into());
    }
    Ok(())
}

pub fn start_now() {
    START_NOW.store(true, Ordering::SeqCst);
}

async fn set(pool: &SqlitePool, id: &str, status: &str) {
    let _ = sqlx::query("UPDATE night_jobs SET status = ? WHERE id = ?").bind(status).bind(id).execute(pool).await;
}

/// Run git with arguments (never a shell); stdout on success.
fn git(dir: &Path, args: &[&str]) -> Result<String, String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .map_err(|e| format!("git could not start: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().lines().last().unwrap_or("git failed").to_string())
    }
}

pub fn branch(id: &str) -> String {
    format!("flow/night/{id}")
}

/// Copy the project's last saved version into the night user's work area.
fn prepare(job: &NightJob, root: &Path) -> Result<String, String> {
    let project = Path::new(&job.folder);
    let dir = root.join("jobs").join(&job.id);
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let base = git(project, &["rev-parse", "HEAD"])?;
    let repo = dir.join("repo");
    let out = Command::new("git")
        .args(["clone", "--quiet", "--no-hardlinks"])
        .arg(project)
        .arg(&repo)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(format!("Could not copy the project: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    // The copy must not know its way back: no address to push to.
    git(&repo, &["remote", "remove", "origin"])?;
    git(&repo, &["checkout", "-q", "-b", &branch(&job.id)])?;
    let spec = json!({
        "id": job.id,
        "base": base,
        "task": job.task,
        "done": job.done,
        "baseUrl": LOCAL_MODEL_URL,
        "model": NIGHT_MODEL_NAME,
        "maxMinutes": 90,
        "maxSteps": 40,
    });
    fs::write(dir.join("job.json"), serde_json::to_vec_pretty(&spec).unwrap_or_default()).map_err(|e| e.to_string())?;
    fs::write(dir.join("queued"), b"").map_err(|e| e.to_string())?;
    Ok(base)
}

/// Make sure the night model is loaded in LM Studio (best effort: a job that
/// can't reach it comes back with that reason).
fn ensure_model() {
    let Some(lms) = dirs::home_dir().map(|h| h.join(".lmstudio").join("bin").join("lms.exe")).filter(|p| p.is_file()) else {
        return;
    };
    let _ = Command::new(&lms).args(["server", "start"]).output();
    let loaded = Command::new(&lms).args(["ps"]).output().map(|o| String::from_utf8_lossy(&o.stdout).contains(NIGHT_MODEL_NAME)).unwrap_or(false);
    if !loaded {
        // Unloaded again after 3 idle hours, so the graphics card is free by morning.
        let _ = Command::new(&lms)
            .args(["load", NIGHT_MODEL_KEY, "--gpu", "max", "-c", "32768", "--ttl", "10800", "--identifier", NIGHT_MODEL_NAME, "-y"])
            .output();
    }
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

/// At most `max` characters, cut at a word; file paths shortened to the file name.
fn fit(text: &str, max: usize) -> String {
    let plain: Vec<String> = text
        .split_whitespace()
        .map(|w| if w.contains(['/', '\\']) { w.rsplit(['/', '\\']).next().unwrap_or(w).to_string() } else { w.to_string() })
        .collect();
    let mut out = String::new();
    for w in plain {
        if out.chars().count() + w.chars().count() + 1 > max.saturating_sub(1) {
            out.push('…');
            return out;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(&w);
    }
    out
}


/// A Boardroom card, written the way scripts/present.mjs writes one.
fn hand_in(boardroom: &Path, slide: Value) -> Result<String, String> {
    let slug: String = crate::boardroom::project_key(slide["project"].as_str().unwrap_or("project"));
    let id = format!("{}-{}-{}", now_ms(), if slug.is_empty() { "project".into() } else { slug }, &uuid::Uuid::new_v4().simple().to_string()[..4]);
    let tmp = boardroom.join(format!(".tmp-{id}"));
    fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    fs::write(tmp.join("slide.json"), slide.to_string()).map_err(|e| e.to_string())?;
    fs::rename(&tmp, boardroom.join(&id)).map_err(|e| e.to_string())?;
    Ok(id)
}

pub const KEEP: &str = "Keep it";
pub const THROW: &str = "Throw it away";
pub const AGAIN: &str = "Try again tomorrow night";
pub const DROP: &str = "Drop it";

/// Pure: the card for a finished job.
pub fn card(job: &NightJob, changed: i64, done: bool, summary: &str, error: Option<&str>) -> Value {
    let task = fit(&job.task, 60);
    if changed > 0 {
        json!({
            "project": job.project, "kind": "decision", "created": now_ms(),
            "title": if done { format!("Night job ready: {task}") } else { format!("Night job half done: {task}") },
            "points": [fit(summary, 110), format!("{changed} file{} changed, kept apart from your work", if changed == 1 { "" } else { "s" })],
            "options": [
                { "name": KEEP, "detail": "Keep it to one side, ready to add to the project when you say.", "recommended": done },
                { "name": THROW, "detail": "Delete the night's work.", "recommended": !done }
            ]
        })
    } else {
        json!({
            "project": job.project, "kind": "decision", "created": now_ms(),
            "title": format!("Night job didn't get done: {task}"),
            "points": [fit(error.filter(|e| !e.is_empty()).unwrap_or(if summary.is_empty() { "Nothing was changed." } else { summary }), 110)],
            "options": [
                { "name": AGAIN, "detail": "Put it back on tonight's list.", "recommended": true },
                { "name": DROP, "detail": "Forget this job." }
            ]
        })
    }
}

/// Bring a finished job back: fetch its branch into the project, hand in the card.
fn collect(job: &NightJob, root: &Path, boardroom: &Path) -> (String, Option<String>, Option<String>, i64, Option<String>) {
    let dir = root.join("jobs").join(&job.id);
    let result = read_json(&dir.join("result.json")).unwrap_or(Value::Null);
    let summary = result["summary"].as_str().unwrap_or("").to_string();
    let mut error = result["error"].as_str().map(str::to_string);
    if result.is_null() {
        error = Some("The night agent stopped without a report.".into());
    }
    let done = result["done"] == true;
    let commit = fs::read_to_string(dir.join("commit.txt")).unwrap_or_default().trim().to_string();
    let project = Path::new(&job.folder);
    let mut changed = 0;
    if !commit.is_empty() {
        // From the sealed bundle file, never by running git inside the night user's folder:
        // that folder's git settings are the night user's to write.
        let refspec = format!("HEAD:{}", branch(&job.id));
        match git(project, &["-c", "transfer.fsckObjects=true", "fetch", "--quiet", "--force", &dir.join("work.bundle").to_string_lossy(), &refspec]) {
            Ok(_) => {
                let base = job.base.clone().unwrap_or_else(|| "HEAD".into());
                changed = git(project, &["diff", "--name-only", &base, &branch(&job.id)])
                    .map(|o| o.lines().filter(|l| !l.is_empty()).count() as i64)
                    .unwrap_or(0);
            }
            Err(e) => {
                tracing::warn!("night job {}: fetch failed: {e}", job.id);
                error = Some("The night's work couldn't be brought back into the project.".into());
            }
        }
    }
    let slide = hand_in(boardroom, card(job, changed, done, &summary, error.as_deref())).ok();
    let status = if changed > 0 { "ready" } else { "failed" };
    (status.into(), Some(summary).filter(|s| !s.is_empty()), error, changed, slide)
}

/// Stop a job that can't go on and tell the director on a card, with another try offered.
async fn give_up(pool: &SqlitePool, job: &NightJob, boardroom: &Path, root: &Path, reason: &str) {
    let _ = fs::remove_file(root.join("jobs").join(&job.id).join("queued")); // the runner leaves it alone now
    let slide = hand_in(boardroom, card(job, 0, false, "", Some(reason))).ok();
    let _ = sqlx::query("UPDATE night_jobs SET status = 'failed', error = ?, slide_id = ?, finished_at = ? WHERE id = ?")
        .bind(reason)
        .bind(slide)
        .bind(now_ms())
        .bind(&job.id)
        .execute(pool)
        .await;
}

fn age_of(path: &Path) -> Option<Duration> {
    fs::metadata(path).ok()?.modified().ok()?.elapsed().ok()
}

/// Carry out the director's answer on a job's card.
fn answered(job: &NightJob, boardroom: &Path, root: &Path) -> Option<&'static str> {
    let slide = boardroom.join(job.slide_id.as_deref()?);
    let path = slide.join("answer.json");
    let age = fs::metadata(&path).ok()?.modified().ok()?.elapsed().ok()?;
    if age < UNDO_WINDOW {
        return None;
    }
    let choice = read_json(&path)?["text"].as_str()?.to_string();
    let project = Path::new(&job.folder);
    let next = match choice.as_str() {
        KEEP => "kept",
        THROW => {
            let _ = git(project, &["branch", "-D", &branch(&job.id)]);
            "discarded"
        }
        AGAIN => {
            // A fresh start tomorrow: the old attempt's branch would block bringing the new one back.
            let _ = git(project, &["branch", "-D", &branch(&job.id)]);
            "waiting"
        }
        _ => "discarded",
    };
    // Delivered: the same rename an agent's waiter does.
    fs::rename(&path, slide.join("received.json")).ok()?;
    let _ = fs::remove_dir_all(root.join("jobs").join(&job.id));
    Some(next)
}

fn should_start(now_hour: u32, today: &str) -> bool {
    if START_NOW.swap(false, Ordering::SeqCst) {
        return true;
    }
    let mut started = STARTED_ON.lock().unwrap_or_else(|e| e.into_inner());
    if (START_HOUR..START_UNTIL_HOUR).contains(&now_hour) && started.as_deref() != Some(today) {
        *started = Some(today.to_string());
        return true;
    }
    false
}

/// One pass: start the night if it's time, follow jobs, carry out answers.
pub async fn tick(pool: &SqlitePool, boardroom: &Path) {
    let root = night_root();
    let Ok(all) = jobs(pool).await else { return };
    let now = Local::now();
    if all.iter().any(|j| j.status == "waiting") && should_start(now.hour(), &now.format("%Y-%m-%d").to_string()) {
        let _ = tokio::task::spawn_blocking(ensure_model).await;
        for job in all.iter().filter(|j| j.status == "waiting") {
            let (j, r) = (job.clone(), root.clone());
            match tokio::task::spawn_blocking(move || prepare(&j, &r)).await.unwrap_or_else(|e| Err(e.to_string())) {
                Ok(base) => {
                    let _ = sqlx::query("UPDATE night_jobs SET status = 'queued', base = ?, error = NULL WHERE id = ?")
                        .bind(base)
                        .bind(&job.id)
                        .execute(pool)
                        .await;
                }
                Err(e) => {
                    tracing::warn!("night job {}: prepare failed: {e}", job.id);
                    give_up(pool, job, boardroom, &root, "Flow couldn't copy the project for the night shift.").await;
                }
            }
        }
    }
    for job in all.iter().filter(|j| j.status == "queued" || j.status == "running") {
        let dir = root.join("jobs").join(&job.id);
        if dir.join("finished").exists() {
            let (j, r, b) = (job.clone(), root.clone(), boardroom.to_path_buf());
            if let Ok((status, summary, error, changed, slide)) = tokio::task::spawn_blocking(move || collect(&j, &r, &b)).await {
                let _ = sqlx::query(
                    "UPDATE night_jobs SET status = ?, summary = ?, error = ?, changed_files = ?, slide_id = ?, finished_at = ? WHERE id = ?",
                )
                .bind(status)
                .bind(summary)
                .bind(error)
                .bind(changed)
                .bind(slide)
                .bind(now_ms())
                .bind(&job.id)
                .execute(pool)
                .await;
            }
        } else if dir.join("running").exists() {
            if job.status == "queued" {
                set(pool, &job.id, "running").await;
            }
            if age_of(&dir.join("running")).is_some_and(|a| a > WORK_WITHIN) {
                give_up(pool, job, boardroom, &root, "The night shift ran out of time on this job.").await;
            }
        } else if age_of(&dir.join("queued")).is_some_and(|a| a > PICKUP_WITHIN) {
            give_up(pool, job, boardroom, &root, "The night shift never picked this job up. The night lock may need setting up again.").await;
        }
    }
    for job in all.iter().filter(|j| (j.status == "ready" || j.status == "failed") && j.slide_id.is_some()) {
        if let Some(next) = answered(job, boardroom, &root) {
            if next == "waiting" {
                let _ = sqlx::query(
                    "UPDATE night_jobs SET status = 'waiting', base = NULL, summary = NULL, error = NULL, changed_files = NULL, slide_id = NULL, finished_at = NULL WHERE id = ?",
                )
                .bind(&job.id)
                .execute(pool)
                .await;
            } else {
                set(pool, &job.id, next).await;
            }
        }
    }
}

pub fn start(pool: SqlitePool) {
    tokio::spawn(async move {
        loop {
            tick(&pool, &crate::boardroom::root()).await;
            tokio::time::sleep(TICK).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job() -> NightJob {
        NightJob {
            id: "20261208-010000-abc123".into(),
            project: "HANATRA FLOW".into(),
            folder: "D:/x".into(),
            task: "Fix the add function so it adds instead of subtracting numbers in the maths helper file".into(),
            done: "add(2,3) is 5".into(),
            status: "running".into(),
            created_at: 0,
            base: None,
            summary: None,
            error: None,
            changed_files: None,
            slide_id: None,
            finished_at: None,
        }
    }

    #[test]
    fn a_finished_job_asks_keep_or_throw_away() {
        let c = card(&job(), 2, true, "Fixed the add function.", None);
        assert_eq!(c["kind"], "decision");
        assert!(c["title"].as_str().unwrap().starts_with("Night job ready: Fix the add function"));
        assert_eq!(c["options"][0]["name"], KEEP);
        assert_eq!(c["options"][0]["recommended"], true);
        assert!(c["points"][1].as_str().unwrap().starts_with("2 files changed"));
    }

    #[test]
    fn a_job_that_changed_nothing_offers_another_night() {
        let c = card(&job(), 0, false, "", Some("The local model answered 404"));
        assert!(c["title"].as_str().unwrap().contains("didn't get done"));
        assert_eq!(c["options"][0]["name"], AGAIN);
        assert_eq!(c["points"][0], "The local model answered 404");
    }

    #[test]
    fn cards_stay_short_and_show_file_names_not_paths() {
        let long = "word ".repeat(200);
        let c = card(&job(), 1, true, &long, None);
        assert!(c["points"][0].as_str().unwrap().chars().count() <= 110);
        assert!(c["title"].as_str().unwrap().chars().count() <= 90);
        let c = card(&job(), 1, true, r"Fixed D:\HANATRA\x\src\math.js and src/lib/a.ts", None);
        assert_eq!(c["points"][0], "Fixed math.js and a.ts");
    }

    #[test]
    fn starts_once_at_the_start_hour_or_when_asked() {
        assert!(!should_start(START_UNTIL_HOUR, "2026-12-08"));
        assert!(!should_start(23, "2026-12-08"));
        assert!(should_start(START_HOUR + 1, "2026-12-08")); // Flow opened at 02:00 still starts
        assert!(!should_start(START_HOUR, "2026-12-08"));
        assert!(!should_start(START_HOUR, "2026-12-08"));
        start_now();
        assert!(should_start(12, "2026-12-08"));
        assert!(should_start(START_HOUR, "2026-12-09"));
    }

    /// The whole night, for real: the locked flow-night user's runner does the job
    /// with the local model (LM Studio, "flow-night" loaded). Takes up to ~15 minutes.
    #[tokio::test]
    #[ignore]
    async fn live_whole_night() {
        let base = std::env::temp_dir().join(format!("night-live-{}", std::process::id()));
        let project = base.join("project");
        let boardroom = base.join("boardroom");
        fs::create_dir_all(&project).unwrap();
        fs::create_dir_all(&boardroom).unwrap();
        git(&project, &["init", "-q"]).unwrap();
        fs::write(project.join("math.js"), "function add(a, b) {
  return a - b;
}
module.exports = { add };
").unwrap();
        git(&project, &["add", "-A"]).unwrap();
        git(&project, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]).unwrap();
        fs::write(boardroom.join("projects.json"), json!([{ "name": "NIGHT TEST", "folder": project }]).to_string()).unwrap();
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        init(&pool).await.unwrap();
        let job = add(&pool, &boardroom, "NIGHT TEST", "The add function in math.js subtracts. Make it add.", "add(2, 3) is 5").await.unwrap();
        start_now();
        let deadline = std::time::Instant::now() + Duration::from_secs(15 * 60);
        let mut last = String::new();
        loop {
            tick(&pool, &boardroom).await;
            let j = get(&pool, &job.id).await.unwrap();
            if j.status != last {
                println!("{:?} status: {}", std::time::Instant::now(), j.status);
                last = j.status.clone();
            }
            if j.status == "ready" || j.status == "failed" {
                println!("{j:#?}");
                assert_eq!(j.status, "ready", "{:?}", j.error);
                assert!(j.changed_files.unwrap_or(0) >= 1);
                let fixed = git(&project, &["show", &format!("{}:math.js", branch(&job.id))]).unwrap();
                assert!(fixed.contains("a + b"), "{fixed}");
                assert_eq!(fs::read_to_string(project.join("math.js")).unwrap().contains("a - b"), true, "the director's copy is untouched");
                let slide = read_json(&boardroom.join(j.slide_id.unwrap()).join("slide.json")).unwrap();
                println!("card: {slide}");
                break;
            }
            assert!(std::time::Instant::now() < deadline, "no result in 15 minutes (status {})", j.status);
            tokio::time::sleep(Duration::from_secs(10)).await;
        }
        let _ = fs::remove_dir_all(night_root().join("jobs").join(&job.id));
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn answers_are_carried_out_only_after_the_undo_window() {
        let base = std::env::temp_dir().join(format!("night-answer-{}", std::process::id()));
        let project = base.join("project");
        fs::create_dir_all(&project).unwrap();
        git(&project, &["init", "-q"]).unwrap();
        fs::write(project.join("a.txt"), "x").unwrap();
        git(&project, &["add", "-A"]).unwrap();
        git(&project, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]).unwrap();
        let mut j = job();
        j.folder = project.to_string_lossy().into();
        git(&project, &["branch", &branch(&j.id)]).unwrap();
        let boardroom = base.join("boardroom");
        let slide = boardroom.join("s1");
        fs::create_dir_all(&slide).unwrap();
        j.slide_id = Some("s1".into());
        let answer = slide.join("answer.json");
        fs::write(&answer, json!({ "verdict": "choose", "text": THROW }).to_string()).unwrap();
        // Just answered: it can still be taken back, so nothing happens yet.
        assert_eq!(answered(&j, &boardroom, &base), None);
        let old = SystemTime::now() - Duration::from_secs(60);
        fs::File::options().write(true).open(&answer).unwrap().set_modified(old).unwrap();
        assert_eq!(answered(&j, &boardroom, &base), Some("discarded"));
        assert!(slide.join("received.json").exists(), "delivered like an agent's answer");
        assert!(git(&project, &["branch", "--list", &branch(&j.id)]).unwrap().is_empty(), "the night's branch is gone");
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn prepare_copies_the_saved_version_with_no_way_back() {
        let base = std::env::temp_dir().join(format!("night-prep-{}", std::process::id()));
        let project = base.join("project");
        fs::create_dir_all(&project).unwrap();
        git(&project, &["init", "-q"]).unwrap();
        fs::write(project.join("a.txt"), "saved").unwrap();
        git(&project, &["add", "-A"]).unwrap();
        git(&project, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]).unwrap();
        fs::write(project.join("a.txt"), "unsaved edit").unwrap(); // not part of the copy
        let mut j = job();
        j.folder = project.to_string_lossy().into();
        let root = base.join("night");
        let head = prepare(&j, &root).unwrap();
        let dir = root.join("jobs").join(&j.id);
        assert_eq!(fs::read_to_string(dir.join("repo/a.txt")).unwrap(), "saved");
        assert_eq!(git(&dir.join("repo"), &["remote"]).unwrap(), "");
        assert_eq!(git(&dir.join("repo"), &["branch", "--show-current"]).unwrap(), branch(&j.id));
        assert_eq!(read_json(&dir.join("job.json")).unwrap()["model"], NIGHT_MODEL_NAME);
        assert!(dir.join("queued").exists());
        assert_eq!(head.len(), 40);
        let _ = fs::remove_dir_all(base);
    }
}
