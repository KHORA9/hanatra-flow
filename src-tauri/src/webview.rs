use tauri::webview::WebviewBuilder;
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Position, Rect, Size, WebviewUrl,
};

// Native child webviews power the embedded web apps (chat.z.ai, Qwen, DeepSeek,
// YouTube, docs). They load real browser sessions, unlike an <iframe> which the
// providers block with X-Frame-Options / CSP frame-ancestors.
//
// Bounds are PHYSICAL pixels. The React side multiplies getBoundingClientRect
// (CSS px) by window.devicePixelRatio before invoking. This matters on Windows
// where WebView2 can report devicePixelRatio=2 while tauri Window::scale_factor
// still returns 1 — passing CSS px as LogicalPosition then makes the child
// HWND half the size of its panel (the "tiny website window" bug).
//
// Updates use atomic set_bounds (not separate set_position + set_size) so the
// WebView2 controller and child HWND stay in sync.

/// Child webviews exist to embed web apps. Any other scheme — `file:`, `data:`,
/// `javascript:`, a custom protocol — would let a panel URL reach local files or
/// the app's own privileged origin, so only http(s) is accepted.
///
/// P3-C: additionally a HOST allow-list. The built-in web tools are a closed set
/// (chat.z.ai, Qwen, DeepSeek, YouTube, Google); the address bar may navigate to
/// any host only after the operator chooses to — but a script in a child webview
/// (or a stray panel URL) must not be able to point a child at an arbitrary host.
/// The allow-list below is the app's own catalog; the operator's custom web tools
/// are added by the frontend via `cmd_webview_allow_host` before open.
static ALLOWED_HOSTS: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> =
    std::sync::OnceLock::new();

pub fn allowed_hosts() -> &'static std::sync::Mutex<std::collections::HashSet<String>> {
    ALLOWED_HOSTS.get_or_init(|| {
        let mut s = std::collections::HashSet::new();
        // Built-in web/research tools (mirror of src/lib/builtin-tools.ts +
        // ResearchPanel's quick links).
        for host in [
            "chat.z.ai",
            "chat.qwen.ai",
            "qwen.ai",
            "chat.deepseek.com",
            "platform.deepseek.com",
            "youtube.com",
            "www.youtube.com",
            "google.com",
            "www.google.com",
            "docs.rs",
            "v2.tauri.app",
        ] {
            s.insert(host.to_string());
        }
        std::sync::Mutex::new(s)
    })
}

/// Add a host to the child-webview allow-list (operator's custom web tools).
/// Only the MAIN webview may call this — a script in a child embed must not
/// be able to grant itself arbitrary hosts (W2 audit: privilege escalation).
#[tauri::command]
pub fn cmd_webview_allow_host(
    app: AppHandle,
    window: tauri::WebviewWindow,
    host: String,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("only the main webview may allow hosts".to_string());
    }
    let _ = app;
    let host = host.trim().to_ascii_lowercase();
    if host.is_empty() || host.contains('/') || host.contains(' ') {
        return Err("invalid host".to_string());
    }
    allowed_hosts().lock().unwrap().insert(host);
    Ok(())
}

fn parse_web_url(url: &str) -> Result<tauri::Url, String> {
    let parsed = url
        .parse::<tauri::Url>()
        .map_err(|e| format!("invalid url: {e}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        other => return Err(format!("blocked url scheme: {other}")),
    }
    // P3-C host allow-list.
    if let Some(host) = parsed.host_str() {
        if !allowed_hosts().lock().unwrap().contains(&host.to_ascii_lowercase()) {
            return Err(format!("blocked url host: {host}"));
        }
    }
    Ok(parsed)
}

fn physical_rect(x: f64, y: f64, width: f64, height: f64) -> Rect {
    Rect {
        position: Position::Physical(PhysicalPosition::new(x.round() as i32, y.round() as i32)),
        size: Size::Physical(PhysicalSize::new(
            width.round().max(0.0) as u32,
            height.round().max(0.0) as u32,
        )),
    }
}

fn apply_bounds(
    wv: &tauri::Webview,
    label: &str,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    scale: f64,
) -> Result<(), String> {
    wv.set_bounds(physical_rect(x, y, width, height))
        .map_err(|e| e.to_string())?;
    // debug!: this runs on the hot path (up to 60Hz during a settle chase /
    // window resize); info! wrote an unbounded append-only log to disk on
    // every bounds push (W2 audit).
    tracing::debug!(
        "[wv] SET_BOUNDS {} phys=({},{},{},{}) scale={} actual_pos={:?} actual_size={:?}",
        label,
        x,
        y,
        width,
        height,
        scale,
        wv.position(),
        wv.size()
    );
    Ok(())
}

/// Create (or reposition, if it already exists) a child webview at the given
/// physical-pixel bounds, loading an external URL.
#[tauri::command]
pub async fn cmd_webview_open(
    app: AppHandle,
    label: String,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let scale = app
        .get_window("main")
        .and_then(|w| w.scale_factor().ok())
        .unwrap_or(1.0);

    // A restored panel remounts with the same label — just reposition it.
    if let Some(existing) = app.get_webview(&label) {
        apply_bounds(&existing, &label, x, y, width, height, scale)?;
        tracing::info!(
            "[wv] OPEN(reposition) {} phys=({},{},{},{}) scale={}",
            label, x, y, width, height, scale
        );
        return Ok(());
    }

    let window = app
        .get_window("main")
        .ok_or_else(|| "main window not found".to_string())?;

    let parsed = parse_web_url(&url)?;

    let builder = WebviewBuilder::new(label.clone(), WebviewUrl::External(parsed));

    let wv = window
        .add_child(
            builder,
            PhysicalPosition::new(x.round() as i32, y.round() as i32),
            PhysicalSize::new(width.round().max(1.0) as u32, height.round().max(1.0) as u32),
        )
        .map_err(|e| e.to_string())?;

    // Re-apply via set_bounds so WebView2 controller + HWND stay in sync
    // (add_child alone can leave the controller at parent-fill on Windows).
    apply_bounds(&wv, &label, x, y, width, height, scale)?;

    tracing::info!(
        "[wv] OPEN(create) {} phys=({},{},{},{}) scale={} actual_pos={:?} actual_size={:?}",
        label,
        x,
        y,
        width,
        height,
        scale,
        wv.position(),
        wv.size()
    );

    Ok(())
}

/// Move/resize an existing child webview to follow its panel (physical px).
#[tauri::command]
pub async fn cmd_webview_set_bounds(
    app: AppHandle,
    label: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let scale = app
        .get_window("main")
        .and_then(|w| w.scale_factor().ok())
        .unwrap_or(1.0);
    if let Some(wv) = app.get_webview(&label) {
        apply_bounds(&wv, &label, x, y, width, height, scale)?;
    }
    Ok(())
}

/// Navigate an existing child webview to a new URL (address bar / quick links).
/// P3-C: re-validate the HOST here too — the allow-list checked at open must
/// not be bypassable by a redirect or an address-bar navigation to an
/// arbitrary host.
#[tauri::command]
pub async fn cmd_webview_navigate(
    app: AppHandle,
    label: String,
    url: String,
) -> Result<(), String> {
    let parsed = parse_web_url(&url)?;
    if let Some(wv) = app.get_webview(&label) {
        wv.navigate(parsed).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Tear down a child webview when its panel closes or minimizes.
#[tauri::command]
pub async fn cmd_webview_close(app: AppHandle, label: String) -> Result<(), String> {
    if let Some(wv) = app.get_webview(&label) {
        wv.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Focus a child webview so typing lands in that embed (tiled / non-obscured).
#[tauri::command]
pub async fn cmd_webview_focus(app: AppHandle, label: String) -> Result<(), String> {
    if let Some(wv) = app.get_webview(&label) {
        wv.set_focus().map_err(|e| e.to_string())?;
        tracing::info!("[wv] FOCUS {}", label);
    }
    Ok(())
}

/// Resolve a binary on PATH via `where.exe` (Windows). Soft probe for Settings UI.
///
/// Async: a sync command runs on the main webview's IPC thread and BLOCKS the
/// whole UI for the spawn duration — first Settings open used to freeze for
/// seconds while 8 serial `where.exe` spawns ran under cold PATH/Defender
/// scans. Async runs the spawn on the Tokio runtime, off the UI thread.
#[tauri::command]
pub async fn cmd_which(bin: String) -> Result<Option<String>, String> {
    let token = bin.trim();
    if token.is_empty() {
        return Ok(None);
    }
    // Reject path separators / injection — probe is for bare command names.
    if token.contains(['/', '\\', '|', '&', ';', '>', '<']) {
        return Ok(None);
    }
    let output = tokio::process::Command::new("where.exe")
        .arg(token)
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Ok(None);
    }
    let text = String::from_utf8_lossy(&output.stdout);
    Ok(text
        .lines()
        .next()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The probe only accepts bare command names — no path separators or
    /// shell metacharacters (injection guard on the async path).
    /// Runs on every platform: the guard itself is platform-independent
    /// (the `where.exe` spawn only happens for accepted tokens).
    #[tokio::test]
    async fn cmd_which_rejects_injection_and_empty() {
        let bad = [
            "",
            "  ",
            "C:\\Windows\\System32\\cmd.exe",
            "claude;rm -rf /",
            "claude|whoami",
            "code & calc",
            "a>b",
            "x<y",
        ];
        for input in bad {
            let result = cmd_which(input.to_string()).await;
            assert_eq!(result, Ok(None), "input {input:?} must be rejected");
        }
    }

    /// Valid bare command names are probed against `where.exe`.
    /// `where.exe` is Windows-only, so the resolve path is exercised only
    /// there; the missing-binary case is a no-op on other platforms.
    #[cfg(windows)]
    #[tokio::test]
    async fn cmd_which_resolves_bare_binaries() {
        let found = cmd_which("cmd.exe".to_string()).await;
        assert!(matches!(found, Ok(Some(_))), "cmd.exe must resolve on Windows: {found:?}");

        let missing = cmd_which("definitely-not-a-real-binary-xyz".to_string()).await;
        assert_eq!(missing, Ok(None), "missing binary must be None");
    }
}
