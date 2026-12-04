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
    fn GetAncestor(hwnd: isize, flags: u32) -> isize;
    fn IsIconic(hwnd: isize) -> i32;
}

/// Owner chain root, so Flow's own file dialogs count as Flow.
#[cfg(windows)]
const GA_ROOTOWNER: u32 = 3;

#[cfg(windows)]
fn in_front(hwnd: isize) -> bool {
    // SAFETY: both calls take/return plain handles and tolerate stale ones.
    unsafe { GetAncestor(GetForegroundWindow(), GA_ROOTOWNER) == hwnd && IsIconic(hwnd) == 0 }
}

/// Repeat the current state this often (in polls): the page may load, or
/// reload, after the last change was sent.
const REPEAT_EVERY: u32 = 10;

/// Poll; emit on change, plus the slow repeat above.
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
        let mut polls: u32 = 0;
        loop {
            let now = in_front(hwnd);
            polls = polls.wrapping_add(1);
            if last != Some(now) || polls % REPEAT_EVERY == 0 {
                last = Some(now);
                let _ = app.emit_to("main", EVENT, now);
            }
            tokio::time::sleep(POLL).await;
        }
    });
}

#[cfg(not(windows))]
pub fn watch(_app: &AppHandle) {}
