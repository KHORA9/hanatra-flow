//! Presenting is mandatory inside Flow. Every terminal gets Flow's launchers
//! first on its PATH (see `scripts/gate.mjs` for what each one checks):
//!
//! - `claude`   starts the real Claude Code with the hooks in gate.json
//! - `opencode` starts the real opencode with the flow-opencode.js plugin
//! - `freebuff` notes the session first: it has no hooks, so Flow watches it
//! - `agy`      Antigravity's terminal program; its hooks live in Antigravity's
//!              shared hooks file (`~/.gemini/config/hooks.json`), added once
//!              with the director's word
//!
//! No tool's own settings file is touched by Flow, and tools started outside
//! Flow are not affected (Antigravity outside Flow is never held back).

use crate::boardroom;
use portable_pty::CommandBuilder;
use serde_json::{json, Value};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use std::{env, fs, io};

const GATE: &str = include_str!("../../scripts/gate.mjs");
const PRESENT: &str = include_str!("../../scripts/present.mjs");
const OPENCODE_PLUGIN: &str = include_str!("../../scripts/flow-opencode.js");

/// The tools Flow starts through a launcher: command, the files to look for on
/// PATH, and what the launcher does before handing over.
struct Tool {
    name: &'static str,
    files: &'static [&'static str],
    before: &'static str,
    args: &'static str,
    after: &'static str,
}

const TOOLS: &[Tool] = &[
    Tool {
        name: "claude",
        files: &["claude.exe", "claude.cmd"],
        // A Claude started by another Claude works for that one, which presents.
        // (A jump, not a bracketed block: a ")" in the arguments would end the block.)
        before: "if defined CLAUDECODE goto helper\r\n",
        args: "--settings \"%~dp0gate.json\" ",
        after: ":helper\r\n\"%FLOW_REAL_CLAUDE%\" %*\r\n",
    },
    Tool {
        name: "opencode",
        files: &["opencode.exe", "opencode.cmd"],
        before: "set \"OPENCODE_CONFIG=%~dp0opencode.json\"\r\n",
        args: "",
        after: "",
    },
    Tool {
        name: "freebuff",
        files: &["freebuff.cmd", "freebuff.exe"],
        before: "node \"%~dp0gate.mjs\" watch Freebuff\r\n",
        args: "",
        after: "",
    },
    Tool { name: "agy", files: &["agy.exe"], before: "", args: "", after: "" },
];

fn var(tool: &Tool) -> String {
    format!("FLOW_REAL_{}", tool.name.to_ascii_uppercase())
}

fn launcher(tool: &Tool) -> String {
    let v = var(tool);
    format!(
        "@echo off\r\n\
         if not defined {v} (echo {name} is not installed on this computer. & exit /b 9009)\r\n\
         {before}\"%{v}%\" {args}%*\r\n\
         exit /b %errorlevel%\r\n\
         {after}",
        name = tool.name,
        before = tool.before,
        args = tool.args,
        after = tool.after,
    )
}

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

fn opencode_config(bin: &Path) -> Value {
    let file = |n: &str| bin.join(n).to_string_lossy().replace('\\', "/");
    json!({
        "$schema": "https://opencode.ai/config.json",
        "plugin": [format!("file:///{}", file("flow-opencode.js"))],
        "instructions": [file("opencode-rule.md")],
    })
}

fn opencode_rule(bin: &Path) -> String {
    let tool = bin.join("present.mjs").to_string_lossy().replace('\\', "/");
    format!(
        "# Inside HANATRA Flow\n\n\
         Rule from the director: when you change one of the current projects (list: `node \"{tool}\" projects`), \
         you present it in the Boardroom before you finish, and decisions only they can make go there too. \
         Flow checks this each time you stop.\n\n\
         Format and rules: `node \"{tool}\" help`. Hand in with `node \"{tool}\" <slide.json> --no-wait`: \
         the director's answer arrives later as a message from Flow in this session.\n"
    )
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
    put("flow-opencode.js", OPENCODE_PLUGIN)?;
    put("gate.json", &hooks(&bin.join("gate.mjs")).to_string())?;
    put("opencode.json", &opencode_config(bin).to_string())?;
    put("opencode-rule.md", &opencode_rule(bin))?;
    for tool in TOOLS {
        put(&format!("{}.cmd", tool.name), &launcher(tool))?;
    }
    Ok(())
}

/// At start-up: write the launchers, and report what was cut off when Flow last closed.
pub fn install() {
    match write_files(&bin()) {
        Ok(()) => sweep(None),
        Err(e) => tracing::error!("Boardroom check could not be installed: {e}"),
    }
}

/// The real program behind a launcher.
fn real(tool: &Tool, path: &OsString) -> Option<PathBuf> {
    let on_path = env::split_paths(path)
        // Any launcher of ours, however its folder is spelled: it would start itself for ever.
        .filter(|d| !d.join("gate.json").is_file())
        .flat_map(|d| tool.files.iter().map(move |n| d.join(n)))
        .find(|p| p.is_file());
    // Antigravity's terminal program is installed off the PATH.
    on_path.or_else(|| {
        (tool.name == "agy")
            .then(|| dirs::home_dir().map(|h| h.join(".gemini").join("bin").join("agy.exe")))
            .flatten()
            .filter(|p| p.is_file())
    })
}

/// Put the launchers in front of the real tools for this terminal.
pub fn guard(cmd: &mut CommandBuilder) {
    // Flow may itself have been started by a Claude; its terminals are not helpers.
    for name in ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_ENTRYPOINT"] {
        cmd.env_remove(name);
    }
    let bin = bin();
    if !bin.join("gate.json").is_file() {
        return;
    }
    let path = cmd.get_env("PATH").map(OsString::from).or_else(|| env::var_os("PATH")).unwrap_or_default();
    for tool in TOOLS {
        if let Some(found) = real(tool, &path) {
            cmd.env(var(tool), found);
        }
    }
    let dirs = std::iter::once(bin.clone()).chain(env::split_paths(&path).filter(|d| *d != bin));
    if let Ok(joined) = env::join_paths(dirs) {
        cmd.env("PATH", joined);
    }
}

fn node(args: &[&str]) {
    let mut cmd = std::process::Command::new("node");
    cmd.arg(bin().join("gate.mjs")).args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // no console window
    }
    if let Err(e) = cmd.spawn() {
        tracing::warn!("Boardroom check did not start: {e}");
    }
}

/// A terminal closed (or all did): changes nobody presented become slides.
pub fn sweep(panel: Option<&str>) {
    // Node starts a moment later; a terminal reopened by then is not meant.
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0).to_string();
    let mut args = vec!["sweep", now.as_str()];
    args.extend(panel);
    node(&args);
}

/// A terminal came to rest: a tool without hooks may have left a change unpresented.
#[tauri::command]
pub async fn cmd_boardroom_check(panel: String) {
    if !panel.is_empty() && panel.len() <= 64 && panel.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        node(&["check", &panel]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_launchers_never_find_themselves() {
        let root = env::temp_dir().join(format!("flow-gate-{}", std::process::id()));
        let (own, real_dir) = (root.join("bin"), root.join("real"));
        write_files(&own).unwrap();
        fs::create_dir_all(&real_dir).unwrap();
        let path = env::join_paths([&own, &real_dir]).unwrap();
        let claude = &TOOLS[0];
        assert_eq!(real(claude, &path), None);
        fs::write(real_dir.join("claude.exe"), "").unwrap();
        assert_eq!(real(claude, &path), Some(real_dir.join("claude.exe")));
        for tool in TOOLS {
            let text = fs::read_to_string(own.join(format!("{}.cmd", tool.name))).unwrap();
            assert!(text.contains(&format!("%{}%", var(tool))), "{}", tool.name);
        }
        let hooks: Value = serde_json::from_slice(&fs::read(own.join("gate.json")).unwrap()).unwrap();
        assert!(hooks["hooks"]["Stop"][0]["hooks"][0]["command"].as_str().unwrap().contains("gate.mjs"));
        let oc: Value = serde_json::from_slice(&fs::read(own.join("opencode.json")).unwrap()).unwrap();
        assert!(oc["plugin"][0].as_str().unwrap().starts_with("file:///"));
        fs::remove_dir_all(root).unwrap();
    }
}
