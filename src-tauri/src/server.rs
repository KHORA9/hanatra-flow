use std::sync::Arc;
use std::convert::Infallible;
use axum::{
    extract::State,
    http::StatusCode,
    response::sse::{Event, Sse},
    routing::{get, delete, post},
    Json, Router,
};
use futures::stream::Stream;
use serde_json::json;
use tokio::sync::Mutex;
use tower_http::cors::CorsLayer;

use crate::AppState;
use crate::{db, router, pty};

type SharedState = Arc<Mutex<AppState>>;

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
        .route("/api/v1/exec", post(exec_command))
        .route("/ws/terminal", get(pty::ws_terminal))
        .layer(CorsLayer::permissive())
        .with_state(state);

    let addr = format!("127.0.0.1:{}", port);
    tracing::info!("API server listening on {}", addr);

    let listener = tokio::net::TcpListener::bind(&addr)
        .await
        .expect("Failed to bind API server");

    axum::serve(listener, app)
        .await
        .expect("API server error");
}

async fn health_check() -> Json<serde_json::Value> {
    Json(json!({ "status": "ok", "version": env!("CARGO_PKG_VERSION") }))
}

async fn list_conversations(
    State(state): State<SharedState>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let state = state.lock().await;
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

    let state = state.lock().await;
    match db::create_conversation(&state.db, title, model_id).await {
        Ok(conversation) => Ok(Json(json!({ "conversation": conversation }))),
        Err(_) => Err(StatusCode::INTERNAL_SERVER_ERROR),
    }
}

async fn delete_conversation(
    State(state): State<SharedState>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<StatusCode, StatusCode> {
    let state = state.lock().await;
    match db::delete_conversation(&state.db, &id).await {
        Ok(()) => Ok(StatusCode::NO_CONTENT),
        Err(_) => Err(StatusCode::INTERNAL_SERVER_ERROR),
    }
}

async fn list_messages(
    State(state): State<SharedState>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let state = state.lock().await;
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

    let state = state.lock().await;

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
    let response = router::send_to_provider(model_id, &history, api_key)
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

/// GET /api/v1/settings/:key
async fn load_setting(
    State(state): State<SharedState>,
    axum::extract::Path(key): axum::extract::Path<String>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let state = state.lock().await;
    match db::load_setting(&state.db, &key).await {
        Ok(value) => Ok(Json(json!({ "key": key, "value": value }))),
        Err(_) => Err(StatusCode::INTERNAL_SERVER_ERROR),
    }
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
    let state = state.lock().await;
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
    let state = state.lock().await;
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
    let state = state.lock().await;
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

    let db_pool = {
        let s = state.lock().await;
        s.db.clone()
    };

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
        match router::stream_from_provider(&model_id, &history, api_key).await {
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

/// Execute a shell command and return output
async fn exec_command(
    Json(body): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let command = body["command"].as_str().unwrap_or("");
    let cwd = body["cwd"].as_str().unwrap_or(".");

    if command.is_empty() {
        return Ok(Json(json!({ "stdout": "", "stderr": "", "code": 0 })));
    }

    let output = tokio::process::Command::new("cmd")
        .args(["/C", command])
        .current_dir(cwd)
        .output()
        .await
        .map_err(|e| {
            tracing::error!("Exec error: {}", e);
            StatusCode::INTERNAL_SERVER_ERROR
        })?;

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    let code = output.status.code().unwrap_or(-1);

    Ok(Json(json!({ "stdout": stdout, "stderr": stderr, "code": code })))
}
