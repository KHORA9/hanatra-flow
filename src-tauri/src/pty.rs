use axum::{
    extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade},
    extract::Query,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use tokio::sync::{broadcast, mpsc, Semaphore};

/// Siphon Quartet: hard cap on concurrent PTY sessions server-side. The
/// frontend enforces 4 in store state, but a scripted client could open
/// unbounded shells; this makes the cap structural (W2 audit).
static PTY_SEMAPHORE: std::sync::OnceLock<Arc<Semaphore>> = std::sync::OnceLock::new();

/// A head-mode task has one writer. Two browser tabs must not type into the
/// same worktree at once. Desktop terminals are separate and are not tracked
/// here; the page warns about those.
static HEAD_OWNERS: OnceLock<StdMutex<HashSet<String>>> = OnceLock::new();

fn head_owners() -> &'static StdMutex<HashSet<String>> {
    HEAD_OWNERS.get_or_init(|| StdMutex::new(HashSet::new()))
}

struct HeadOwner {
    task: String,
}

impl HeadOwner {
    fn acquire(task: &str) -> Option<Self> {
        let mut owners = head_owners().lock().unwrap_or_else(|e| e.into_inner());
        owners.insert(task.to_string()).then(|| Self {
            task: task.to_string(),
        })
    }
}

impl Drop for HeadOwner {
    fn drop(&mut self) {
        head_owners()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.task);
    }
}

/// After the child exits, keep forwarding trailing output for this long.
const EXIT_DRAIN: std::time::Duration = std::time::Duration::from_millis(250);

/// Upper bound for one coalesced PTY → WebSocket frame.
const MAX_WS_FRAME_BYTES: usize = 64 * 1024;

fn pty_semaphore() -> Arc<Semaphore> {
    PTY_SEMAPHORE
        .get_or_init(|| Arc::new(Semaphore::new(4)))
        .clone()
}

/// WebSocket upgrade handler for terminal PTY sessions.
/// An optional `?cmd=` query launches a CLI tool (e.g. `claude`, `opencode`)
/// inside the shell so scattered agents open ready-to-use, not as a bare prompt.
/// An optional `?cwd=` query sets the shell's starting working directory so
/// terminals open in the user's project instead of the process default.
/// Auth is enforced by the router-level session-token middleware; this handler
/// additionally rejects foreign Origins (browsers send a truthful Origin on
/// upgrades; CORS does not apply to WebSockets).
pub async fn ws_terminal(
    ws: WebSocketUpgrade,
    headers: HeaderMap,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let origin = headers
        .get(axum::http::header::ORIGIN)
        .and_then(|v| v.to_str().ok());

    if !crate::server::origin_allowed(origin) {
        tracing::warn!(
            "rejected terminal WebSocket upgrade from origin {:?}",
            origin
        );
        return (StatusCode::FORBIDDEN, "origin not allowed").into_response();
    }

    let launch = params.get("cmd").filter(|c| !c.is_empty()).cloned();
    let cwd = params.get("cwd").filter(|c| !c.is_empty()).cloned();
    // Tells a slide handed in from this terminal which panel it came from.
    let panel = params
        .get("panel")
        .filter(|p| {
            !p.is_empty()
                && p.len() <= 64
                && p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        .cloned();
    ws.on_upgrade(move |socket| handle_terminal_socket(socket, launch, cwd, panel, None, None))
}

/// Terminal upgrade for the private remote listener.
///
/// That listener has already checked its own short-lived link token and binds
/// Tailscale only; the browser's Origin is the Tailscale address rather than
/// loopback, so the loopback origin check above cannot apply here. The remote
/// route also resolves `cwd` from a task row in the database, never from the
/// browser. Only a plain shell or Claude may be launched.
pub(crate) async fn ws_terminal_trusted(
    ws: WebSocketUpgrade,
    cwd: String,
    launch_claude: bool,
    panel: String,
    stop: broadcast::Receiver<()>,
) -> Response {
    let launch = launch_claude.then(|| "claude".to_string());
    let owner = panel.clone();
    ws.on_upgrade(move |socket| {
        handle_terminal_socket(
            socket,
            launch,
            Some(cwd),
            Some(panel),
            Some(owner),
            Some(stop),
        )
    })
}

async fn handle_terminal_socket(
    socket: WebSocket,
    launch: Option<String>,
    cwd: Option<String>,
    panel: Option<String>,
    head_task: Option<String>,
    head_stop: Option<broadcast::Receiver<()>>,
) {
    // Quartet cap: acquire before doing any work. When 4 PTYs are live, further
    // sessions wait rather than spawn unbounded shells.
    let _permit = match pty_semaphore().acquire_owned().await {
        Ok(p) => p,
        Err(_) => return,
    };

    // Refuse a second head writer for the same task before spawning anything.
    let _head_owner = match head_task.as_deref() {
        Some(task) => match HeadOwner::acquire(task) {
            Some(owner) => Some(owner),
            None => {
                let mut socket = socket;
                let _ = socket
                    .send(Message::Close(Some(CloseFrame {
                        code: 1013,
                        reason: "This task is already open in another head terminal.".into(),
                    })))
                    .await;
                return;
            }
        },
        None => None,
    };

    let (mut ws_sender, mut ws_receiver) = socket.split();

    // Create PTY
    let pty_system = native_pty_system();
    let pair = match pty_system.openpty(PtySize {
        rows: 24,
        cols: 80,
        pixel_width: 0,
        pixel_height: 0,
    }) {
        Ok(pair) => pair,
        Err(e) => {
            tracing::error!("Failed to open PTY: {}", e);
            return;
        }
    };

    // Spawn shell. Without a launch command, a plain cmd prompt.
    // With a launch command, spawn the CLI tool as the DIRECT PTY child so
    // child.kill() terminates the agent process itself — the old `cmd /K`
    // wrapper left grandchildren (claude/codex/opencode) running after the
    // terminal closed (W2 audit: zombie agents).
    let mut cmd = CommandBuilder::new("cmd.exe");
    match &launch {
        Some(c) => {
            // The CLI is the direct child: `cmd /C <tool>`. (The session ends
            // when the tool exits — deliberate: the Quartet reopens on demand.)
            cmd.arg("/C");
            cmd.arg(c);
        }
        None => {
            cmd.arg("/K");
            cmd.arg("prompt $P$G");
        }
    }
    // Start the shell in the user's chosen working directory when provided.
    // A folder that is gone would leave a dead terminal: start in the default one instead.
    if let Some(dir) = cwd.as_ref().filter(|d| std::path::Path::new(d).is_dir()) {
        cmd.cwd(dir);
    };
    if let Some(id) = &panel {
        cmd.env("FLOW_PANEL", id);
        crate::gate::guard(&mut cmd);
    }

    let child = match pair.slave.spawn_command(cmd) {
        Ok(child) => child,
        Err(e) => {
            tracing::error!("Failed to spawn shell: {}", e);
            return;
        }
    };

    // Drop slave to avoid holding the PTY open
    drop(pair.slave);

    let mut reader = match pair.master.try_clone_reader() {
        Ok(reader) => reader,
        Err(e) => {
            tracing::error!("Failed to clone PTY reader: {}", e);
            return;
        }
    };

    let mut writer = match pair.master.take_writer() {
        Ok(writer) => writer,
        Err(e) => {
            tracing::error!("Failed to take PTY writer: {}", e);
            return;
        }
    };

    // Channel for PTY output → WebSocket
    let (tx, mut rx) = mpsc::channel::<Vec<u8>>(256);

    // Child-exit watcher. ConPTY does not EOF the reader when the tool exits
    // (the master is still open), so without this a finished `cmd /C tool`
    // left a dead panel that never said "[session ended]" and kept holding
    // one of the four Quartet PTY permits.
    // Kill the child if this handler is dropped without unwinding cleanly —
    // for example when the private listener is turned off while a head-mode
    // terminal is open. Dropping the sender lets this task kill the child.
    let (kill_tx, kill_rx) = tokio::sync::oneshot::channel::<()>();
    let mut killer = child.clone_killer();
    let kill_task = tokio::spawn(async move {
        let _ = kill_rx.await;
        let _ = killer.kill();
    });
    let (exit_tx, exit_rx) = tokio::sync::oneshot::channel::<()>();
    let mut child = child;
    let wait_handle = tokio::task::spawn_blocking(move || {
        let _ = child.wait();
        let _ = exit_tx.send(());
    });

    // Spawn reader thread (PTY read is blocking). Raw BYTES are forwarded —
    // the old `from_utf8_lossy` mangled codepage (chcp 437/850) output and
    // split UTF-8 multibyte sequences into U+FFFD garbage (W2 audit). The
    // frontend decodes with a streaming TextDecoder.
    let reader_handle = tokio::task::spawn_blocking(move || {
        let mut buf = [0u8; 16 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if tx.blocking_send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    });

    // Forward PTY output to WebSocket as binary frames. Under a flood the
    // reader produces thousands of small chunks per second; drain whatever is
    // already queued into ONE frame (capped) so the webview handles tens of
    // messages per second instead of thousands. Interactive echo is unaffected:
    // with nothing queued, a chunk is sent immediately.
    let mut output_task = tokio::spawn(async move {
        use futures::SinkExt;
        let mut exit_rx = exit_rx;
        let mut exited = false;
        loop {
            let next = if exited {
                // Child is gone: forward its last words, then hang up.
                tokio::time::timeout(EXIT_DRAIN, rx.recv())
                    .await
                    .unwrap_or_default()
            } else {
                tokio::select! {
                    v = rx.recv() => v,
                    _ = &mut exit_rx => { exited = true; continue; }
                }
            };
            let Some(mut frame) = next else { break };
            while frame.len() < MAX_WS_FRAME_BYTES {
                match rx.try_recv() {
                    Ok(more) => frame.extend_from_slice(&more),
                    Err(_) => break,
                }
            }
            if ws_sender.send(Message::Binary(frame)).await.is_err() {
                return;
            }
        }
        let _ = ws_sender.send(Message::Close(None)).await;
    });

    // Turning the private listener off, or a future expiry, wakes this.
    let stopped = async move {
        if let Some(mut stop) = head_stop {
            let _ = stop.recv().await;
        } else {
            std::future::pending::<()>().await;
        }
    };
    tokio::pin!(stopped);

    // Forward WebSocket input to PTY
    use futures::StreamExt;
    loop {
        let msg = tokio::select! {
            m = ws_receiver.next() => m,
            // Output side hung up (child exited, or the socket broke).
            _ = &mut output_task => break,
            _ = &mut stopped => break,
        };
        let Some(msg) = msg else { break };
        match msg {
            Ok(Message::Text(text)) => {
                if writer.write_all(text.as_bytes()).is_err() {
                    break;
                }
                let _ = writer.flush();
            }
            Ok(Message::Binary(data)) => {
                // Handle resize: first 4 bytes = rows(u16) + cols(u16)
                if data.len() >= 4 {
                    let rows = u16::from_be_bytes([data[0], data[1]]);
                    let cols = u16::from_be_bytes([data[2], data[3]]);
                    let _ = pair.master.resize(PtySize {
                        rows,
                        cols,
                        pixel_width: 0,
                        pixel_height: 0,
                    });
                }
            }
            Ok(Message::Close(_)) => break,
            Err(_) => break,
            _ => {}
        }
    }

    // Cleanup
    output_task.abort();
    reader_handle.abort();
    let _ = kill_tx.send(());
    let _ = kill_task.await;
    drop(wait_handle);
    if let Some(id) = &panel {
        crate::gate::sweep(Some(id));
    }
}
