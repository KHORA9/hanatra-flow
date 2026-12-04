//! Presenting is mandatory inside Flow: every terminal gets a `claude` launcher
//! first on its PATH, which starts the real Claude Code with the hooks of
//! `scripts/gate.mjs`. No Claude settings file is touched, and Claude started
//! outside Flow is not affected.

use crate::boardroom;
use portable_pty::CommandBuilder;
use serde_json::{json, Value};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use std::{env, fs, io};

const GATE: &str = include_str!("../../scripts/gate.mjs");
const PRESENT: &str = include_str!("../../scripts/present.mjs");

/// A Claude started by another Claude works for that one, which presents.
const LAUNCHER: &str = "@echo off\r\n\
if defined CLAUDECODE goto helper\r\n\
\"%FLOW_CLAUDE%\" --settings \"%~dp0gate.json\" %*\r\n\
exit /b %errorlevel%\r\n\
:helper\r\n\
\"%FLOW_CLAUDE%\" %*\r\n";

fn bin() -> PathBuf {
    boardroom::root().join("bin")
}

fn hooks(gate: &Path) -> Value {
    let command = format!("node \"{}\"", gate.to_string_lossy().replace('\\', "/"));
    let hook = |timeout: u32| json!([{ "hooks": [{ "type": "command", "command": command, "timeout": timeout }] }]);
    json!({ "hooks": {
        "SessionStart": hook(20),
        "PreToolUse": hook(20),
        "Stop": hook(60),
        "SessionEnd": hook(20),
    }})
}

fn write_files(bin: &Path) -> io::Result<()> {
    fs::create_dir_all(bin)?;
    // Replaced in one step: a running agent may be reading the old one.
    let put = |name: &str, text: &str| {
        let tmp = bin.join(format!("{name}.tmp"));
        fs::write(&tmp, text)?;
        fs::rename(tmp, bin.join(name))
    };
    put("present.mjs", PRESENT)?;
    put("gate.mjs", GATE)?;
    put("gate.json", &hooks(&bin.join("gate.mjs")).to_string())?;
    put("claude.cmd", LAUNCHER)
}

/// At start-up: write the launcher, and report what was cut off when Flow last closed.
pub fn install() {
    match write_files(&bin()) {
        Ok(()) => sweep(None),
        Err(e) => tracing::error!("Boardroom check could not be installed: {e}"),
    }
}

fn real_claude(path: &OsString) -> Option<PathBuf> {
    env::split_paths(path)
        // Any launcher of ours, however its folder is spelled: it would start itself for ever.
        .filter(|d| !d.join("gate.json").is_file())
        .flat_map(|d| ["claude.exe", "claude.cmd"].map(|n| d.join(n)))
        .find(|p| p.is_file())
}

/// Put the launcher in front of the real Claude Code for this terminal.
pub fn guard(cmd: &mut CommandBuilder) {
    // Flow may itself have been started by a Claude; its terminals are not helpers.
    for name in ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_ENTRYPOINT"] {
        cmd.env_remove(name);
    }
    let bin = bin();
    let path = cmd.get_env("PATH").map(OsString::from).or_else(|| env::var_os("PATH")).unwrap_or_default();
    let Some(claude) = real_claude(&path).filter(|_| bin.join("claude.cmd").is_file()) else { return };
    let dirs = std::iter::once(bin.clone()).chain(env::split_paths(&path).filter(|d| *d != bin));
    if let Ok(joined) = env::join_paths(dirs) {
        cmd.env("PATH", joined);
        cmd.env("FLOW_CLAUDE", claude);
    }
}

/// A terminal closed (or all did): changes nobody presented become slides.
pub fn sweep(panel: Option<&str>) {
    // Node starts a moment later; a terminal reopened by then is not meant.
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let mut cmd = std::process::Command::new("node");
    cmd.arg(bin().join("gate.mjs")).arg("sweep").arg(now.to_string()).args(panel);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // no console window
    }
    if let Err(e) = cmd.spawn() {
        tracing::warn!("Boardroom sweep did not start: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_launcher_never_finds_itself() {
        let root = env::temp_dir().join(format!("flow-gate-{}", std::process::id()));
        let (own, real) = (root.join("bin"), root.join("real"));
        write_files(&own).unwrap();
        fs::create_dir_all(&real).unwrap();
        let path = env::join_paths([&own, &real]).unwrap();
        assert_eq!(real_claude(&path), None);
        fs::write(real.join("claude.exe"), "").unwrap();
        assert_eq!(real_claude(&path), Some(real.join("claude.exe")));
        let hooks: Value = serde_json::from_slice(&fs::read(own.join("gate.json")).unwrap()).unwrap();
        assert!(hooks["hooks"]["Stop"][0]["hooks"][0]["command"].as_str().unwrap().contains("gate.mjs"));
        fs::remove_dir_all(root).unwrap();
    }
}
