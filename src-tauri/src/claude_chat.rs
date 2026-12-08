//! Structured Claude Code chat for one task workspace.
//!
//! One Claude session per task. Each turn runs the installed `claude` CLI in
//! print/stream-json mode in the task's worktree; the session id is persisted so
//! the next turn — or the next app launch — resumes the same conversation.
//!
//! Safety: chat is plan mode with permission prompts denied, so it can read,
//! reason and use read-only tools, but cannot edit task files. "Continue in
//! terminal" starts a *forked* copy with full tools; the chat keeps its original
//! session, so there is never a second writer to one session. The prompt goes
//! through stdin, never through a shell, and only one turn per task may run at a
//! time.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use futures::stream::Stream;
use serde_json::{json, Value};
use sqlx::SqlitePool;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::Notify;
use uuid::Uuid;

use crate::worktrees::TaskWorktree;

const MAX_PROMPT_CHARS: usize = 20_000;
const MAX_REPLY_CHARS: usize = 200_000;
const STDERR_CAP: u64 = 64 * 1024;
/// No output for this long means the child is wedged; kill it rather than hold
/// the task's single turn forever. Active tool turns always emit events.
const TURN_IDLE_TIMEOUT: Duration = Duration::from_secs(600);

enum NextLine {
    Line(std::io::Result<Option<String>>),
    Cancelled,
    Idle,
}

/// The only stream-json shapes chat uses. Keeping this pure means the Claude
/// protocol can be tested without launching the CLI.
#[derive(Debug, PartialEq)]
enum ClaudeEvent {
    Session(String),
    Text(String),
    Tool(String),
    Finished { text: String, is_error: bool },
}

fn parse_stream_event(event: &Value) -> Vec<ClaudeEvent> {
    let mut parsed = Vec::new();
    match event["type"].as_str() {
        Some("system") if event["subtype"] == "init" => {
            if let Some(id) = event["session_id"].as_str() {
                if valid_session_id(id) {
                    parsed.push(ClaudeEvent::Session(id.to_string()));
                }
            }
        }
        Some("assistant") => {
            if let Some(blocks) = event["message"]["content"].as_array() {
                for block in blocks {
                    match block["type"].as_str() {
                        Some("text") => {
                            let text = block["text"].as_str().unwrap_or("");
                            if !text.is_empty() {
                                parsed.push(ClaudeEvent::Text(text.to_string()));
                            }
                        }
                        Some("tool_use") => {
                            if let Some(name) = block["name"].as_str() {
                                parsed.push(ClaudeEvent::Tool(name.to_string()));
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
        Some("result") => parsed.push(ClaudeEvent::Finished {
            text: event["result"].as_str().unwrap_or("").to_string(),
            is_error: event["is_error"].as_bool().unwrap_or(false),
        }),
        _ => {}
    }
    parsed
}

#[derive(Debug, Clone, serde::Serialize, sqlx::FromRow)]
pub struct TaskChatMessage {
    pub id: String,
    pub task_id: String,
    pub role: String,
    pub content: String,
    pub created_at: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct TaskChatState {
    pub messages: Vec<TaskChatMessage>,
    pub session_id: Option<String>,
    pub available: bool,
}

async fn get_task(pool: &SqlitePool, task_id: &str) -> Result<TaskWorktree, String> {
    sqlx::query_as::<_, TaskWorktree>(
        "SELECT id, repo, name, slug, path, branch, base, created_at, shared_deps
         FROM task_worktrees WHERE id = ?",
    )
    .bind(task_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| "That task no longer exists".to_string())
}

fn valid_session_id(id: &str) -> bool {
    // The frontend builds a terminal command from this id; only the canonical
    // hyphenated form is accepted, never braces or a bare 32-char hex string.
    Uuid::parse_str(id)
        .map(|parsed| parsed.hyphenated().to_string() == id.to_ascii_lowercase())
        .unwrap_or(false)
}

pub async fn session(pool: &SqlitePool, task_id: &str) -> Result<Option<String>, String> {
    let row: Option<(String,)> =
        sqlx::query_as("SELECT session_id FROM task_claude_sessions WHERE task_id = ?")
            .bind(task_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| e.to_string())?;
    Ok(row.map(|r| r.0).filter(|id| valid_session_id(id)))
}

async fn save_session(pool: &SqlitePool, task_id: &str, session_id: &str) -> Result<(), String> {
    if !valid_session_id(session_id) {
        return Err("Claude returned an invalid session id".to_string());
    }
    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO task_claude_sessions (task_id, session_id, created_at, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(task_id) DO UPDATE SET
            session_id = excluded.session_id,
            updated_at = excluded.updated_at",
    )
    .bind(task_id)
    .bind(session_id)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub async fn messages(pool: &SqlitePool, task_id: &str) -> Result<Vec<TaskChatMessage>, String> {
    sqlx::query_as::<_, TaskChatMessage>(
        "SELECT id, task_id, role, content, created_at
         FROM task_chat_messages WHERE task_id = ? ORDER BY rowid",
    )
    .bind(task_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())
}

async fn save_message(
    pool: &SqlitePool,
    task_id: &str,
    role: &str,
    content: &str,
) -> Result<TaskChatMessage, String> {
    let message = TaskChatMessage {
        id: Uuid::new_v4().to_string(),
        task_id: task_id.to_string(),
        role: role.to_string(),
        content: content.to_string(),
        created_at: chrono::Utc::now().to_rfc3339(),
    };
    sqlx::query(
        "INSERT INTO task_chat_messages (id, task_id, role, content, created_at)
         VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&message.id)
    .bind(&message.task_id)
    .bind(&message.role)
    .bind(&message.content)
    .bind(&message.created_at)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(message)
}

pub async fn state(pool: &SqlitePool, task_id: &str) -> Result<TaskChatState, String> {
    get_task(pool, task_id).await?;
    Ok(TaskChatState {
        messages: messages(pool, task_id).await?,
        session_id: session(pool, task_id).await?,
        available: resolve_claude().await.is_ok(),
    })
}

/// Start a clean conversation for this task. Refused while a turn runs.
pub async fn reset(pool: &SqlitePool, task_id: &str) -> Result<(), String> {
    get_task(pool, task_id).await?;
    if is_busy(task_id) {
        return Err("A reply is still running. Wait for it to finish first.".to_string());
    }
    delete_transcript(pool, task_id).await
}

/// One live Claude child per task. The control lets task removal cancel the
/// turn (and wait for its cwd handle to drop) before the folder is deleted.
struct TurnControl {
    cancel: AtomicBool,
    notify: Notify,
}

static CONTROLS: OnceLock<Mutex<HashMap<String, Arc<TurnControl>>>> = OnceLock::new();
static CLAUDE_PATH: OnceLock<PathBuf> = OnceLock::new();

fn controls() -> &'static Mutex<HashMap<String, Arc<TurnControl>>> {
    CONTROLS.get_or_init(|| Mutex::new(HashMap::new()))
}

struct Inflight(String);

impl Drop for Inflight {
    fn drop(&mut self) {
        let mut map = controls().lock().unwrap_or_else(|e| e.into_inner());
        map.remove(&self.0);
    }
}

fn try_begin(task_id: &str) -> Option<(Inflight, Arc<TurnControl>)> {
    let mut map = controls().lock().unwrap_or_else(|e| e.into_inner());
    if map.contains_key(task_id) {
        return None;
    }
    let control = Arc::new(TurnControl {
        cancel: AtomicBool::new(false),
        notify: Notify::new(),
    });
    map.insert(task_id.to_string(), control.clone());
    Some((Inflight(task_id.to_string()), control))
}

pub fn is_busy(task_id: &str) -> bool {
    controls()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains_key(task_id)
}

/// Ask this task's live turn to stop, then wait for its child and cwd handle
/// to drop. Used before removing the worktree; safe when nothing is running.
pub async fn stop_task(task_id: &str) -> bool {
    let control = {
        let map = controls().lock().unwrap_or_else(|e| e.into_inner());
        map.get(task_id).cloned()
    };
    let Some(control) = control else {
        // Nothing was running: the task is already clear.
        return true;
    };
    control.cancel.store(true, Ordering::SeqCst);
    control.notify.notify_one();
    for _ in 0..40 {
        if !is_busy(task_id) {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    !is_busy(task_id)
}

/// Stop every live chat child when Flow itself is closing. Brief block gives
/// the runtime a moment to run the kill before the process disappears.
pub fn stop_all() {
    let live: Vec<Arc<TurnControl>> = {
        let map = controls().lock().unwrap_or_else(|e| e.into_inner());
        map.values().cloned().collect()
    };
    if live.is_empty() {
        return;
    }
    for control in live {
        control.cancel.store(true, Ordering::SeqCst);
        control.notify.notify_one();
    }
    // The app is exiting; give the runtime up to two seconds to kill children
    // and release the task folders.
    for _ in 0..40 {
        if controls()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_empty()
        {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Delete the task's chat transcript once its workspace is gone.
pub async fn delete_transcript(pool: &SqlitePool, task_id: &str) -> Result<(), String> {
    sqlx::query("DELETE FROM task_chat_messages WHERE task_id = ?")
        .bind(task_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    sqlx::query("DELETE FROM task_claude_sessions WHERE task_id = ?")
        .bind(task_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Fixed CLI policy. Plan mode + nobody to answer prompts = read-only chat.
pub fn claude_args(resume: Option<&str>, new_session: &str) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "-p".into(),
        "--output-format".into(),
        "stream-json".into(),
        "--verbose".into(),
        "--permission-mode".into(),
        "plan".into(),
        "--permission-prompts".into(),
        "none".into(),
        // A task may carry its own .claude settings/MCP servers. Chat is a
        // read-only room, not a licence to run someone else's hooks, so load no
        // settings sources and no MCP config at all.
        "--setting-sources".into(),
        "".into(),
        "--strict-mcp-config".into(),
    ];
    match resume {
        Some(id) if valid_session_id(id) => {
            args.push("--resume".into());
            args.push(id.to_string());
        }
        _ => {
            args.push("--session-id".into());
            args.push(new_session.to_string());
        }
    }
    args
}

async fn resolve_claude() -> Result<PathBuf, String> {
    if let Some(path) = CLAUDE_PATH.get() {
        return Ok(path.clone());
    }
    #[cfg(windows)]
    let (finder, arg) = ("where.exe", "claude");
    #[cfg(not(windows))]
    let (finder, arg) = ("which", "claude");

    let mut finder_cmd = tokio::process::Command::new(finder);
    finder_cmd.arg(arg);
    hide_console(&mut finder_cmd);
    let out = finder_cmd
        .output()
        .await
        .map_err(|e| format!("cannot look for Claude Code: {e}"))?;
    if !out.status.success() {
        return Err("Claude Code is not on PATH. Install it, then try again.".to_string());
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut cmd_shim: Option<PathBuf> = None;
    for line in text.lines() {
        let path = PathBuf::from(line.trim());
        if !path.is_file() {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext == "cmd" || ext == "bat" {
            if cmd_shim.is_none() {
                cmd_shim = Some(path);
            }
            continue;
        }
        if ext == "exe" || cfg!(not(windows)) {
            let _ = CLAUDE_PATH.set(path.clone());
            return Ok(path);
        }
    }
    if let Some(path) = cmd_shim {
        let _ = CLAUDE_PATH.set(path.clone());
        return Ok(path);
    }
    Err("Claude Code is not on PATH. Install it, then try again.".to_string())
}

fn hide_console(cmd: &mut tokio::process::Command) {
    #[cfg(windows)]
    {
        // Flow is a GUI-subsystem app; without this every CLI turn flashes a
        // console window and breaks the one-window experience.
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

fn cmd_line(exe: &Path, args: &[String]) -> String {
    // `call` is the reliable way to run a .cmd from `cmd /C` (a bare quoted
    // script path gets its quotes mangled). Quote every argument, including the
    // empty --setting-sources value, so the shim sees the same argv.
    let mut line = format!("call \"{}\"", exe.display());
    for arg in args {
        line.push(' ');
        line.push('"');
        line.push_str(arg);
        line.push('"');
    }
    line
}

fn claude_command(exe: &Path, args: &[String]) -> tokio::process::Command {
    let ext = exe
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext == "cmd" || ext == "bat" {
        // npm installs a .cmd shim; CreateProcess cannot run it directly.
        // `raw_arg` avoids Rust's CommandLineToArgvW quoting, which cmd does
        // not understand.
        let mut cmd = tokio::process::Command::new("cmd.exe");
        cmd.arg("/C");
        #[cfg(windows)]
        cmd.raw_arg(cmd_line(exe, args));
        #[cfg(not(windows))]
        cmd.arg(cmd_line(exe, args));
        hide_console(&mut cmd);
        cmd
    } else {
        let mut cmd = tokio::process::Command::new(exe);
        cmd.args(args);
        hide_console(&mut cmd);
        cmd
    }
}

fn friendly_error(stderr: &str, fallback: &str) -> String {
    let text = stderr.trim();
    if text.is_empty() {
        return fallback.to_string();
    }
    let count = text.chars().count();
    text.chars().skip(count.saturating_sub(1200)).collect()
}

/// Run one chat turn and emit small JSON events for the SSE endpoint:
/// `session`, `text`, `tool`, `error`, `done`.
pub fn stream_turn(
    pool: SqlitePool,
    task_id: String,
    content: String,
) -> impl Stream<Item = Value> + Send + 'static {
    async_stream::stream! {
        let Some((_guard, control)) = try_begin(&task_id) else {
            yield json!({"error": "A reply is still running for this task. Wait for it to finish."});
            yield json!({"done": true, "content": ""});
            return;
        };

        let content = content.trim().to_string();
        if content.is_empty() {
            yield json!({"error": "Write a message first."});
            yield json!({"done": true, "content": ""});
            return;
        }
        if content.chars().count() > MAX_PROMPT_CHARS {
            yield json!({"error": format!("Message is too long ({} characters max).", MAX_PROMPT_CHARS)});
            yield json!({"done": true, "content": ""});
            return;
        }

        let task = match get_task(&pool, &task_id).await {
            Ok(task) => task,
            Err(e) => {
                yield json!({"error": e});
                yield json!({"done": true, "content": ""});
                return;
            }
        };
        if !Path::new(&task.path).is_dir() {
            yield json!({"error": "This task's folder is missing."});
            yield json!({"done": true, "content": ""});
            return;
        }

        let existing = session(&pool, &task_id).await.unwrap_or(None);
        let new_session = Uuid::new_v4().to_string();
        let args = claude_args(existing.as_deref(), &new_session);
        let exe = match resolve_claude().await {
            Ok(exe) => exe,
            Err(e) => {
                yield json!({"error": e});
                yield json!({"done": true, "content": ""});
                return;
            }
        };

        if let Err(e) = save_message(&pool, &task_id, "user", &content).await {
            yield json!({"error": format!("Could not save the message: {e}")});
            yield json!({"done": true, "content": ""});
            return;
        }
        if control.cancel.load(Ordering::SeqCst) {
            yield json!({"error": "Turn stopped."});
            yield json!({"done": true, "content": ""});
            return;
        }

        let mut cmd = claude_command(&exe, &args);
        cmd.current_dir(&task.path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            // A Flow started by another Claude must still launch a real session.
            .env_remove("CLAUDECODE");

        let mut child = match cmd.spawn() {
            Ok(child) => child,
            Err(e) => {
                yield json!({"error": format!("Could not start Claude Code: {e}")});
                yield json!({"done": true, "content": ""});
                return;
            }
        };

        if let Some(mut stdin) = child.stdin.take() {
            if let Err(e) = stdin.write_all(content.as_bytes()).await {
                let _ = child.kill().await;
                yield json!({"error": format!("Could not send the message to Claude: {e}")});
                yield json!({"done": true, "content": ""});
                return;
            }
            // Drop closes stdin so the CLI starts the turn.
        }

        let stderr_pipe = child.stderr.take();
        let stderr_task = tokio::spawn(async move {
            let mut text = String::new();
            if let Some(stderr) = stderr_pipe {
                let _ = stderr.take(STDERR_CAP).read_to_string(&mut text).await;
            }
            text
        });

        let stdout = child.stdout.take();
        let mut lines = match stdout {
            Some(out) => BufReader::new(out).lines(),
            None => {
                let _ = child.kill().await;
                yield json!({"error": "Claude Code produced no output stream."});
                yield json!({"done": true, "content": ""});
                return;
            }
        };

        let mut full = String::new();
        let mut session_saved = false;
        let mut result_error: Option<String> = None;

        loop {
            // A cancel may race a ready stdout line. Check the flag before
            // every read so losing the notify branch cannot stall for 10 min.
            if control.cancel.load(Ordering::SeqCst) {
                let _ = child.kill().await;
                result_error = Some("Turn stopped.".to_string());
                break;
            }
            let next = tokio::select! {
                line = lines.next_line() => NextLine::Line(line),
                _ = control.notify.notified() => NextLine::Cancelled,
                _ = tokio::time::sleep(TURN_IDLE_TIMEOUT) => NextLine::Idle,
            };
            let line = match next {
                NextLine::Line(Ok(Some(line))) => line,
                NextLine::Line(Ok(None)) => break,
                NextLine::Line(Err(e)) => {
                    result_error = Some(format!("Could not read Claude's output: {e}"));
                    let _ = child.kill().await;
                    break;
                }
                NextLine::Cancelled => {
                    let _ = child.kill().await;
                    result_error = Some("Turn stopped.".to_string());
                    break;
                }
                NextLine::Idle => {
                    result_error = Some("Claude stopped responding for 10 minutes.".to_string());
                    let _ = child.kill().await;
                    break;
                }
            };
            let Ok(event) = serde_json::from_str::<Value>(&line) else { continue };
            for parsed in parse_stream_event(&event) {
                match parsed {
                    ClaudeEvent::Session(id) => {
                        if !session_saved {
                            let _ = save_session(&pool, &task_id, &id).await;
                            session_saved = true;
                        }
                        yield json!({"session": id});
                    }
                    ClaudeEvent::Text(text) => {
                        if !full.is_empty() {
                            full.push_str("\n\n");
                        }
                        if full.len() < MAX_REPLY_CHARS {
                            full.push_str(&text);
                        }
                        yield json!({"text": text});
                    }
                    ClaudeEvent::Tool(name) => {
                        yield json!({"tool": name});
                    }
                    ClaudeEvent::Finished { text, is_error } => {
                        if is_error {
                            result_error = Some(if text.is_empty() {
                                "Claude could not finish this turn.".to_string()
                            } else {
                                text
                            });
                        } else if full.is_empty() && !text.is_empty() {
                            full.push_str(&text);
                            yield json!({"text": text});
                        }
                    }
                }
            }
        }

        // A wedged CLI must not hold the task's single turn forever.
        let wait = tokio::time::timeout(Duration::from_secs(8), child.wait()).await;
        let status_ok = match wait {
            Ok(Ok(status)) => status.success(),
            _ => {
                let _ = child.kill().await;
                false
            }
        };
        let stderr = tokio::time::timeout(Duration::from_secs(2), stderr_task)
            .await
            .ok()
            .and_then(|joined| joined.ok())
            .unwrap_or_default();

        if !session_saved {
            if status_ok && result_error.is_none() {
                let id = existing.as_deref().unwrap_or(&new_session);
                let _ = save_session(&pool, &task_id, id).await;
            }
        }

        if let Some(error) = result_error {
            yield json!({"error": error});
        } else if !status_ok && full.trim().is_empty() {
            yield json!({"error": friendly_error(
                &stderr,
                "Claude Code ended without a reply. Check that it is signed in."
            )});
        }

        if !full.trim().is_empty() {
            let stored: String = full.chars().take(MAX_REPLY_CHARS).collect();
            let _ = save_message(&pool, &task_id, "assistant", &stored).await;
        }

        yield json!({"done": true, "content": full});
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures::StreamExt;

    async fn pool_with_tasks() -> SqlitePool {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        crate::db::run_migrations(&pool).await.unwrap();
        for id in ["t1", "t2"] {
            sqlx::query(
                "INSERT INTO task_worktrees
                 (id, repo, name, slug, path, branch, base, created_at, shared_deps)
                 VALUES (?, 'D:/repo', ?, ?, ?, ?, 'abc', '2026-12-07', 0)",
            )
            .bind(id)
            .bind(id)
            .bind(id)
            .bind(std::env::temp_dir().display().to_string())
            .bind(format!("flow/task/{id}"))
            .execute(&pool)
            .await
            .unwrap();
        }
        pool
    }

    #[test]
    fn chat_args_are_read_only_and_resume_by_session() {
        let fresh = claude_args(None, "f783ca95-979c-4550-bd72-bfe728c271db");
        assert!(fresh.contains(&"plan".to_string()));
        assert!(fresh.contains(&"none".to_string()));
        assert!(fresh.contains(&"--setting-sources".to_string()));
        assert!(fresh.contains(&"--strict-mcp-config".to_string()));
        assert!(fresh.iter().any(|a| a.is_empty()), "empty settings source");
        assert!(fresh.contains(&"--session-id".to_string()));
        assert!(!fresh.contains(&"--resume".to_string()));

        let resumed = claude_args(Some("f783ca95-979c-4550-bd72-bfe728c271db"), "x");
        assert!(resumed.contains(&"--resume".to_string()));
        assert!(!resumed.contains(&"--session-id".to_string()));

        let bad = claude_args(Some("not-a-uuid"), "f783ca95-979c-4550-bd72-bfe728c271db");
        assert!(bad.contains(&"--session-id".to_string()));
        assert!(!valid_session_id("{f783ca95-979c-4550-bd72-bfe728c271db}"));
        assert!(valid_session_id("f783ca95-979c-4550-bd72-bfe728c271db"));
    }

    #[test]
    fn cmd_line_preserves_the_empty_settings_argument() {
        let line = cmd_line(
            Path::new("C:/Program Files/node/claude.cmd"),
            &[
                "--setting-sources".to_string(),
                String::new(),
                "--strict-mcp-config".to_string(),
            ],
        );
        assert_eq!(
            line,
            "call \"C:/Program Files/node/claude.cmd\" \"--setting-sources\" \"\" \"--strict-mcp-config\""
        );
    }

    #[test]
    fn stream_json_reduces_only_init_text_tools_and_result() {
        let sid = "f783ca95-979c-4550-bd72-bfe728c271db";
        assert_eq!(
            parse_stream_event(&json!({
                "type": "system", "subtype": "init", "session_id": sid
            })),
            vec![ClaudeEvent::Session(sid.to_string())]
        );
        assert!(parse_stream_event(&json!({
            "type": "system", "subtype": "hook_started", "session_id": sid
        }))
        .is_empty());
        assert_eq!(
            parse_stream_event(&json!({
                "type": "assistant",
                "message": {"content": [
                    {"type": "text", "text": "hello"},
                    {"type": "tool_use", "name": "Read"},
                    {"type": "thinking", "thinking": "..."}
                ]}
            })),
            vec![
                ClaudeEvent::Text("hello".to_string()),
                ClaudeEvent::Tool("Read".to_string())
            ]
        );
        assert_eq!(
            parse_stream_event(&json!({
                "type": "result", "is_error": true, "result": "not signed in"
            })),
            vec![ClaudeEvent::Finished {
                text: "not signed in".to_string(),
                is_error: true
            }]
        );
        assert!(parse_stream_event(&json!({
            "type": "assistant", "message": {"content": []}
        }))
        .is_empty());
        assert!(parse_stream_event(&json!({
            "type": "system", "subtype": "init", "session_id": "bad"
        }))
        .is_empty());
    }

    #[tokio::test]
    async fn messages_and_session_are_per_task_and_reset_together() {
        let pool = pool_with_tasks().await;
        save_message(&pool, "t1", "user", "hello").await.unwrap();
        save_message(&pool, "t1", "assistant", "hi").await.unwrap();
        save_message(&pool, "t2", "user", "other").await.unwrap();
        save_session(&pool, "t1", "f783ca95-979c-4550-bd72-bfe728c271db")
            .await
            .unwrap();

        let one = state(&pool, "t1").await.unwrap();
        let two = state(&pool, "t2").await.unwrap();
        assert_eq!(one.messages.len(), 2);
        assert_eq!(one.messages[0].role, "user");
        assert_eq!(
            one.session_id.as_deref(),
            Some("f783ca95-979c-4550-bd72-bfe728c271db")
        );
        assert_eq!(two.messages.len(), 1);
        assert!(two.session_id.is_none());

        reset(&pool, "t1").await.unwrap();
        let cleared = state(&pool, "t1").await.unwrap();
        assert!(cleared.messages.is_empty());
        assert!(cleared.session_id.is_none());
        assert_eq!(state(&pool, "t2").await.unwrap().messages.len(), 1);
    }

    #[test]
    fn only_one_turn_per_task_can_run() {
        let (first, _) = try_begin("busy-task").expect("first turn starts");
        assert!(is_busy("busy-task"));
        assert!(try_begin("busy-task").is_none());
        assert!(try_begin("other-task").is_some());
        drop(first);
        assert!(!is_busy("busy-task"));
    }

    #[tokio::test]
    async fn stopping_an_idle_task_is_already_done() {
        assert!(stop_task("idle-task").await);
        assert!(!is_busy("idle-task"));
    }

    #[tokio::test]
    async fn stopping_a_task_waits_for_the_turn_to_release_its_folder() {
        let (guard, control) = try_begin("stop-task").expect("turn starts");
        let stopper = tokio::spawn(async { stop_task("stop-task").await });
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(control.cancel.load(Ordering::SeqCst));
        assert!(is_busy("stop-task"));
        drop(guard);
        assert!(stopper.await.unwrap());
        assert!(!is_busy("stop-task"));
    }

    #[tokio::test]
    async fn state_refuses_unknown_tasks() {
        let pool = pool_with_tasks().await;
        assert!(state(&pool, "missing").await.is_err());
        assert!(reset(&pool, "missing").await.is_err());
    }

    /// Live evidence, not part of the normal suite: runs the installed Claude
    /// Code twice and proves the second turn resumes the same session. It uses
    /// the operator's Claude sign-in and a little of their plan.
    #[tokio::test]
    #[ignore = "calls the installed Claude Code (network/auth)"]
    async fn live_claude_turn_survives_resume() {
        let pool = pool_with_tasks().await;
        let dir = std::env::temp_dir().join(format!("flow-s3-live-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        sqlx::query("UPDATE task_worktrees SET path = ? WHERE id = 't1'")
            .bind(dir.display().to_string())
            .execute(&pool)
            .await
            .unwrap();

        let mut first = Box::pin(stream_turn(
            pool.clone(),
            "t1".to_string(),
            "Reply with exactly: flow-s3-live-ok".to_string(),
        ));
        let mut first_text = String::new();
        let mut first_session: Option<String> = None;
        while let Some(event) = first.next().await {
            if let Some(text) = event["text"].as_str() {
                first_text.push_str(text);
            }
            if let Some(id) = event["session"].as_str() {
                first_session = Some(id.to_string());
            }
            assert!(event.get("error").is_none(), "first turn error: {event}");
        }
        assert!(
            first_text.contains("flow-s3-live-ok"),
            "first reply: {first_text}"
        );
        let session = first_session.expect("session id emitted");

        let mut second = Box::pin(stream_turn(
            pool.clone(),
            "t1".to_string(),
            "What exact phrase did I ask you to reply with? Answer briefly.".to_string(),
        ));
        let mut second_text = String::new();
        while let Some(event) = second.next().await {
            if let Some(text) = event["text"].as_str() {
                second_text.push_str(text);
            }
            assert!(event.get("error").is_none(), "second turn error: {event}");
        }
        assert!(
            second_text.to_lowercase().contains("flow-s3-live-ok"),
            "resume lost context: {second_text}"
        );
        assert!(
            !dir.join(".remember").exists(),
            "task settings/hooks leaked into the chat turn"
        );
        let after = state(&pool, "t1").await.unwrap();
        assert_eq!(after.session_id.as_deref(), Some(session.as_str()));
        assert!(
            after.messages.len() >= 4,
            "transcript: {}",
            after.messages.len()
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
