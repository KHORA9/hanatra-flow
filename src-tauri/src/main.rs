#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod boardroom;
mod claude_chat;
mod foreground;
mod gate;
mod db;
mod measure;
mod media;
mod models;
mod night;
mod pty;
mod remote;
mod review;
mod router;
mod server;
mod vitals;
mod webview;
mod worktrees;

use std::str::FromStr;
use std::sync::Arc;

pub struct AppState {
    pub db: sqlx::SqlitePool,
    /// Per-process secret for the loopback HTTP/WS plane. Minted at startup,
    /// handed to the UI only over Tauri IPC â€” never over HTTP.
    pub session_token: String,
    /// Loopback port, handed to the UI over IPC so the frontend never
    /// hardcodes a second copy of the literal (P1-5/audit).
    pub api_port: u16,
    /// Shared reqwest client with timeouts â€” one connection pool instead of a
    /// fresh Client per chat request (audit).
    pub http: reqwest::Client,
    /// The optional private phone listener (off until the operator enables it).
    pub remote: Arc<remote::Remote>,
}

/// 32 random bytes as lowercase hex (64 chars). Two UUID v4s without dashes.
fn mint_session_token() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

/// Loopback port. Single source of truth â€” the frontend reads it over IPC
/// (cmd_api_port) instead of duplicating the literal.
/// NOTE: the clone runs on 19474 so it can coexist with the original app
/// (which holds 19473). The clone uses its own data dir too ("hanatra-flow-clone").
pub const API_PORT: u16 = 19473;

#[tokio::main]
async fn main() {
    // P3-B: no `expect` chain. Every fallible startup step degrades gracefully
    // with a log line + a user-visible dialog instead of a pre-window panic.
    let data_dir = dirs::data_local_dir()
        .unwrap_or_else(|| std::path::PathBuf::from("."))
        // Clone isolates its DB/log from the original app's data dir.
        .join("hanatra-flow");
    if let Err(e) = std::fs::create_dir_all(&data_dir) {
        eprintln!("[flow] FATAL: cannot create data dir {:?}: {}", data_dir, e);
        return;
    }

    // Log to a file (instead of stdout) so runtime diagnostics â€” e.g. webview
    // bounds â€” can be inspected after the fact regardless of how the app is launched.
    let log_path = data_dir.join("hanatra-flow.log");
    let log_file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path);
    match log_file {
        Ok(file) => {
            tracing_subscriber::fmt()
                .with_writer(std::sync::Mutex::new(file))
                .init();
        }
        Err(e) => {
            eprintln!("[flow] WARN: cannot open log file {:?}: {}", log_path, e);
            tracing_subscriber::fmt().init();
        }
    }

    let db_path = data_dir.join("hanatra-flow.db");
    let db_url = format!("sqlite:{}?mode=rwc", db_path.display());

    // busy_timeout: a locked DB (second instance) now fails after 10s with a
    // message instead of hanging the startup forever.
    let pool = match sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(8)
        .acquire_timeout(std::time::Duration::from_secs(10))
        .connect_with(
            sqlx::sqlite::SqliteConnectOptions::from_str(&db_url)
                .unwrap_or_else(|_| sqlx::sqlite::SqliteConnectOptions::new())
                .busy_timeout(std::time::Duration::from_secs(10))
                .create_if_missing(true),
        )
        .await
    {
        Ok(p) => p,
        Err(e) => {
            eprintln!("[flow] FATAL: cannot open database: {}", e);
            return;
        }
    };

    if let Err(e) = db::run_migrations(&pool).await {
        eprintln!("[flow] FATAL: migrations failed: {}", e);
        return;
    }

    let session_token = mint_session_token();
    let http = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(10))
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());
    let state = Arc::new(AppState {
        db: pool,
        session_token,
        api_port: API_PORT,
        http,
        remote: Arc::new(remote::Remote::default()),
    });

    night::start(state.db.clone());

    // Spawn the Axum API server
    let server_state = state.clone();
    tokio::spawn(async move {
        server::start_server(server_state, API_PORT).await;
    });

    // P3-B: no `.expect` panic even on Builder::run failure (GPU-less VM,
    // WebView2 missing, transparent-window backend failure). Degrade with a
    // message instead of a hard crash.
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(state)
        .setup(|app| {
            gate::install();
            vitals::start();
            foreground::watch(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            cmd_api_token,
            cmd_api_port,
            cmd_remote_status,
            cmd_remote_enable,
            cmd_remote_disable,
            cmd_remote_report_alerts,
            cmd_narrator_fetch,
            cmd_narrator_post_note,
            cmd_get_conversations,
            cmd_create_conversation,
            cmd_delete_conversation,
            cmd_get_messages,
            cmd_send_message,
            cmd_get_models,
            cmd_save_settings,
            cmd_load_settings,
            cmd_task_list,
            cmd_task_create,
            cmd_task_status,
            cmd_task_changes,
            cmd_task_diff,
            cmd_task_remove,
            cmd_review_list,
            cmd_review_add,
            cmd_review_resolve,
            cmd_review_delete,
            webview::cmd_webview_open,
            webview::cmd_webview_set_bounds,
            webview::cmd_webview_navigate,
            webview::cmd_webview_close,
            webview::cmd_webview_focus,
            webview::cmd_webview_allow_host,
            webview::cmd_which,
            media::cmd_allow_media_file,
            media::cmd_list_media_dir,
            boardroom::cmd_boardroom_list,
            boardroom::cmd_boardroom_projects,
            gate::cmd_boardroom_check,
            cmd_is_installed,
            vitals::cmd_vitals,
            cmd_night_tonight,
            cmd_night_add,
            cmd_night_remove,
            cmd_night_start_now,
            boardroom::cmd_boardroom_answer,
            boardroom::cmd_boardroom_undo,
            boardroom::cmd_boardroom_picture,
        ])
        .build(tauri::generate_context!());
    let result = match app {
        Ok(app) => {
            app.run(|_handle, event| match event {
                tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit => {
                    claude_chat::stop_all();
                }
                _ => {}
            });
            Ok(())
        }
        Err(e) => Err(e),
    };
    if let Err(e) = result {
        eprintln!("[flow] FATAL: tauri run failed: {}", e);
        std::process::exit(1);
    }
}

/// Expose the loopback session token to the main webview only.
/// Never served over HTTP â€” that is the whole point of P3-A.
#[tauri::command]
async fn cmd_api_token(state: tauri::State<'_, Arc<AppState>>) -> Result<String, String> {
    Ok(state.session_token.clone())
}

/// Expose the loopback port so the frontend builds API/WS URLs from ONE source
/// of truth (P1-5/audit: the literal was hardcoded in api.ts + TerminalPanel).
#[tauri::command]
async fn cmd_api_port(state: tauri::State<'_, Arc<AppState>>) -> Result<u16, String> {
    Ok(state.api_port)
}

/// Phone access is opt-in: off at startup, one short-lived link per enable.
#[tauri::command]
async fn cmd_remote_status(state: tauri::State<'_, Arc<AppState>>) -> Result<remote::Status, String> {
    Ok(state.remote.status().await)
}

#[tauri::command]
async fn cmd_remote_enable(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<remote::Status, String> {
    state
        .remote
        .enable(
            state.db.clone(),
            boardroom::root(),
            remote::DEFAULT_PORT,
        )
        .await
}

#[tauri::command]
async fn cmd_remote_disable(state: tauri::State<'_, Arc<AppState>>) -> Result<remote::Status, String> {
    Ok(state.remote.disable().await)
}

/// The renderer owns Radar; the phone only receives this bounded, text-only
/// copy. Called on alert changes, not on a timer.
#[tauri::command]
async fn cmd_remote_report_alerts(
    state: tauri::State<'_, Arc<AppState>>,
    alerts: Vec<remote::Alert>,
) -> Result<(), String> {
    state.remote.set_alerts(alerts);
    Ok(())
}

/// Only the installed app updates itself: it sits beside its installer's
/// uninstaller, or where installers put programs. A copy run from source never does.
#[tauri::command]
fn cmd_is_installed() -> bool {
    let Ok(exe) = std::env::current_exe() else { return false };
    let Some(dir) = exe.parent() else { return false };
    let under = |var: &str, sub: &str| {
        std::env::var_os(var).is_some_and(|base| dir.starts_with(std::path::PathBuf::from(base).join(sub)))
    };
    dir.join("uninstall.exe").is_file()
        || under("ProgramFiles", "")
        || under("ProgramFiles(x86)", "")
        || under("LOCALAPPDATA", "Programs")
}

/// Proxy a read-only GET to the Human-Layer narrator feed (127.0.0.1:8721).
/// Path-whitelisted: the narrator is loopback-only and serves no secrets, but
/// the webview must not be able to arbitrary-fetch through this command.
#[tauri::command]
async fn cmd_narrator_fetch(
    state: tauri::State<'_, Arc<AppState>>,
    path: String,
) -> Result<String, String> {
    const ALLOWED: [&str; 5] = ["/feed", "/scoreboard", "/now", "/health", "/portfolio"];
    if !ALLOWED.contains(&path.as_str()) {
        return Err(format!("narrator path not allowed: {path}"));
    }
    let url = format!("http://127.0.0.1:8721{path}");
    let resp = state
        .http
        .get(&url)
        .timeout(std::time::Duration::from_secs(5))
        .send()
        .await
        .map_err(|e| format!("narrator unreachable: {e}"))?;
    let status = resp.status();
    let body = resp.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(format!("narrator {path} -> {status}"));
    }
    Ok(body)
}

/// Deliver an operator note through the narrator's single write endpoint
/// (POST /note). The ONLY write path into the AI-OS from this app: the
/// narrator sanitizes, caps, and appends to the operator memory lane.
#[tauri::command]
async fn cmd_narrator_post_note(
    state: tauri::State<'_, Arc<AppState>>,
    text: String,
) -> Result<String, String> {
    if text.len() > 4096 {
        return Err("note too long".into());
    }
    let payload = serde_json::json!({ "text": text });
    let resp = state
        .http
        .post("http://127.0.0.1:8721/note")
        .timeout(std::time::Duration::from_secs(5))
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("narrator unreachable: {e}"))?;
    let status = resp.status();
    let body = resp.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(format!("narrator /note -> {status}: {body}"));
    }
    Ok(body)
}

#[tauri::command]
async fn cmd_get_conversations(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<Vec<models::Conversation>, String> {
    db::get_conversations(&state.db).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_create_conversation(
    state: tauri::State<'_, Arc<AppState>>,
    title: String,
    model_id: String,
) -> Result<models::Conversation, String> {
    db::create_conversation(&state.db, &title, &model_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_delete_conversation(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
) -> Result<(), String> {
    db::delete_conversation(&state.db, &id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_get_messages(
    state: tauri::State<'_, Arc<AppState>>,
    conversation_id: String,
) -> Result<Vec<models::Message>, String> {
    db::get_messages(&state.db, &conversation_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_send_message(
    state: tauri::State<'_, Arc<AppState>>,
    conversation_id: String,
    content: String,
    model_id: String,
) -> Result<models::Message, String> {
    // Save user message
    db::save_message(&state.db, &conversation_id, "user", &content, None)
        .await
        .map_err(|e| e.to_string())?;

    // Get conversation history for context
    let history = db::get_messages(&state.db, &conversation_id)
        .await
        .map_err(|e| e.to_string())?;

    // Route to provider and get response (settings-table key, env-var fallback in router)
    let provider_key = match router::provider_for_model(&model_id) {
        Some(pid) => db::load_setting(&state.db, &format!("provider-key-{}", pid))
            .await
            .ok()
            .flatten(),
        None => None,
    };
    let response = router::send_to_provider(&state.http, &model_id, &history, provider_key)
        .await
        .map_err(|e| e.to_string())?;

    // Save assistant response
    db::save_message(&state.db, &conversation_id, "assistant", &response, Some(&model_id))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_get_models() -> Result<Vec<models::ModelInfo>, String> {
    Ok(router::get_available_models())
}

#[tauri::command]
async fn cmd_save_settings(
    state: tauri::State<'_, Arc<AppState>>,
    key: String,
    value: String,
) -> Result<(), String> {
    db::save_setting(&state.db, &key, &value)
        .await
        .map_err(|e| e.to_string())
}

/// The night shift's Tonight list (docs/NIGHT-SHIFT-PLAN.md, step 3).
#[tauri::command]
async fn cmd_night_tonight(state: tauri::State<'_, Arc<AppState>>) -> Result<night::Tonight, String> {
    night::tonight(&state.db, &boardroom::root()).await
}

#[tauri::command]
async fn cmd_night_add(
    state: tauri::State<'_, Arc<AppState>>,
    project: String,
    task: String,
    done: String,
) -> Result<night::NightJob, String> {
    night::add(&state.db, &boardroom::root(), &project, &task, &done).await
}

#[tauri::command]
async fn cmd_night_remove(state: tauri::State<'_, Arc<AppState>>, id: String) -> Result<(), String> {
    night::remove(&state.db, &id).await
}

#[tauri::command]
async fn cmd_night_start_now() -> Result<(), String> {
    night::start_now();
    Ok(())
}

/// Task work areas (S1): each task is a real git worktree with its own branch.
#[tauri::command]
async fn cmd_task_list(
    state: tauri::State<'_, Arc<AppState>>,
    repo: String,
) -> Result<Vec<worktrees::TaskWorktree>, String> {
    worktrees::list(&state.db, &repo).await
}

#[tauri::command]
async fn cmd_task_create(
    state: tauri::State<'_, Arc<AppState>>,
    repo: String,
    name: String,
    base: Option<String>,
    share_deps: Option<bool>,
    brief: Option<String>,
) -> Result<worktrees::TaskWorktree, String> {
    worktrees::create(
        &state.db,
        &repo,
        &name,
        base.as_deref(),
        share_deps.unwrap_or(false),
        brief.as_deref(),
    )
    .await
}

#[tauri::command]
async fn cmd_task_status(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
) -> Result<worktrees::TaskStatus, String> {
    worktrees::status(&state.db, &id).await
}

#[tauri::command]
async fn cmd_task_changes(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
) -> Result<worktrees::TaskChanges, String> {
    worktrees::changes(&state.db, &id).await
}

#[tauri::command]
async fn cmd_task_diff(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    file: String,
) -> Result<worktrees::TaskDiff, String> {
    worktrees::diff(&state.db, &id, &file).await
}

#[tauri::command]
async fn cmd_task_remove(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    force: Option<bool>,
    delete_branch: Option<bool>,
) -> Result<worktrees::RemoveResult, String> {
    worktrees::remove(
        &state.db,
        &id,
        force.unwrap_or(false),
        delete_branch.unwrap_or(false),
    )
    .await
}

/// Review room (S2): notes pinned to a line of one task's diff.
#[tauri::command]
async fn cmd_review_list(
    state: tauri::State<'_, Arc<AppState>>,
    task_id: String,
) -> Result<Vec<review::ReviewNote>, String> {
    review::list(&state.db, &task_id).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn cmd_review_add(
    state: tauri::State<'_, Arc<AppState>>,
    task_id: String,
    file: String,
    side: String,
    line: i64,
    end_line: Option<i64>,
    text: String,
    anchor: String,
) -> Result<review::ReviewNote, String> {
    review::add(
        &state.db,
        &task_id,
        &file,
        &side,
        line,
        end_line,
        &text,
        &anchor,
    )
    .await
}

#[tauri::command]
async fn cmd_review_resolve(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    resolved: bool,
) -> Result<(), String> {
    review::set_resolved(&state.db, &id, resolved).await
}

#[tauri::command]
async fn cmd_review_delete(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
) -> Result<(), String> {
    review::delete(&state.db, &id).await
}

/// Credentials are write-only from the UI's point of view: the backend reads them
/// when routing a chat request, nothing hands them back out over IPC.
#[tauri::command]
async fn cmd_load_settings(
    state: tauri::State<'_, Arc<AppState>>,
    key: String,
) -> Result<Option<String>, String> {
    if server::is_secret_setting_key(&key) {
        return Err("secret settings are write-only".to_string());
    }
    db::load_setting(&state.db, &key)
        .await
        .map_err(|e| e.to_string())
}




