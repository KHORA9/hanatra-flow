#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod db;
mod media;
mod models;
mod pty;
mod router;
mod server;
mod webview;

use std::sync::Arc;
use tokio::sync::Mutex;
use tracing_subscriber;

pub struct AppState {
    pub db: sqlx::SqlitePool,
    /// Per-process secret for the loopback HTTP/WS plane. Minted at startup,
    /// handed to the UI only over Tauri IPC — never over HTTP.
    pub session_token: String,
}

/// 32 random bytes as lowercase hex (64 chars). Two UUID v4s without dashes.
fn mint_session_token() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

#[tokio::main]
async fn main() {
    let data_dir = dirs::data_local_dir()
        .unwrap_or_else(|| std::path::PathBuf::from("."))
        .join("hanatra-flow");
    std::fs::create_dir_all(&data_dir).expect("Failed to create data directory");

    // Log to a file (instead of stdout) so runtime diagnostics — e.g. webview
    // bounds — can be inspected after the fact regardless of how the app is launched.
    let log_path = data_dir.join("hanatra-flow.log");
    let log_file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .expect("Failed to open log file");
    tracing_subscriber::fmt()
        .with_writer(std::sync::Mutex::new(log_file))
        .init();

    let db_path = data_dir.join("hanatra-flow.db");
    let db_url = format!("sqlite:{}?mode=rwc", db_path.display());

    let pool = sqlx::SqlitePool::connect(&db_url)
        .await
        .expect("Failed to connect to database");

    db::run_migrations(&pool)
        .await
        .expect("Failed to run migrations");

    let session_token = mint_session_token();
    let state = Arc::new(Mutex::new(AppState {
        db: pool,
        session_token,
    }));

    // Spawn the Axum API server
    let server_state = state.clone();
    tokio::spawn(async move {
        server::start_server(server_state, 19473).await;
    });

    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            cmd_api_token,
            cmd_get_conversations,
            cmd_create_conversation,
            cmd_delete_conversation,
            cmd_get_messages,
            cmd_send_message,
            cmd_get_models,
            cmd_save_settings,
            cmd_load_settings,
            webview::cmd_webview_open,
            webview::cmd_webview_set_bounds,
            webview::cmd_webview_navigate,
            webview::cmd_webview_close,
            webview::cmd_webview_focus,
            webview::cmd_which,
            media::cmd_allow_media_file,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// Expose the loopback session token to the main webview only.
/// Never served over HTTP — that is the whole point of P3-A.
#[tauri::command]
async fn cmd_api_token(
    state: tauri::State<'_, Arc<Mutex<AppState>>>,
) -> Result<String, String> {
    let state = state.lock().await;
    Ok(state.session_token.clone())
}

#[tauri::command]
async fn cmd_get_conversations(
    state: tauri::State<'_, Arc<Mutex<AppState>>>,
) -> Result<Vec<models::Conversation>, String> {
    let state = state.lock().await;
    db::get_conversations(&state.db).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_create_conversation(
    state: tauri::State<'_, Arc<Mutex<AppState>>>,
    title: String,
    model_id: String,
) -> Result<models::Conversation, String> {
    let state = state.lock().await;
    db::create_conversation(&state.db, &title, &model_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_delete_conversation(
    state: tauri::State<'_, Arc<Mutex<AppState>>>,
    id: String,
) -> Result<(), String> {
    let state = state.lock().await;
    db::delete_conversation(&state.db, &id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_get_messages(
    state: tauri::State<'_, Arc<Mutex<AppState>>>,
    conversation_id: String,
) -> Result<Vec<models::Message>, String> {
    let state = state.lock().await;
    db::get_messages(&state.db, &conversation_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_send_message(
    state: tauri::State<'_, Arc<Mutex<AppState>>>,
    conversation_id: String,
    content: String,
    model_id: String,
) -> Result<models::Message, String> {
    let state = state.lock().await;

    // Save user message
    let user_msg = db::save_message(&state.db, &conversation_id, "user", &content, None)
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
    let response = router::send_to_provider(&model_id, &history, provider_key)
        .await
        .map_err(|e| e.to_string())?;

    // Save assistant response
    let assistant_msg =
        db::save_message(&state.db, &conversation_id, "assistant", &response, Some(&model_id))
            .await
            .map_err(|e| e.to_string())?;

    let _ = user_msg;
    Ok(assistant_msg)
}

#[tauri::command]
async fn cmd_get_models() -> Result<Vec<models::ModelInfo>, String> {
    Ok(router::get_available_models())
}

#[tauri::command]
async fn cmd_save_settings(
    state: tauri::State<'_, Arc<Mutex<AppState>>>,
    key: String,
    value: String,
) -> Result<(), String> {
    let state = state.lock().await;
    db::save_setting(&state.db, &key, &value)
        .await
        .map_err(|e| e.to_string())
}

/// Credentials are write-only from the UI's point of view: the backend reads them
/// when routing a chat request, nothing hands them back out over IPC.
#[tauri::command]
async fn cmd_load_settings(
    state: tauri::State<'_, Arc<Mutex<AppState>>>,
    key: String,
) -> Result<Option<String>, String> {
    if server::is_secret_setting_key(&key) {
        return Err("secret settings are write-only".to_string());
    }
    let state = state.lock().await;
    db::load_setting(&state.db, &key)
        .await
        .map_err(|e| e.to_string())
}
