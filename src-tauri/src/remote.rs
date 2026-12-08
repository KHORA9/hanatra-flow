//! Private phone and head mode access.
//!
//! A second listener, off until the operator enables it, serves two small pages
//! over Tailscale only. If Tailscale is not connected the listener refuses to
//! start, so the link never rides plain home Wi-Fi. The phone page answers
//! Boardroom cards and sends a read-only Claude follow-up into a task. Head mode
//! lists task workspaces and opens the real terminal in a task's folder for a
//! second computer. There is no cloud relay and no account: the link itself is
//! the credential.
//!
//! The loopback API's session token never reaches this listener. A fresh
//! short-lived link token is minted for every enable, and the pages keep it in
//! session storage (not a cookie, not a URL sent to the server).

use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::body::Body;
use axum::extract::ws::WebSocketUpgrade;
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{header, HeaderName, HeaderValue, Request, StatusCode};
use axum::middleware::{self, Next};
use axum::response::sse::{Event, Sse};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures::{stream::Stream, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::SqlitePool;
use std::convert::Infallible;
use tokio::sync::{broadcast, oneshot, Mutex};

use crate::boardroom::{self, Verdict};
use crate::{claude_chat, pty, server, worktrees};

pub const DEFAULT_PORT: u16 = 19475;
/// A link is useful for a day of work, not forever.
pub const LINK_TTL: Duration = Duration::from_secs(12 * 60 * 60);
const PAGE: &str = include_str!("../phone.html");
const HEAD_PAGE: &str = include_str!("../head.html");
const XTERM_JS: &str = include_str!("../head-assets/xterm.js");
const XTERM_CSS: &str = include_str!("../head-assets/xterm.css");
const FIT_JS: &str = include_str!("../head-assets/addon-fit.js");
const MAX_REMOTE_TURNS: usize = 4;
const MAX_ALERTS: usize = 8;
/// A task name plus a note fits well inside this; anything bigger is refused.
const MAX_CREATE_BODY: usize = 16 * 1024;
/// The desktop's project folder; tasks are cut from it, never from a path the
/// tablet names.
const PROJECT_SETTING: &str = "terminal-cwd";

/// A short, display-only copy of a Radar alert. The renderer sends these; the
/// phone never sees a terminal buffer or a file path.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Alert {
    pub id: String,
    pub title: String,
    pub state: String,
    pub detail: String,
    pub since: u64,
}

#[derive(Default)]
pub struct Remote {
    inner: Mutex<Option<Running>>,
    alerts: Arc<StdMutex<Vec<Alert>>>,
}

struct Running {
    expires: SystemTime,
    url: String,
    head_url: String,
    shutdown: Option<oneshot::Sender<()>>,
    /// Wakes every live head terminal when access is turned off.
    head_stop: broadcast::Sender<()>,
    task: tokio::task::JoinHandle<()>,
    expiry: tokio::task::JoinHandle<()>,
    active: Arc<StdMutex<HashSet<String>>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Status {
    pub enabled: bool,
    /// The phone page link.
    pub url: Option<String>,
    /// The head-mode link for a second computer.
    pub head_url: Option<String>,
    /// Unix seconds; the page shows the time, the server enforces it.
    pub expires_at: Option<u64>,
}

impl Status {
    fn off() -> Self {
        Self {
            enabled: false,
            url: None,
            head_url: None,
            expires_at: None,
        }
    }
}

fn status_of(running: &Running) -> Status {
    Status {
        enabled: true,
        url: Some(running.url.clone()),
        head_url: Some(running.head_url.clone()),
        expires_at: Some(epoch(running.expires)),
    }
}

/// Two random UUIDs without dashes, same shape as the loopback token.
fn mint_token() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

fn epoch(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

impl Remote {
    pub async fn status(&self) -> Status {
        let mut guard = self.inner.lock().await;
        if guard
            .as_ref()
            .is_some_and(|running| running.task.is_finished())
        {
            *guard = None;
        }
        guard.as_ref().map(status_of).unwrap_or_else(Status::off)
    }

    /// Start the private listener. Tailscale is required: the listener binds
    /// the Tailscale address only, so the link never rides plain LAN HTTP.
    /// Calling it while enabled returns the same link, so a double click cannot
    /// leak a second server.
    pub async fn enable(
        &self,
        db: SqlitePool,
        boardroom_root: PathBuf,
        port: u16,
    ) -> Result<Status, String> {
        let ip = tailscale_ip().await?;
        self.enable_on(db, boardroom_root, port, ip).await
    }

    async fn enable_on(
        &self,
        db: SqlitePool,
        boardroom_root: PathBuf,
        port: u16,
        ip: IpAddr,
    ) -> Result<Status, String> {
        let mut guard = self.inner.lock().await;
        if let Some(running) = guard.as_ref() {
            if !running.task.is_finished() {
                return Ok(status_of(running));
            }
        }
        *guard = None;

        let token = mint_token();
        let expires = SystemTime::now() + LINK_TTL;
        let active = Arc::new(StdMutex::new(HashSet::new()));
        let (head_stop, _) = broadcast::channel(16);
        let ctx = Ctx {
            db,
            root: Arc::new(boardroom_root),
            token: Arc::new(token.clone()),
            expires,
            active: active.clone(),
            alerts: self.alerts.clone(),
            head_stop: head_stop.clone(),
        };
        let listener = tokio::net::TcpListener::bind(SocketAddr::new(ip, port))
            .await
            .map_err(|e| {
                format!(
                    "Phone access could not start on port {port}: {e}. \
                     Is another Flow window already serving it?"
                )
            })?;
        let actual_port = listener
            .local_addr()
            .map_err(|e| format!("Phone access could not read its address: {e}"))?
            .port();
        let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
        let app = router(ctx);
        let task = tokio::spawn(async move {
            let served = axum::serve(listener, app).with_graceful_shutdown(async {
                let _ = shutdown_rx.await;
            });
            if let Err(e) = served.await {
                tracing::warn!("phone listener stopped: {e}");
            }
        });
        // A live head terminal is closed when its link expires, not left open
        // for ever because the first handshake was once valid.
        let expiry_stop = head_stop.clone();
        let wait = expires
            .duration_since(SystemTime::now())
            .unwrap_or_default();
        let expiry = tokio::spawn(async move {
            tokio::time::sleep(wait).await;
            let _ = expiry_stop.send(());
        });

        let host = ip.to_string();
        let url = format!("http://{host}:{actual_port}/remote#t={token}");
        let head_url = format!("http://{host}:{actual_port}/head#t={token}");
        let running = Running {
            expires,
            url: url.clone(),
            head_url,
            shutdown: Some(shutdown_tx),
            head_stop,
            task,
            expiry,
            active,
        };
        let status = status_of(&running);
        *guard = Some(running);
        tracing::info!("phone and head mode listening on port {actual_port} for {host}");
        Ok(status)
    }

    pub async fn disable(&self) -> Status {
        let running = { self.inner.lock().await.take() };
        if let Some(mut running) = running {
            // Head terminals are rooted in task folders and belong to this
            // listener; close them before its socket goes away.
            let _ = running.head_stop.send(());
            // Stop turns this listener started before closing its socket. A
            // desktop terminal is not tracked here and is never touched.
            let started: Vec<String> = running
                .active
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .iter()
                .cloned()
                .collect();
            for task_id in started {
                let _ = claude_chat::stop_task(&task_id).await;
            }
            if let Some(tx) = running.shutdown.take() {
                let _ = tx.send(());
            }
            running.expiry.abort();
            let task = running.task;
            task.abort();
            // Waiting for the aborted task releases port 19475 before a
            // "New link" can bind it again.
            let _ = task.await;
        }
        Status::off()
    }

    /// Replace the phone's attention feed. Bounded and text-only; the app owns
    /// what gets sent, and this store is in memory only.
    pub fn set_alerts(&self, alerts: Vec<Alert>) {
        let clean = alerts
            .into_iter()
            .take(MAX_ALERTS)
            .map(|mut alert| {
                alert.title = clip(&alert.title, 160);
                alert.detail = clip(&alert.detail, 220);
                alert.id = clip(&alert.id, 80);
                alert.state = match alert.state.as_str() {
                    "needs-you" | "error" | "done" => alert.state,
                    _ => "working".to_string(),
                };
                alert
            })
            .collect();
        *self.alerts.lock().unwrap_or_else(|e| e.into_inner()) = clean;
    }
}

fn clip(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

struct RemoteTurn {
    active: Arc<StdMutex<HashSet<String>>>,
    task_id: String,
}

impl RemoteTurn {
    fn begin(active: &Arc<StdMutex<HashSet<String>>>, task_id: &str) -> Option<Self> {
        let mut set = active.lock().unwrap_or_else(|e| e.into_inner());
        if set.contains(task_id) || set.len() >= MAX_REMOTE_TURNS {
            return None;
        }
        set.insert(task_id.to_string());
        Some(Self {
            active: active.clone(),
            task_id: task_id.to_string(),
        })
    }
}

impl Drop for RemoteTurn {
    fn drop(&mut self) {
        self.active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.task_id);
    }
}

#[derive(Clone)]
struct Ctx {
    db: SqlitePool,
    root: Arc<PathBuf>,
    token: Arc<String>,
    expires: SystemTime,
    active: Arc<StdMutex<HashSet<String>>>,
    alerts: Arc<StdMutex<Vec<Alert>>>,
    head_stop: broadcast::Sender<()>,
}

fn router(ctx: Ctx) -> Router {
    let public = Router::new()
        .route("/remote", get(page))
        .route("/remote/", get(page))
        .route("/head", get(head_page))
        .route("/head/", get(head_page))
        .route("/head/xterm.js", get(xterm_js))
        .route("/head/xterm.css", get(xterm_css))
        .route("/head/addon-fit.js", get(fit_js));

    let api = Router::new()
        .route("/head/ws/terminal", get(head_terminal))
        .route("/remote/api/state", get(api_state))
        .route(
            "/remote/api/tasks",
            post(api_task_create).layer(DefaultBodyLimit::max(MAX_CREATE_BODY)),
        )
        .route(
            "/remote/api/tasks/:id/chat",
            get(api_chat_state).post(api_chat_send),
        )
        .route("/remote/api/tasks/:id/chat/stop", post(api_chat_stop))
        .route("/remote/api/night", post(api_night_add).layer(DefaultBodyLimit::max(MAX_CREATE_BODY)))
        .route("/remote/api/cards/:id/answer", post(api_answer))
        .route("/remote/api/cards/:id/picture/:name", get(api_picture))
        .route_layer(middleware::from_fn_with_state(ctx.clone(), require_token))
        .layer(middleware::from_fn(no_store));

    public.merge(api).with_state(ctx)
}

async fn page() -> Response {
    html_page(
        PAGE,
        "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; \
         img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; \
         frame-ancestors 'none'",
    )
}

async fn head_page() -> Response {
    html_page(
        HEAD_PAGE,
        "default-src 'none'; style-src 'self' 'unsafe-inline'; \
         script-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; \
         base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    )
}

fn html_page(body: &'static str, csp: &'static str) -> Response {
    let mut response = Html(body).into_response();
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        HeaderName::from_static("content-security-policy"),
        HeaderValue::from_static(csp),
    );
    headers.insert(
        HeaderName::from_static("referrer-policy"),
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(
        HeaderName::from_static("x-content-type-options"),
        HeaderValue::from_static("nosniff"),
    );
    response
}

fn static_asset(body: &'static str, content_type: &'static str) -> Response {
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .body(Body::from(body))
        .unwrap_or_else(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response())
}

async fn xterm_js() -> Response {
    static_asset(XTERM_JS, "text/javascript; charset=utf-8")
}

async fn xterm_css() -> Response {
    static_asset(XTERM_CSS, "text/css; charset=utf-8")
}

async fn fit_js() -> Response {
    static_asset(FIT_JS, "text/javascript; charset=utf-8")
}

/// Head mode opens a terminal in a task's real folder. The task is looked up
/// here, so the browser can never point the shell at an arbitrary directory.
/// The link token was checked by the router; only shell or Claude may launch.
async fn head_terminal(
    State(ctx): State<Ctx>,
    Query(params): Query<HashMap<String, String>>,
    ws: WebSocketUpgrade,
) -> Response {
    let task_id = params
        .get("task")
        .filter(|id| !id.is_empty() && id.len() <= 80)
        .cloned();
    let Some(task_id) = task_id else {
        return (StatusCode::BAD_REQUEST, "A task is required.").into_response();
    };
    let folder = match task_folder(&ctx.db, &task_id).await {
        Ok(folder) => folder,
        Err(response) => return response.into_response(),
    };
    let launch_claude = params.get("cmd").is_some_and(|cmd| cmd == "claude");
    pty::ws_terminal_trusted(
        ws,
        folder,
        launch_claude,
        task_id,
        ctx.head_stop.subscribe(),
    )
    .await
}

async fn task_folder(db: &SqlitePool, task_id: &str) -> Result<String, (StatusCode, &'static str)> {
    match worktrees::get_task(db, task_id).await {
        Ok(task) => {
            if !std::path::Path::new(&task.path).is_dir() {
                return Err((
                    StatusCode::CONFLICT,
                    "That task's folder is missing. Open Flow and repair the task first.",
                ));
            }
            Ok(task.path.to_string())
        }
        Err(_) => Err((StatusCode::NOT_FOUND, "That task no longer exists.")),
    }
}

fn authorized(ctx: &Ctx, req: &Request<Body>) -> bool {
    SystemTime::now() <= ctx.expires
        && server::extract_session_token(req)
            .is_some_and(|token| server::tokens_equal(&token, &ctx.token))
}

async fn no_store(req: Request<Body>, next: Next) -> Response {
    let mut response = next.run(req).await;
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

async fn require_token(State(ctx): State<Ctx>, req: Request<Body>, next: Next) -> Response {
    if authorized(&ctx, &req) {
        next.run(req).await
    } else {
        (
            StatusCode::UNAUTHORIZED,
            [(header::CACHE_CONTROL, "no-store")],
            "This link is missing or has expired. Open a new one in Flow.",
        )
            .into_response()
    }
}

fn internal(error: String) -> (StatusCode, String) {
    (StatusCode::INTERNAL_SERVER_ERROR, error)
}

fn bad(error: String) -> (StatusCode, String) {
    (StatusCode::BAD_REQUEST, error)
}

async fn api_state(State(ctx): State<Ctx>) -> Result<Json<Value>, (StatusCode, String)> {
    let cards = boardroom::list(ctx.root.as_path());
    let tasks = worktrees::list_all(&ctx.db).await.map_err(internal)?;
    let mut briefs: HashMap<String, String> =
        sqlx::query_as::<_, (String, String)>("SELECT key, value FROM settings WHERE key LIKE 'task-notes:%'")
            .fetch_all(&ctx.db)
            .await
            .map_err(|e| internal(e.to_string()))?
            .into_iter()
            .collect();
    // The phone needs a label and the task's note, not the folders on this computer.
    let tasks: Vec<Value> = tasks
        .into_iter()
        .map(|task| {
            let brief = briefs.remove(&worktrees::notes_key(&task.id)).unwrap_or_default();
            json!({
                "id": task.id,
                "name": task.name,
                "branch": task.branch,
                "brief": brief,
            })
        })
        .collect();
    let alerts = ctx.alerts.lock().unwrap_or_else(|e| e.into_inner()).clone();
    // The tablet needs the jobs and project names, not the folders on this computer.
    // A Tonight hiccup must not take the cards and tasks down with it.
    let night = crate::night::tonight(&ctx.db, ctx.root.as_path()).await.ok();
    let night_jobs: Vec<Value> = night
        .as_ref()
        .map(|n| n.jobs.iter().map(|j| json!({ "id": j.id, "project": j.project, "task": j.task, "status": j.status, "slideId": j.slide_id })).collect())
        .unwrap_or_default();
    Ok(Json(json!({
        "cards": cards,
        "tasks": tasks,
        "tonight": night.as_ref().map(|n| json!({ "jobs": night_jobs, "projects": n.projects, "maxJobs": n.max_jobs, "startHour": n.start_hour })),
        "alerts": alerts,
        "expires_at": epoch(ctx.expires),
    })))
}

/// A browser on another site can't send the Bearer header without a preflight
/// we never answer, but a create is a write: also refuse any cross-origin call.
fn same_origin(headers: &axum::http::HeaderMap) -> bool {
    let Some(origin) = headers.get(header::ORIGIN) else {
        return true;
    };
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok());
    let origin = origin.to_str().ok();
    match (origin, host) {
        (Some(origin), Some(host)) => {
            origin.strip_prefix("http://").or_else(|| origin.strip_prefix("https://")) == Some(host)
        }
        _ => false,
    }
}

/// The tablet sees why a create failed, never this computer's folders or git
/// output: only messages about what it typed pass through as written.
fn tablet_create_error(error: &str) -> String {
    tracing::warn!("tablet task create refused: {error}");
    let typed = [
        "Give this task a name",
        "Task name is too long",
        "The task note is too long",
        "A task with that name is already registered",
    ];
    if typed.iter().any(|prefix| error.starts_with(prefix)) {
        return error.to_string();
    }
    if error.starts_with("Folder already exists") {
        return "A folder for that task name already exists on the computer. Pick another name."
            .to_string();
    }
    "Flow couldn't make that task. Check Flow on your computer.".to_string()
}

/// Make a task from the tablet: the same service as NEW TASK on the desktop,
/// cut from the desktop's project at its current code. The tablet sends a name
/// and an optional note, nothing else.
async fn api_task_create(
    State(ctx): State<Ctx>,
    headers: axum::http::HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>, (StatusCode, String)> {
    if !same_origin(&headers) {
        return Err((StatusCode::FORBIDDEN, "Make tasks from the head page itself.".to_string()));
    }
    let name = body["name"].as_str().unwrap_or("");
    let brief = body["brief"].as_str();
    let repo: Option<(String,)> = sqlx::query_as("SELECT value FROM settings WHERE key = ?")
        .bind(PROJECT_SETTING)
        .fetch_optional(&ctx.db)
        .await
        .map_err(|e| internal(e.to_string()))?;
    let repo = repo.map(|(v,)| v.trim().to_string()).unwrap_or_default();
    if repo.is_empty() {
        return Err(bad(
            "Flow has no project folder yet. Set one in Flow's Settings first.".to_string(),
        ));
    }
    let task = worktrees::create(&ctx.db, &repo, name, None, false, brief)
        .await
        .map_err(|e| bad(tablet_create_error(&e)))?;
    Ok(Json(json!({
        "id": task.id,
        "name": task.name,
        "branch": task.branch,
        "brief": brief.map(str::trim).unwrap_or(""),
    })))
}

/// The tablet adds a job to the night shift's Tonight list.
async fn api_night_add(
    State(ctx): State<Ctx>,
    headers: axum::http::HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>, (StatusCode, String)> {
    if !same_origin(&headers) {
        return Err((StatusCode::FORBIDDEN, "Add night jobs from the head page itself.".to_string()));
    }
    let job = crate::night::add(
        &ctx.db,
        ctx.root.as_path(),
        body["project"].as_str().unwrap_or(""),
        body["task"].as_str().unwrap_or(""),
        body["done"].as_str().unwrap_or(""),
    )
    .await
    .map_err(bad)?;
    Ok(Json(json!({ "id": job.id, "project": job.project, "task": job.task, "status": job.status })))
}

async fn api_chat_state(
    State(ctx): State<Ctx>,
    Path(id): Path<String>,
) -> Result<Json<Value>, (StatusCode, String)> {
    claude_chat::state(&ctx.db, &id)
        .await
        .map(|state| Json(json!(state)))
        .map_err(chat_error)
}

async fn api_chat_send(
    State(ctx): State<Ctx>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, (StatusCode, String)> {
    let content = body["content"].as_str().unwrap_or("").to_string();
    let Some(guard) = RemoteTurn::begin(&ctx.active, &id) else {
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            "Four remote turns are already running. Wait for one to finish.".to_string(),
        ));
    };
    let stream = async_stream::stream! {
        let _guard = guard;
        let mut inner = Box::pin(claude_chat::stream_turn(ctx.db.clone(), id, content));
        while let Some(value) = inner.next().await {
            yield Ok(Event::default().data(value.to_string()));
        }
    };
    Ok(Sse::new(stream))
}

async fn api_chat_stop(State(ctx): State<Ctx>, Path(id): Path<String>) -> Json<Value> {
    // Only a turn this listener started may be stopped from a phone; a
    // desktop chat is not the phone's to cancel.
    let is_remote = ctx
        .active
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(&id);
    let stopped = is_remote && claude_chat::stop_task(&id).await;
    Json(json!({ "stopped": stopped }))
}

fn chat_error(error: String) -> (StatusCode, String) {
    let status = if error.contains("no longer exists") || error.contains("folder is missing") {
        StatusCode::NOT_FOUND
    } else if error.contains("still running") {
        StatusCode::CONFLICT
    } else {
        StatusCode::INTERNAL_SERVER_ERROR
    };
    (status, error)
}

async fn api_answer(
    State(ctx): State<Ctx>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let verdict: Verdict = serde_json::from_value(body["verdict"].clone())
        .map_err(|_| bad("That answer doesn't fit this card.".to_string()))?;
    let text = body["text"].as_str().unwrap_or("");
    boardroom::answer(ctx.root.as_path(), &id, verdict, text).map_err(bad)?;
    Ok(Json(json!({ "ok": true })))
}

async fn api_picture(
    State(ctx): State<Ctx>,
    Path((id, name)): Path<(String, String)>,
) -> Result<Response, (StatusCode, String)> {
    let bytes = boardroom::picture(ctx.root.as_path(), &id, &name).map_err(|e| {
        let status = if e == "not a slide picture" {
            StatusCode::BAD_REQUEST
        } else {
            StatusCode::NOT_FOUND
        };
        (status, e)
    })?;
    let mime = if name.ends_with(".png") {
        "image/png"
    } else if name.ends_with(".webp") {
        "image/webp"
    } else {
        "image/jpeg"
    };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(bytes))
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

async fn tailscale_ip() -> Result<IpAddr, String> {
    // A normal Windows install puts the CLI here; PATH is not guaranteed when
    // Flow is launched from Explorer.
    let candidates = ["tailscale", r"C:\Program Files\Tailscale\tailscale.exe"];
    let mut installed = false;
    for program in candidates {
        let mut cmd = tokio::process::Command::new(program);
        cmd.args(["ip", "-4"]);
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000);
        let Ok(Ok(output)) = tokio::time::timeout(Duration::from_secs(5), cmd.output()).await
        else {
            continue;
        };
        installed = true;
        if !output.status.success() {
            continue;
        }
        if let Some(ip) = String::from_utf8_lossy(&output.stdout)
            .lines()
            .find_map(|line| line.trim().parse::<IpAddr>().ok())
            .filter(|ip| !ip.is_loopback())
        {
            return Ok(ip);
        }
    }
    Err(if installed {
        "Tailscale is installed but not connected. Open Tailscale, connect, then try again. Nothing was opened."
            .to_string()
    } else {
        "Phone access needs Tailscale. Install and connect it on this computer, then try again. Nothing was opened."
            .to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;

    fn temp_root() -> PathBuf {
        let root =
            std::env::temp_dir().join(format!("flow-phone-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&root).unwrap();
        root
    }

    async fn temp_db() -> SqlitePool {
        let path =
            std::env::temp_dir().join(format!("flow-phone-{}.db", uuid::Uuid::new_v4().simple()));
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect(&format!("sqlite:{}?mode=rwc", path.display()))
            .await
            .unwrap();
        crate::db::run_migrations(&pool).await.unwrap();
        pool
    }

    fn card(root: &PathBuf) {
        let id = "1-test-card";
        fs::create_dir_all(root.join(id)).unwrap();
        fs::write(
            root.join(id).join("slide.json"),
            json!({
                "project": "HANATRA FLOW",
                "kind": "done",
                "title": "A phone can answer this",
                "points": ["The link is private."],
            })
            .to_string(),
        )
        .unwrap();
    }

    /// Live evidence, not part of the normal suite: the phone route runs a real
    /// Claude turn in a task. Uses the operator's Claude sign-in.
    #[tokio::test]
    #[ignore = "calls the installed Claude Code (network/auth)"]
    async fn live_phone_chat_runs_a_task_turn() {
        let db = temp_db().await;
        let task_dir = temp_root();
        sqlx::query(
            "INSERT INTO task_worktrees
             (id, repo, name, slug, path, branch, base, created_at, shared_deps)
             VALUES ('phone-task', 'D:/repo', 'Phone task', 'phone-task', ?, 'flow/task/phone-task', 'abc', '2026-12-07', 0)",
        )
        .bind(task_dir.display().to_string())
        .execute(&db)
        .await
        .unwrap();

        let remote = Remote::default();
        let status = remote
            .enable_on(
                db,
                temp_root(),
                0,
                IpAddr::V4(std::net::Ipv4Addr::LOCALHOST),
            )
            .await
            .expect("listener starts");
        let url = status.url.expect("link");
        let token = url.split("#t=").nth(1).unwrap().to_string();
        let port = reqwest::Url::parse(&url).unwrap().port().unwrap();
        let client = reqwest::Client::new();
        let response = client
            .post(format!(
                "http://127.0.0.1:{port}/remote/api/tasks/phone-task/chat"
            ))
            .bearer_auth(token)
            .json(&json!({ "content": "Reply with exactly: phone-live-ok" }))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = response.text().await.unwrap();
        assert!(
            body.contains("phone-live-ok"),
            "remote turn did not answer: {body}"
        );
        remote.disable().await;
        let _ = fs::remove_dir_all(task_dir);
    }

    #[tokio::test]
    async fn phone_link_refuses_wrong_tokens_and_answers_a_real_card() {
        let remote = Remote::default();
        let root = temp_root();
        card(&root);
        let task_dir = temp_root();
        fs::write(root.join("1-test-card").join("picture.png"), b"ok").unwrap();
        let db = temp_db().await;
        sqlx::query(
            "INSERT INTO task_worktrees
             (id, repo, name, slug, path, branch, base, created_at, shared_deps)
             VALUES ('phone-task', 'D:/private/repo', 'Phone task', 'phone-task', ?, 'flow/task/phone-task', 'abc', '2026-12-07', 0)",
        )
        .bind(task_dir.display().to_string())
        .execute(&db)
        .await
        .unwrap();
        let status = remote
            .enable_on(
                db,
                root.clone(),
                0,
                IpAddr::V4(std::net::Ipv4Addr::LOCALHOST),
            )
            .await
            .expect("listener starts");
        assert!(status.enabled);
        let url = status.url.expect("link");
        let token = url
            .split("#t=")
            .nth(1)
            .expect("token in fragment")
            .to_string();
        let port = reqwest::Url::parse(&url).unwrap().port().unwrap();
        let base = format!("http://127.0.0.1:{port}");

        let client = reqwest::Client::new();
        let page = client.get(format!("{base}/remote")).send().await.unwrap();
        assert!(page.status().is_success());
        assert!(page.text().await.unwrap().contains("HANATRA FLOW"));

        let refused = client
            .get(format!("{base}/remote/api/state"))
            .bearer_auth("wrong-token")
            .send()
            .await
            .unwrap();
        assert_eq!(refused.status(), StatusCode::UNAUTHORIZED);

        remote.set_alerts(vec![Alert {
            id: "panel-1".to_string(),
            title: "Build terminal".to_string(),
            state: "needs-you".to_string(),
            detail: "Waiting for an answer".to_string(),
            since: 1,
        }]);

        let state = client
            .get(format!("{base}/remote/api/state"))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap();
        assert_eq!(state.status(), StatusCode::OK);
        let body: Value = state.json().await.unwrap();
        assert_eq!(body["cards"][0]["id"], "1-test-card");
        assert_eq!(body["alerts"][0]["title"], "Build terminal");
        assert_eq!(body["tasks"][0]["name"], "Phone task");
        assert!(body["tasks"][0].get("path").is_none());
        assert!(body["tasks"][0].get("repo").is_none());

        let picture = client
            .get(format!(
                "{base}/remote/api/cards/1-test-card/picture/picture.png?token={token}"
            ))
            .send()
            .await
            .unwrap();
        assert_eq!(picture.status(), StatusCode::OK);
        assert_eq!(picture.text().await.unwrap(), "ok");
        let no_picture = client
            .get(format!(
                "{base}/remote/api/cards/1-test-card/picture/picture.png"
            ))
            .send()
            .await
            .unwrap();
        assert_eq!(no_picture.status(), StatusCode::UNAUTHORIZED);

        let answer = client
            .post(format!("{base}/remote/api/cards/1-test-card/answer"))
            .bearer_auth(&token)
            .json(&json!({ "verdict": "accept", "text": "" }))
            .send()
            .await
            .unwrap();
        assert_eq!(answer.status(), StatusCode::OK);
        let saved: Value = serde_json::from_slice(
            &fs::read(root.join("1-test-card").join("answer.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(saved["verdict"], "accept");

        remote.disable().await;
        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(task_dir).unwrap();
    }

    #[tokio::test]
    async fn head_mode_serves_its_page_and_assets_but_needs_the_link_token() {
        let remote = Remote::default();
        let root = temp_root();
        let task_dir = temp_root();
        let db = temp_db().await;
        sqlx::query(
            "INSERT INTO task_worktrees
             (id, repo, name, slug, path, branch, base, created_at, shared_deps)
             VALUES ('head-task', 'D:/private/repo', 'Head task', 'head-task', ?, 'flow/task/head-task', 'abc', '2026-12-08', 0)",
        )
        .bind(task_dir.display().to_string())
        .execute(&db)
        .await
        .unwrap();
        let status = remote
            .enable_on(
                db.clone(),
                root.clone(),
                0,
                IpAddr::V4(std::net::Ipv4Addr::LOCALHOST),
            )
            .await
            .expect("listener starts");
        let url = status.head_url.expect("head link");
        let token = url.split("#t=").nth(1).unwrap().to_string();
        let port = reqwest::Url::parse(&url).unwrap().port().unwrap();
        let base = format!("http://127.0.0.1:{port}");
        let client = reqwest::Client::new();

        let page = client.get(format!("{base}/head")).send().await.unwrap();
        assert_eq!(page.status(), StatusCode::OK);
        assert!(page.text().await.unwrap().contains("HEAD MODE"));

        let js = client
            .get(format!("{base}/head/xterm.js"))
            .send()
            .await
            .unwrap();
        assert_eq!(js.status(), StatusCode::OK);
        assert!(js
            .headers()
            .get(header::CONTENT_TYPE)
            .is_some_and(|v| v.to_str().unwrap().starts_with("text/javascript")));
        let css = client
            .get(format!("{base}/head/xterm.css"))
            .send()
            .await
            .unwrap();
        assert_eq!(css.status(), StatusCode::OK);
        assert!(css
            .headers()
            .get(header::CONTENT_TYPE)
            .is_some_and(|v| v.to_str().unwrap().starts_with("text/css")));

        let refused = client
            .get(format!("{base}/head/ws/terminal?task=head-task"))
            .send()
            .await
            .unwrap();
        assert_eq!(refused.status(), StatusCode::UNAUTHORIZED);
        let accepted = client
            .get(format!(
                "{base}/head/ws/terminal?task=head-task&token={token}"
            ))
            .send()
            .await
            .unwrap();
        // Reached the upgrade handler (not the token wall); a plain HTTP GET
        // is rejected there because it is not a WebSocket handshake.
        assert_ne!(accepted.status(), StatusCode::UNAUTHORIZED);

        assert_eq!(
            task_folder(&db, "head-task").await.unwrap(),
            task_dir.display().to_string()
        );
        assert_eq!(
            task_folder(&db, "missing").await.unwrap_err().0,
            StatusCode::NOT_FOUND
        );
        fs::remove_dir_all(&task_dir).unwrap();
        assert_eq!(
            task_folder(&db, "head-task").await.unwrap_err().0,
            StatusCode::CONFLICT
        );

        remote.disable().await;
        fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    #[cfg_attr(not(windows), ignore = "head terminals run cmd.exe: Windows only")]
    async fn a_head_terminal_is_task_owned_and_runs_a_real_shell() {
        use futures::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message;

        let remote = Remote::default();
        let root = temp_root();
        let task_dir = temp_root();
        let db = temp_db().await;
        sqlx::query(
            "INSERT INTO task_worktrees
             (id, repo, name, slug, path, branch, base, created_at, shared_deps)
             VALUES ('head-task', 'D:/private/repo', 'Head task', 'head-task', ?, 'flow/task/head-task', 'abc', '2026-12-08', 0)",
        )
        .bind(task_dir.display().to_string())
        .execute(&db)
        .await
        .unwrap();
        let status = remote
            .enable_on(
                db,
                root.clone(),
                0,
                IpAddr::V4(std::net::Ipv4Addr::LOCALHOST),
            )
            .await
            .expect("listener starts");
        let url = status.head_url.expect("head link");
        let token = url.split("#t=").nth(1).unwrap().to_string();
        let port = reqwest::Url::parse(&url).unwrap().port().unwrap();
        let ws_url = format!("ws://127.0.0.1:{port}/head/ws/terminal?task=head-task&token={token}");
        let (mut first, _) = tokio_tungstenite::connect_async(&ws_url)
            .await
            .expect("first head terminal connects");

        first
            .send(Message::Text("echo head-ws-ok\r\n".into()))
            .await
            .unwrap();
        let output = tokio::time::timeout(Duration::from_secs(15), async {
            let mut seen = String::new();
            while !seen.contains("head-ws-ok") {
                let message = first.next().await.expect("terminal frame").unwrap();
                match message {
                    Message::Binary(bytes) => {
                        seen.push_str(&String::from_utf8_lossy(&bytes));
                    }
                    Message::Text(text) => seen.push_str(&text),
                    _ => {}
                }
            }
            seen
        })
        .await
        .expect("first terminal answers");
        assert!(
            output.contains("head-ws-ok"),
            "terminal output was {output:?}"
        );
        assert!(
            output
                .replace('/', "\\")
                .contains(&task_dir.display().to_string()),
            "terminal did not start in the task folder: {output:?}"
        );
        first
            .send(Message::Text("echo panel=%FLOW_PANEL%\r\n".into()))
            .await
            .unwrap();
        let panel = tokio::time::timeout(Duration::from_secs(10), async {
            let mut seen = String::new();
            while !seen.contains("panel=head-task") {
                let message = first.next().await.expect("panel frame").unwrap();
                match message {
                    Message::Binary(bytes) => seen.push_str(&String::from_utf8_lossy(&bytes)),
                    Message::Text(text) => seen.push_str(&text),
                    _ => {}
                }
            }
            seen
        })
        .await
        .expect("head terminal carries its panel id");
        assert!(
            panel.contains("panel=head-task"),
            "panel output was {panel:?}"
        );

        let (mut second, _) = tokio_tungstenite::connect_async(&ws_url)
            .await
            .expect("second head terminal connects");
        let refusal = tokio::time::timeout(Duration::from_secs(5), second.next())
            .await
            .expect("second terminal is refused")
            .expect("a refusal frame")
            .unwrap();
        assert!(
            matches!(refusal, Message::Close(Some(ref frame)) if frame.reason.contains("already open")),
            "second terminal was not refused: {refusal:?}"
        );

        remote.disable().await;
        let closed = tokio::time::timeout(Duration::from_secs(5), first.next()).await;
        assert!(
            matches!(
                closed,
                Ok(None) | Ok(Some(Ok(Message::Close(_)))) | Ok(Some(Err(_)))
            ),
            "turning access off left the head terminal open: {closed:?}"
        );
        // Windows releases a closed shell's working directory a moment later.
        tokio::time::sleep(Duration::from_millis(500)).await;
        fs::remove_dir_all(root).unwrap();
        let _ = fs::remove_dir_all(task_dir);
    }

    #[tokio::test]
    async fn a_new_link_can_reuse_the_port_after_disable() {
        let remote = Remote::default();
        let root = temp_root();
        card(&root);
        let first = remote
            .enable_on(
                temp_db().await,
                root.clone(),
                0,
                IpAddr::V4(std::net::Ipv4Addr::LOCALHOST),
            )
            .await
            .expect("first listener");
        let port = reqwest::Url::parse(first.url.as_deref().unwrap())
            .unwrap()
            .port()
            .unwrap();
        remote.disable().await;

        let second = remote
            .enable_on(
                temp_db().await,
                root.clone(),
                port,
                IpAddr::V4(std::net::Ipv4Addr::LOCALHOST),
            )
            .await
            .expect("port is free");
        assert!(second.enabled);
        assert!(second.url.unwrap().contains(&format!(":{port}/remote")));
        remote.disable().await;
        fs::remove_dir_all(root).unwrap();
    }

    fn git_in(dir: &std::path::Path, args: &[&str]) -> String {
        let out = std::process::Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .env("GIT_AUTHOR_NAME", "Flow Test")
            .env("GIT_AUTHOR_EMAIL", "flow@test.local")
            .env("GIT_COMMITTER_NAME", "Flow Test")
            .env("GIT_COMMITTER_EMAIL", "flow@test.local")
            .output()
            .unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).into_owned()
    }

    /// The tablet makes a task through the same service as NEW TASK: cut from
    /// the desktop's project at its current code, never from a path or base the
    /// tablet sends, and only from the head page with the link token.
    #[tokio::test]
    async fn a_tablet_creates_a_task_from_the_desktop_project_only() {
        let remote = Remote::default();
        let root = temp_root();
        let base_dir = temp_root();
        let repo = base_dir.join("repo");
        fs::create_dir_all(&repo).unwrap();
        git_in(&repo, &["init", "-q", "-b", "main"]);
        fs::write(repo.join("README.md"), "hello\n").unwrap();
        git_in(&repo, &["add", "."]);
        git_in(&repo, &["commit", "-q", "-m", "init"]);
        git_in(&repo, &["branch", "other"]);
        let head = git_in(&repo, &["rev-parse", "HEAD"]).trim().to_string();
        let db = temp_db().await;
        let repo_text = repo.display().to_string().replace('\\', "/");

        let status = remote
            .enable_on(db.clone(), root.clone(), 0, IpAddr::V4(std::net::Ipv4Addr::LOCALHOST))
            .await
            .expect("listener starts");
        let url = status.head_url.expect("head link");
        let token = url.split("#t=").nth(1).unwrap().to_string();
        let port = reqwest::Url::parse(&url).unwrap().port().unwrap();
        let base = format!("http://127.0.0.1:{port}");
        let client = reqwest::Client::new();
        let create = |body: Value| {
            client
                .post(format!("{base}/remote/api/tasks"))
                .bearer_auth(&token)
                .header(header::ORIGIN, base.clone())
                .json(&body)
        };

        // No token: refused before anything else runs.
        let no_token = client
            .post(format!("{base}/remote/api/tasks"))
            .json(&json!({ "name": "x" }))
            .send()
            .await
            .unwrap();
        assert_eq!(no_token.status(), StatusCode::UNAUTHORIZED);

        // No project folder on the desktop yet: a plain message, nothing made.
        let unset = create(json!({ "name": "Too early" })).send().await.unwrap();
        assert_eq!(unset.status(), StatusCode::BAD_REQUEST);
        assert!(unset.text().await.unwrap().contains("project folder"));

        sqlx::query("INSERT INTO settings (key, value) VALUES ('terminal-cwd', ?)")
            .bind(&repo_text)
            .execute(&db)
            .await
            .unwrap();

        // Another site, even holding the token, may not create.
        let cross = client
            .post(format!("{base}/remote/api/tasks"))
            .bearer_auth(&token)
            .header(header::ORIGIN, "http://evil.example")
            .json(&json!({ "name": "Cross site" }))
            .send()
            .await
            .unwrap();
        assert_eq!(cross.status(), StatusCode::FORBIDDEN);

        // Oversized bodies are refused outright.
        let huge = create(json!({ "name": "Big", "brief": "x".repeat(20_000) }))
            .send()
            .await
            .unwrap();
        assert_eq!(huge.status(), StatusCode::PAYLOAD_TOO_LARGE);
        let long_note = create(json!({ "name": "Long", "brief": "y".repeat(2001) }))
            .send()
            .await
            .unwrap();
        assert_eq!(long_note.status(), StatusCode::BAD_REQUEST);
        let blank = create(json!({ "name": "   " })).send().await.unwrap();
        assert_eq!(blank.status(), StatusCode::BAD_REQUEST);

        // A repo path or base sent by the tablet is ignored.
        let made = create(json!({
            "name": "From tablet",
            "brief": "<b>Fix</b> the redirect",
            "repo": "C:/Windows",
            "base": "other",
            "path": "C:/elsewhere"
        }))
        .send()
        .await
        .unwrap();
        assert_eq!(made.status(), StatusCode::OK);
        let made: Value = made.json().await.unwrap();
        let id = made["id"].as_str().unwrap().to_string();
        let task = worktrees::get_task(&db, &id).await.unwrap();
        assert_eq!(task.repo, repo_text);
        assert_eq!(task.base, head);
        assert_eq!(task.branch, "flow/task/from-tablet");
        assert!(std::path::Path::new(&task.path).is_dir());

        // A taken name says so without showing this computer's folders.
        let again = create(json!({ "name": "From tablet" })).send().await.unwrap();
        assert_eq!(again.status(), StatusCode::BAD_REQUEST);
        let again = again.text().await.unwrap();
        assert!(!again.contains(":/") && !again.contains(":\\"), "path leaked: {again}");
        assert!(again.contains("already"), "{again}");

        // The head page sees it with its note as plain data, and no folders.
        let state: Value = client
            .get(format!("{base}/remote/api/state"))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let listed = state["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == id.as_str())
            .unwrap()
            .clone();
        assert_eq!(listed["brief"], "<b>Fix</b> the redirect");
        assert!(listed.get("path").is_none() && listed.get("repo").is_none());

        // Removing it with its branch leaves nothing behind.
        let removed = worktrees::remove(&db, &id, true, true).await.unwrap();
        assert_eq!(removed.branch_outcome, worktrees::BranchOutcome::Removed);
        assert!(!std::path::Path::new(&task.path).exists());
        let left: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM settings WHERE key LIKE 'task-%'")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(left.0, 0);
        assert!(git_in(&repo, &["branch", "--list", "flow/task/*"]).trim().is_empty());

        remote.disable().await;
        let _ = fs::remove_dir_all(&base_dir);
        let _ = fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn a_phone_cannot_stop_a_desktop_task() {
        let ctx = Ctx {
            db: temp_db().await,
            root: Arc::new(temp_root()),
            token: Arc::new("test-token".to_string()),
            expires: SystemTime::now() + LINK_TTL,
            active: Arc::new(StdMutex::new(HashSet::new())),
            alerts: Arc::new(StdMutex::new(Vec::new())),
            head_stop: broadcast::channel(1).0,
        };
        let Json(value) = api_chat_stop(State(ctx), Path("desktop-task".to_string())).await;
        assert_eq!(value["stopped"], false);
    }

    #[test]
    fn remote_turns_are_capped_and_release_their_slot() {
        let active = Arc::new(StdMutex::new(HashSet::new()));
        let first = RemoteTurn::begin(&active, "t1").expect("first turn");
        assert!(active.lock().unwrap().contains("t1"));
        assert!(
            RemoteTurn::begin(&active, "t1").is_none(),
            "same task twice"
        );
        let mut _held = Vec::new();
        for index in 0..(MAX_REMOTE_TURNS - 1) {
            let id = format!("other-{index}");
            _held.push(RemoteTurn::begin(&active, &id).expect("room for a turn"));
        }
        assert!(
            RemoteTurn::begin(&active, "too-many").is_none(),
            "the cap holds"
        );
        drop(first);
        assert!(RemoteTurn::begin(&active, "t1").is_some());
    }

    #[test]
    fn alerts_are_bounded_and_sanitized() {
        let remote = Remote::default();
        let alerts: Vec<Alert> = (0..12)
            .map(|index| Alert {
                id: format!("panel-{index}"),
                title: "x".repeat(200),
                state: "strange-state".to_string(),
                detail: "d".repeat(300),
                since: index,
            })
            .collect();
        remote.set_alerts(alerts);
        let stored = remote.alerts.lock().unwrap();
        assert_eq!(stored.len(), MAX_ALERTS);
        assert_eq!(stored[0].state, "working");
        assert_eq!(stored[0].title.chars().count(), 160);
        assert_eq!(stored[0].detail.chars().count(), 220);
    }

    #[tokio::test]
    async fn an_expired_link_is_not_authorized() {
        let ctx = Ctx {
            db: sqlx::SqlitePool::connect_lazy("sqlite::memory:").unwrap(),
            root: Arc::new(temp_root()),
            token: Arc::new("secret".to_string()),
            expires: UNIX_EPOCH,
            active: Arc::new(StdMutex::new(HashSet::new())),
            alerts: Arc::new(StdMutex::new(Vec::new())),
            head_stop: broadcast::channel(1).0,
        };
        let request = Request::builder()
            .uri("/remote/api/state")
            .header(header::AUTHORIZATION, "Bearer secret")
            .body(Body::empty())
            .unwrap();
        assert!(!authorized(&ctx, &request));
    }
}
