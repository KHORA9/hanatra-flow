//! Tells the main webview whether Flow is the window the operator is in.
//!
//! `document.hasFocus()` and Tauri's focus events are not usable for this in a
//! transparent window with child webviews: measured 2026-12-04, hasFocus()
//! stayed true with another app in front and no blur event fired. Windows'
//! own foreground window is the truth, and it also counts embedded webviews
//! (same top-level window) as "in Flow".

use tauri::{AppHandle, Emitter, Manager};

pub const EVENT: &str = "flow-foreground";
const POLL: std::time::Duration = std::time::Duration::from_millis(500);

#[cfg(windows)]
#[link(name = "user32")]
extern "system" {
    fn GetForegroundWindow() -> isize;
    fn IsIconic(hwnd: isize) -> i32;
}

#[cfg(windows)]
fn in_front(hwnd: isize) -> bool {
    // SAFETY: both calls take/return plain handles and tolerate stale ones.
    unsafe { GetForegroundWindow() == hwnd && IsIconic(hwnd) == 0 }
}

/// Poll and emit on change only.
#[cfg(windows)]
pub fn watch(app: &AppHandle) {
    let Some(hwnd) = app
        .get_window("main")
        .and_then(|w| w.hwnd().ok())
        .map(|h| h.0 as isize)
    else {
        tracing::warn!("foreground watch: no main window handle");
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut last = None;
        loop {
            let now = in_front(hwnd);
            if last != Some(now) {
                last = Some(now);
                let _ = app.emit_to("main", EVENT, now);
            }
            tokio::time::sleep(POLL).await;
        }
    });
}

#[cfg(not(windows))]
pub fn watch(_app: &AppHandle) {}
