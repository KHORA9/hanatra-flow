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
fn parse_web_url(url: &str) -> Result<tauri::Url, String> {
    let parsed = url
        .parse::<tauri::Url>()
        .map_err(|e| format!("invalid url: {e}"))?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed),
        other => Err(format!("blocked url scheme: {other}")),
    }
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
    tracing::info!(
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
#[tauri::command]
pub fn cmd_which(bin: String) -> Result<Option<String>, String> {
    let token = bin.trim();
    if token.is_empty() {
        return Ok(None);
    }
    // Reject path separators / injection — probe is for bare command names.
    if token.contains(['/', '\\', '|', '&', ';', '>', '<']) {
        return Ok(None);
    }
    let output = std::process::Command::new("where.exe")
        .arg(token)
        .output()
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
