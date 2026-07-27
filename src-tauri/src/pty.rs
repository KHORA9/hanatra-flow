use axum::{
    extract::ws::{Message, WebSocket, WebSocketUpgrade},
    extract::Query,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use tokio::sync::mpsc;

/// WebSocket upgrade handler for terminal PTY sessions.
/// An optional `?cmd=` query launches a CLI tool (e.g. `claude`, `opencode`)
/// inside the shell so scattered agents open ready-to-use, not as a bare prompt.
/// An optional `?cwd=` query sets the shell's starting working directory so
/// terminals open in the user's project instead of the process default.
///
/// This endpoint hands out a real shell, and WebSocket upgrades are exempt from
/// CORS — a page in any browser could otherwise open it. Browsers do send a
/// truthful `Origin` on upgrades, so the allow-list closes that path.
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
    ws.on_upgrade(move |socket| handle_terminal_socket(socket, launch, cwd))
}

async fn handle_terminal_socket(socket: WebSocket, launch: Option<String>, cwd: Option<String>) {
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

    // Spawn shell. When a launch command is supplied, set the prompt and then
    // run the requested CLI tool in the same session via `cmd /K`.
    let mut cmd = CommandBuilder::new("cmd.exe");
    cmd.arg("/K");
    match &launch {
        Some(c) => cmd.arg(format!("prompt $P$G & {}", c)),
        None => cmd.arg("prompt $P$G"),
    }
    // Start the shell in the user's chosen working directory when provided.
    if let Some(dir) = &cwd {
        cmd.cwd(dir);
    };

    let mut child = match pair.slave.spawn_command(cmd) {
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
    let (tx, mut rx) = mpsc::channel::<String>(256);

    // Spawn reader thread (PTY read is blocking)
    let reader_handle = tokio::task::spawn_blocking(move || {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let text = String::from_utf8_lossy(&buf[..n]).to_string();
                    if tx.blocking_send(text).is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    });

    // Forward PTY output to WebSocket
    let output_task = tokio::spawn(async move {
        use futures::SinkExt;
        while let Some(text) = rx.recv().await {
            if ws_sender.send(Message::Text(text)).await.is_err() {
                break;
            }
        }
    });

    // Forward WebSocket input to PTY
    use futures::StreamExt;
    while let Some(msg) = ws_receiver.next().await {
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
    let _ = child.kill();
}
