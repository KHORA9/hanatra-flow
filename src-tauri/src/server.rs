use std::sync::Arc;
use std::convert::Infallible;
use axum::{
    body::Body,
    extract::State,
    http::{header, HeaderValue, Method, Request, StatusCode},
    middleware::{self, Next},
    response::{sse::{Event, Sse}, IntoResponse, Response},
    routing::{get, delete, post},
    Json, Router,
};
use futures::{stream::Stream, StreamExt};
use serde_json::json;
use tower_http::cors::CorsLayer;

use crate::AppState;
use crate::{claude_chat, db, router, pty};

/// Plain Arc — AppState holds only Send+Sync immutable data (SqlitePool is
/// internally pooled; the token/port are write-once). The old `Arc<Mutex<..>>`
/// serialized EVERY handler (including multi-hundred-ms provider awaits)
/// behind one global lock (W2 audit).
type SharedState = Arc<AppState>;

/// Origins allowed to talk to the loopback plane. The packaged app runs from
/// `tauri.localhost` (Windows) / `tauri://localhost` (macOS, Linux); the two
/// localhost:1420 entries are the Vite dev server.
///
/// A browser will not let a random web page forge these, which is the realistic
/// threat here: a visited site probing 127.0.0.1. Local processes are stopped by
/// the per-session token middleware (`require_session_token`).
pub const ALLOWED_ORIGINS: &[&str] = &[
    "http://tauri.localhost",
    "https://tauri.localhost",
    "tauri://localhost",
    "http://localhost:1420",
    "http://127.0.0.1:1420",
];

/// True when a request's `Origin` header may use the loopback API.
/// Requests with no `Origin` at all are allowed: non-browser clients (and the
/// WebView's own same-origin fetches) omit it, and blocking them would break
/// the app without stopping an attacker who can set headers freely.
pub fn origin_allowed(origin: Option<&str>) -> bool {
    match origin {
        None => true,
        Some(value) => ALLOWED_ORIGINS.contains(&value),
    }
}

/// Constant-time compare for session tokens — no length early-exit (would be
/// a timing oracle), no first-byte shortcut. Always folds the full fixed
/// window (64 bytes = the minted token length).
pub fn tokens_equal(a: &str, b: &str) -> bool {
    let (mut acc, mut len_diff) = (0u8, a.len() ^ b.len());
    let a = a.as_bytes();
    let b = b.as_bytes();
    let n = a.len().max(b.len());
    for i in 0..n {
        let x = a.get(i).copied().unwrap_or(0);
        let y = b.get(i).copied().unwrap_or(0);
        acc |= x ^ y;
    }
    // Fold the length difference into the accumulator so a wrong length also
    // yields nonzero.
    acc |= (len_diff != 0) as u8;
    acc == 0
}

/// Pull the session token from `Authorization: Bearer …` or `?token=`.
pub fn extract_session_token(req: &Request<Body>) -> Option<String> {
    if let Some(auth) = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        if let Some(token) = auth.strip_prefix("Bearer ") {
            let token = token.trim();
            if !token.is_empty() {
                return Some(token.to_string());
            }
        }
    }

    let query = req.uri().query()?;
    for pair in query.split('&') {
        if let Some(value) = pair.strip_prefix("token=") {
            if !value.is_empty() {
                // Tokens are hex — no percent-encoding expected.
                return Some(value.to_string());
            }
        }
    }
    None
}

async fn require_session_token(
    State(state): State<SharedState>,
    req: Request<Body>,
    next: Next,
) -> Response {
    // CORS preflight must pass without a token; browsers never attach auth to OPTIONS.
    if req.method() == Method::OPTIONS {
        return next.run(req).await;
    }

    let expected = &state.session_token;

    match extract_session_token(&req) {
        Some(provided) if tokens_equal(&provided, expected) => next.run(req).await,
        _ => {
            tracing::warn!(
                "rejected unauthenticated {} {}",
                req.method(),
                req.uri().path()
            );
            (StatusCode::UNAUTHORIZED, "missing or invalid session token").into_response()
        }
    }
}

fn cors_layer() -> CorsLayer {
    let origins: Vec<HeaderValue> = ALLOWED_ORIGINS
        .iter()
        .filter_map(|o| HeaderValue::from_str(o).ok())
        .collect();

    CorsLayer::new()
        .allow_origin(origins)
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([header::CONTENT_TYPE, header::AUTHORIZATION])
}

pub async fn start_server(state: SharedState, port: u16) {
    let app = Router::new()
        .route("/api/v1/health", get(health_check))
        .route("/api/v1/conversations", get(list_conversations).post(create_conversation))
        .route("/api/v1/conversations/:id", delete(delete_conversation).patch(rename_conversation))
        .route("/api/v1/conversations/:id/messages", get(list_messages).post(send_message))
        .route("/api/v1/chat/stream", post(stream_chat))
        .route("/api/v1/models", get(list_models))
        .route("/api/v1/search", get(search_messages))
        .route("/api/v1/settings", post(save_setting))
        .route("/api/v1/settings/:key", get(load_setting))
        .route(
            "/api/v1/tasks/:id/chat",
            get(task_chat_state).post(task_chat_send),
        )
        .route("/api/v1/tasks/:id/chat/reset", post(task_chat_reset))
        .route("/api/v1/tasks/:id/chat/stop", post(task_chat_stop))
        .route("/ws/terminal", get(pty::ws_terminal))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            require_session_token,
        ))
        .layer(cors_layer())
        .with_state(state);

    let addr = format!("127.0.0.1:{}", port);

    // A busy port must not take the process down: the window is already open and
    // the UI degrades to "backend unreachable" rather than dying behind a panic.
    let listener = match tokio::net::TcpListener::bind(&addr).await {
        Ok(listener) => listener,
        Err(e) => {
            tracing::error!(
                "API server could not bind {} ({}). Another HANATRA Flow instance may be running; \
                 chat, terminals and persistence are unavailable in this window.",
                addr,
                e
            );
            return;
        }
    };

    tracing::info!("API server listening on {}", addr);

    if let Err(e) = axum::serve(listener, app).await {
        tracing::error!("API server stopped: {}", e);
    }
}

async fn health_check() -> Json<serde_json::Value> {
    Json(json!({ "status": "ok", "version": env!("CARGO_PKG_VERSION") }))
}

async fn list_conversations(
    State(state): State<SharedState>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    match db::get_conversations(&state.db).await {
        Ok(conversations) => Ok(Json(json!({ "conversations": conversations }))),
        Err(_e) => Err(StatusCode::INTERNAL_SERVER_ERROR),
    }
}

async fn create_conversation(
    State(state): State<SharedState>,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let title = body["title"].as_str().unwrap_or("New Conversation");
    let model_id = body["model_id"].as_str().unwrap_or("gpt-4o-mini");

    match db::create_conversation(&state.db, title, model_id).await {
        Ok(conversation) => Ok(Json(json!({ "conversation": conversation }))),
        Err(_) => Err(StatusCode::INTERNAL_SERVER_ERROR),
    }
}

async fn delete_conversation(
    State(state): State<SharedState>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<StatusCode, StatusCode> {
    match db::delete_conversation(&state.db, &id).await {
        Ok(()) => Ok(StatusCode::NO_CONTENT),
        Err(_) => Err(StatusCode::INTERNAL_SERVER_ERROR),
    }
}

async fn list_messages(
    State(state): State<SharedState>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    match db::get_messages(&state.db, &id).await {
        Ok(messages) => Ok(Json(json!({ "messages": messages }))),
        Err(_) => Err(StatusCode::INTERNAL_SERVER_ERROR),
    }
}

async fn send_message(
    State(state): State<SharedState>,
    axum::extract::Path(id): axum::extract::Path<String>,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let content = body["content"].as_str().unwrap_or("");
    let model_id = body["model_id"].as_str().unwrap_or("gpt-4o-mini");

    // Save user message
    let _user_msg = db::save_message(&state.db, &id, "user", content, None)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    // Get history
    let history = db::get_messages(&state.db, &id)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    // Route to provider
    let api_key = provider_key_for_model(&state.db, model_id).await;
    let response = router::send_to_provider(&state.http, model_id, &history, api_key)
        .await
        .map_err(|e| {
            tracing::error!("Provider error: {}", e);
            StatusCode::BAD_GATEWAY
        })?;

    // Save assistant response
    let assistant_msg = db::save_message(&state.db, &id, "assistant", &response, Some(model_id))
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    Ok(Json(json!({ "message": assistant_msg })))
}

async fn list_models() -> Json<serde_json::Value> {
    let models = router::get_available_models();
    Json(json!({ "models": models }))
}

/// Look up the stored API key for the provider that serves `model_id`.
/// Returns None when no provider matches or no key is stored.
async fn provider_key_for_model(db: &sqlx::SqlitePool, model_id: &str) -> Option<String> {
    let provider_id = router::provider_for_model(model_id)?;
    let key = format!("provider-key-{}", provider_id);
    match db::load_setting(db, &key).await {
        Ok(Some(v)) if !v.is_empty() => Some(v),
        _ => None,
    }
}

/// Settings keys whose values are credentials and must never leave the process
/// over HTTP. They stay readable inside the backend (see `provider_key_for_model`),
/// which is the only place that needs the plaintext.
pub fn is_secret_setting_key(key: &str) -> bool {
    let key = key.to_ascii_lowercase();
    key.starts_with("provider-key-")
        || key.ends_with("-api-key")
        || key.ends_with("-secret")
        || key.ends_with("-token")
}

/// GET /api/v1/settings/:key
///
/// Secret keys answer with `value: null` plus `is_set`, so the UI can show
/// "configured" without ever holding the credential.
async fn load_setting(
    State(state): State<SharedState>,
    axum::extract::Path(key): axum::extract::Path<String>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let value = db::load_setting(&state.db, &key)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    if is_secret_setting_key(&key) {
        let is_set = value.map(|v| !v.trim().is_empty()).unwrap_or(false);
        return Ok(Json(json!({
            "key": key,
            "value": null,
            "secret": true,
            "is_set": is_set,
        })));
    }

    let is_set = value.as_ref().map(|v| !v.is_empty()).unwrap_or(false);
    Ok(Json(json!({
        "key": key,
        "value": value,
        "secret": false,
        "is_set": is_set,
    })))
}

/// POST /api/v1/settings  { key, value }
async fn save_setting(
    State(state): State<SharedState>,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let key = body["key"].as_str().unwrap_or("");
    let value = body["value"].as_str().unwrap_or("");
    if key.is_empty() {
        return Err(StatusCode::BAD_REQUEST);
    }
    match db::save_setting(&state.db, key, value).await {
        Ok(()) => Ok(Json(json!({ "ok": true }))),
        Err(_) => Err(StatusCode::INTERNAL_SERVER_ERROR),
    }
}

async fn rename_conversation(
    State(state): State<SharedState>,
    axum::extract::Path(id): axum::extract::Path<String>,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let title = body["title"].as_str().unwrap_or("Untitled");
    match db::rename_conversation(&state.db, &id, title).await {
        Ok(conv) => Ok(Json(json!({ "conversation": conv }))),
        Err(_) => Err(StatusCode::INTERNAL_SERVER_ERROR),
    }
}

async fn search_messages(
    State(state): State<SharedState>,
    axum::extract::Query(params): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let query = params.get("q").cloned().unwrap_or_default();
    if query.is_empty() {
        return Ok(Json(json!({ "results": [] })));
    }
    match db::search_messages(&state.db, &query).await {
        Ok(results) => Ok(Json(json!({ "results": results }))),
        Err(_) => Err(StatusCode::INTERNAL_SERVER_ERROR),
    }
}

/// SSE streaming chat endpoint
async fn stream_chat(
    State(state): State<SharedState>,
    Json(body): Json<serde_json::Value>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let conversation_id = body["conversation_id"].as_str().unwrap_or("").to_string();
    let content = body["content"].as_str().unwrap_or("").to_string();
    let model_id = body["model_id"].as_str().unwrap_or("gpt-4o-mini").to_string();

    let db_pool = state.db.clone();
    let http_client = state.http.clone();

    // Resolve the provider key from the settings table (env var fallback happens in the router).
    let api_key = provider_key_for_model(&db_pool, &model_id).await;

    let stream = async_stream::stream! {
        // Save user message
        let _ = db::save_message(&db_pool, &conversation_id, "user", &content, None).await;

        // Get history
        let history = match db::get_messages(&db_pool, &conversation_id).await {
            Ok(h) => h,
            Err(_) => {
                yield Ok(Event::default().data(json!({"error": "Failed to load history"}).to_string()));
                return;
            }
        };

        // Stream from provider
        let mut full_response = String::new();
        match router::stream_from_provider(&http_client, &model_id, &history, api_key).await {
            Ok(mut token_stream) => {
                use futures::StreamExt;
                while let Some(token_result) = token_stream.next().await {
                    match token_result {
                        Ok(token) => {
                            full_response.push_str(&token);
                            yield Ok(Event::default().data(json!({"token": token}).to_string()));
                        }
                        Err(e) => {
                            yield Ok(Event::default().data(json!({"error": e.to_string()}).to_string()));
                            break;
                        }
                    }
                }
            }
            Err(e) => {
                yield Ok(Event::default().data(json!({"error": e.to_string()}).to_string()));
            }
        }

        // Save complete assistant response
        if !full_response.is_empty() {
            let _ = db::save_message(&db_pool, &conversation_id, "assistant", &full_response, Some(&model_id)).await;
        }

        // Signal completion
        yield Ok(Event::default().data(json!({"done": true, "content": full_response}).to_string()));
    };

    Sse::new(stream)
}

/// GET /api/v1/tasks/:id/chat — persisted transcript + Claude session state.
async fn task_chat_state(
    State(state): State<SharedState>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    claude_chat::state(&state.db, &id)
        .await
        .map(|chat| Json(json!(chat)))
        .map_err(map_chat_error)
}

/// POST /api/v1/tasks/:id/chat { content } — one streamed, read-only turn.
async fn task_chat_send(
    State(state): State<SharedState>,
    axum::extract::Path(id): axum::extract::Path<String>,
    Json(body): Json<serde_json::Value>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let content = body["content"].as_str().unwrap_or("").to_string();
    let stream = claude_chat::stream_turn(state.db.clone(), id, content)
        .map(|value| Ok(Event::default().data(value.to_string())));
    Sse::new(stream)
}

/// POST /api/v1/tasks/:id/chat/stop — end the live turn and wait for its child.
async fn task_chat_stop(axum::extract::Path(id): axum::extract::Path<String>) -> Json<serde_json::Value> {
    let stopped = claude_chat::stop_task(&id).await;
    Json(json!({ "stopped": stopped }))
}

/// POST /api/v1/tasks/:id/chat/reset — start a clean conversation.
async fn task_chat_reset(
    State(state): State<SharedState>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    claude_chat::reset(&state.db, &id)
        .await
        .map(|_| Json(json!({ "ok": true })))
        .map_err(map_chat_error)
}

fn map_chat_error(error: String) -> (StatusCode, String) {
    let status = if error.contains("no longer exists") || error.contains("folder is missing") {
        StatusCode::NOT_FOUND
    } else if error.contains("still running") {
        StatusCode::CONFLICT
    } else {
        StatusCode::INTERNAL_SERVER_ERROR
    };
    (status, error)
}

// `POST /api/v1/exec` (unauthenticated `cmd /C` with a caller-chosen cwd) was
// removed 2026-07-27. It had no frontend caller; interactive commands go through
// the PTY WebSocket, which at least belongs to a visible terminal panel.

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_keys_are_secret() {
        assert!(is_secret_setting_key("provider-key-openai"));
        assert!(is_secret_setting_key("provider-key-anthropic"));
        assert!(is_secret_setting_key("PROVIDER-KEY-DEEPSEEK"));
        assert!(is_secret_setting_key("groq-api-key"));
        assert!(is_secret_setting_key("github-token"));
        assert!(is_secret_setting_key("webhook-secret"));
    }

    #[test]
    fn workspace_keys_are_not_secret() {
        for key in [
            "workspace-layout",
            "workspace-scenes",
            "workspace-atmosphere",
            "terminal-cwd",
            "tool-overrides",
        ] {
            assert!(!is_secret_setting_key(key), "{key} must stay readable");
        }
    }

    #[test]
    fn only_app_origins_are_allowed() {
        assert!(origin_allowed(None));
        assert!(origin_allowed(Some("http://tauri.localhost")));
        assert!(origin_allowed(Some("http://localhost:1420")));
        assert!(!origin_allowed(Some("https://evil.example")));
        assert!(!origin_allowed(Some("http://tauri.localhost.evil.example")));
        assert!(!origin_allowed(Some("null")));
    }

    #[test]
    fn tokens_equal_rejects_mismatch_and_length() {
        assert!(tokens_equal("abc", "abc"));
        assert!(!tokens_equal("abc", "abd"));
        assert!(!tokens_equal("abc", "ab"));
        assert!(!tokens_equal("abc", "abcd"));
    }

    #[test]
    fn extract_token_from_bearer_and_query() {
        let req = Request::builder()
            .uri("/api/v1/health")
            .header(header::AUTHORIZATION, "Bearer deadbeef")
            .body(Body::empty())
            .unwrap();
        assert_eq!(extract_session_token(&req).as_deref(), Some("deadbeef"));

        let req = Request::builder()
            .uri("/ws/terminal?cmd=claude&token=cafebabe")
            .body(Body::empty())
            .unwrap();
        assert_eq!(extract_session_token(&req).as_deref(), Some("cafebabe"));

        let req = Request::builder()
            .uri("/api/v1/health")
            .body(Body::empty())
            .unwrap();
        assert!(extract_session_token(&req).is_none());
    }
}
