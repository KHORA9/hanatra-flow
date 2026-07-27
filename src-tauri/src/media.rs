use tauri::{AppHandle, Manager};

// The atmosphere layer plays a video the operator picks from anywhere on disk,
// which used to be served by an `assetProtocol.scope` of `**` — read access to
// every file on the machine for anything running in the webview.
//
// Instead the config ships a narrow default scope and the picked file is granted
// at runtime, one path at a time. Grants are not persisted, so the frontend
// re-requests on every launch for the remembered path.

/// Container/extension allow-list for atmosphere media.
const ALLOWED_MEDIA_EXTENSIONS: &[&str] = &["mp4", "webm", "mkv", "mov", "m4v", "ogv"];

pub fn is_allowed_media_path(path: &str) -> bool {
    std::path::Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| ALLOWED_MEDIA_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

/// Grant the asset protocol read access to one media file for this session.
#[tauri::command]
pub fn cmd_allow_media_file(app: AppHandle, path: String) -> Result<(), String> {
    if !is_allowed_media_path(&path) {
        return Err("unsupported media type".to_string());
    }

    let file = std::path::PathBuf::from(&path);
    if !file.is_file() {
        return Err("file not found".to_string());
    }

    app.asset_protocol_scope()
        .allow_file(&file)
        .map_err(|e| e.to_string())?;

    tracing::debug!("[media] asset scope granted for {}", path);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::is_allowed_media_path;

    #[test]
    fn accepts_video_containers() {
        assert!(is_allowed_media_path(r"D:\videos\atmosphere.mp4"));
        assert!(is_allowed_media_path(r"D:\videos\Atmosphere.MP4"));
        assert!(is_allowed_media_path("/home/op/clip.webm"));
    }

    #[test]
    fn rejects_everything_else() {
        assert!(!is_allowed_media_path(r"C:\Users\op\.ssh\id_ed25519"));
        assert!(!is_allowed_media_path(r"D:\notes\secrets.md"));
        assert!(!is_allowed_media_path(r"C:\Windows\System32\cmd.exe"));
        assert!(!is_allowed_media_path("no-extension"));
    }
}
