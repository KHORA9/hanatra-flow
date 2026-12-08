//! The Boardroom: agents hand in slides as folders on disk, the director
//! answers in Flow. `scripts/present.mjs` is the agent's side and documents the
//! protocol. The one rule that matters: an answer is delivered by RENAMING
//! answer.json to received.json, and undone by renaming it away. A rename has a
//! single winner, so an answer can never be both undone and delivered.

use serde::Deserialize;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// The agent's waiter touches `alive` every second.
const LISTENING_WITHIN: Duration = Duration::from_secs(4);
/// Delivered slides stay available for looking back, then go.
const KEEP_DELIVERED: Duration = Duration::from_secs(30 * 24 * 3600);
const MAX_HISTORY: usize = 30;
/// The director's rule: never more than three projects on stage.
const MAX_PROJECTS: usize = 3;
const MAX_ANSWER_CHARS: usize = 400;
const MAX_PICTURE_BYTES: u64 = 15 * 1024 * 1024;

pub fn root() -> PathBuf {
    if let Some(dir) = std::env::var_os("FLOW_BOARDROOM_DIR") {
        return PathBuf::from(dir);
    }
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("hanatra-flow")
        .join("boardroom")
}

/// Slide ids become folder names, so nothing that could leave the folder passes.
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn valid_picture(name: &str) -> bool {
    let Some((stem, ext)) = name.split_once('.') else { return false };
    matches!(stem, "picture" | "before" | "option-0" | "option-1" | "option-2")
        && matches!(ext, "png" | "jpg" | "jpeg" | "webp")
}

fn slide_dir(root: &Path, id: &str) -> Result<PathBuf, String> {
    let dir = root.join(id);
    if !valid_id(id) || !dir.join("slide.json").is_file() {
        return Err("This slide is no longer there.".into());
    }
    Ok(dir)
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

fn age(path: &Path) -> Option<Duration> {
    SystemTime::now().duration_since(fs::metadata(path).ok()?.modified().ok()?).ok()
}

/// "ZERO-MERIDIAN" and "Zero Meridian" are the same project. present.mjs does the same.
pub(crate) fn project_key(name: &str) -> String {
    name.chars().filter(char::is_ascii_alphanumeric).map(|c| c.to_ascii_lowercase()).collect()
}

/// Projects that may present; None when no list was set.
fn active_projects(root: &Path) -> Option<Vec<String>> {
    let list = read_json(&root.join("projects.json"))?;
    Some(list.as_array()?.iter().take(MAX_PROJECTS).filter_map(|p| p["name"].as_str().map(project_key)).collect())
}

pub(crate) fn list(root: &Path) -> Vec<Value> {
    let active = active_projects(root);
    let mut ids: Vec<String> = fs::read_dir(root)
        .map(|d| d.flatten().filter_map(|e| e.file_name().into_string().ok()).filter(|n| valid_id(n)).collect())
        .unwrap_or_default();
    // Ids start with the creation time: newest first, so history is cut at the old end.
    ids.sort_unstable_by(|a, b| b.cmp(a));
    let mut history = 0;
    let mut out = Vec::new();
    for id in ids {
        let dir = root.join(&id);
        let received_path = dir.join("received.json");
        let received = received_path.is_file();
        if received {
            if age(&received_path).is_some_and(|a| a > KEEP_DELIVERED) {
                let _ = fs::remove_dir_all(&dir);
                continue;
            }
            history += 1;
            if history > MAX_HISTORY {
                continue;
            }
        }
        let Some(slide) = read_json(&dir.join("slide.json")) else { continue };
        let answer = read_json(&if received { received_path } else { dir.join("answer.json") });
        // A project that left the list waits unseen; its earlier answers stay readable.
        let on_stage = active.as_ref().map_or(true, |a| a.contains(&project_key(slide["project"].as_str().unwrap_or(""))));
        if answer.is_none() && !on_stage {
            continue;
        }
        out.push(json!({
            "id": id,
            "slide": slide,
            "answer": answer,
            "received": received,
            "listening": age(&dir.join("alive")).is_some_and(|a| a < LISTENING_WITHIN),
        }));
    }
    out
}

#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Verdict {
    Accept,
    Rework,
    Choose,
}

pub(crate) fn answer(root: &Path, id: &str, verdict: Verdict, text: &str) -> Result<(), String> {
    let dir = slide_dir(root, id)?;
    if dir.join("answer.json").exists() || dir.join("received.json").exists() {
        return Err("This slide already has an answer.".into());
    }
    // One line: the agent quotes it back, and it must not look like anything else.
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let slide = read_json(&dir.join("slide.json")).ok_or("This slide can't be read.")?;
    let decision = slide["kind"] == "decision";
    let name = match verdict {
        Verdict::Accept if !decision => "accept",
        Verdict::Rework if !text.is_empty() && text.chars().count() <= MAX_ANSWER_CHARS => "rework",
        Verdict::Choose
            if decision
                && slide["options"].as_array().is_some_and(|o| o.iter().any(|x| x["name"] == text.as_str())) =>
        {
            "choose"
        }
        _ => return Err("That answer doesn't fit this slide.".into()),
    };
    let at = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    let tmp = dir.join("answer.tmp");
    fs::write(&tmp, json!({ "verdict": name, "text": text, "at": at }).to_string())
        .and_then(|_| fs::rename(&tmp, dir.join("answer.json")))
        .map_err(|e| format!("Your answer could not be saved: {e}"))
}

/// True when the answer was taken back, false when the agent already has it.
fn undo(root: &Path, id: &str) -> Result<bool, String> {
    let dir = slide_dir(root, id)?;
    Ok(fs::rename(dir.join("answer.json"), dir.join("undone.json")).is_ok())
}

pub(crate) fn picture(root: &Path, id: &str, name: &str) -> Result<Vec<u8>, String> {
    if !valid_picture(name) {
        return Err("not a slide picture".into());
    }
    let path = slide_dir(root, id)?.join(name);
    if fs::metadata(&path).map_err(|e| e.to_string())?.len() > MAX_PICTURE_BYTES {
        return Err("picture too large".into());
    }
    fs::read(path).map_err(|e| e.to_string())
}

/// The current projects with their folders, for the opening slide.
/// The current projects as (name, folder), three at most.
pub(crate) fn project_list(root: &Path) -> Vec<(String, String)> {
    projects(root)
        .iter()
        .filter_map(|p| Some((p["name"].as_str()?.to_owned(), p["folder"].as_str()?.to_owned())))
        .collect()
}

fn projects(root: &Path) -> Vec<Value> {
    let list = read_json(&root.join("projects.json")).and_then(|v| v.as_array().cloned()).unwrap_or_default();
    list.into_iter()
        .filter(|p| p["name"].is_string() && p["folder"].is_string())
        .take(MAX_PROJECTS)
        .map(|p| json!({ "name": p["name"], "folder": p["folder"] }))
        .collect()
}

#[tauri::command]
pub async fn cmd_boardroom_projects() -> Vec<Value> {
    projects(&root())
}

#[tauri::command]
pub async fn cmd_boardroom_list() -> Vec<Value> {
    list(&root())
}

#[tauri::command]
pub async fn cmd_boardroom_answer(id: String, verdict: Verdict, text: String) -> Result<(), String> {
    answer(&root(), &id, verdict, &text)
}

#[tauri::command]
pub async fn cmd_boardroom_undo(id: String) -> Result<bool, String> {
    undo(&root(), &id)
}

#[tauri::command]
pub async fn cmd_boardroom_picture(id: String, name: String) -> Result<tauri::ipc::Response, String> {
    picture(&root(), &id, &name).map(tauri::ipc::Response::new)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn room(kind: &str) -> (PathBuf, &'static str) {
        let root = std::env::temp_dir().join(format!("flow-boardroom-{}", uuid::Uuid::new_v4().simple()));
        let id = "1-tenant-abcd";
        fs::create_dir_all(root.join(id)).unwrap();
        let slide = json!({ "project": "TENANT", "kind": kind, "title": "t", "options": [{ "name": "Black Wells" }] });
        fs::write(root.join(id).join("slide.json"), slide.to_string()).unwrap();
        (root, id)
    }

    #[test]
    fn ids_and_pictures_cannot_leave_the_folder() {
        for bad in ["", "..", "../x", "a/b", "a\\b", "C:", "A", ".tmp-1"] {
            assert!(!valid_id(bad), "{bad}");
        }
        for bad in ["slide.json", "../picture.png", "picture.png/..", "picture.exe", "picture", "option-9.png"] {
            assert!(!valid_picture(bad), "{bad}");
        }
        assert!(valid_id("1796412093609-hanatra-flow-bpvy") && valid_picture("option-2.webp"));
    }

    #[test]
    fn answer_undo_and_second_answer() {
        let (root, id) = room("done");
        answer(&root, id, Verdict::Rework, " slower \n Warden ").unwrap();
        assert_eq!(list(&root)[0]["answer"]["text"], "slower Warden");
        assert!(answer(&root, id, Verdict::Accept, "").is_err());
        assert!(undo(&root, id).unwrap());
        assert!(list(&root)[0]["answer"].is_null());
        answer(&root, id, Verdict::Accept, "").unwrap();
        // The agent claims it: too late to undo.
        fs::rename(root.join(id).join("answer.json"), root.join(id).join("received.json")).unwrap();
        assert!(!undo(&root, id).unwrap());
        assert_eq!(list(&root)[0]["received"], true);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn answers_must_fit_the_slide() {
        let (root, id) = room("decision");
        assert!(answer(&root, id, Verdict::Accept, "").is_err());
        assert!(answer(&root, id, Verdict::Choose, "Not on the slide").is_err());
        assert!(answer(&root, id, Verdict::Rework, "  ").is_err());
        answer(&root, id, Verdict::Choose, "Black Wells").unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn projects_come_with_their_folders_three_at_most() {
        let (root, _) = room("done");
        fs::write(
            root.join("projects.json"),
            r#"[{"name":"A","folder":"D:/a"},{"name":"B"},{"name":"C","folder":"D:/c"},{"name":"D","folder":"D:/d"},{"name":"E","folder":"D:/e"}]"#,
        )
        .unwrap();
        let names: Vec<_> = projects(&root).iter().map(|p| p["name"].as_str().unwrap().to_owned()).collect();
        assert_eq!(names, ["A", "C", "D"]);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn only_current_projects_are_on_stage() {
        let (root, id) = room("done");
        fs::write(root.join("projects.json"), r#"[{"name":"ZERO MERIDIAN"},{"name":"HANATRA FLOW"}]"#).unwrap();
        assert!(list(&root).is_empty());
        fs::write(root.join("projects.json"), r#"[{"name":"ZERO MERIDIAN"},{"name":"HANATRA FLOW"},{"name":"Tenant"},{"name":"X"}]"#).unwrap();
        assert_eq!(list(&root).len(), 1);
        answer(&root, id, Verdict::Accept, "").unwrap();
        fs::write(root.join("projects.json"), "[]").unwrap();
        assert_eq!(list(&root).len(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_broken_slide_does_not_hide_the_others() {
        let (root, _) = room("done");
        fs::create_dir_all(root.join("2-broken")).unwrap();
        fs::write(root.join("2-broken").join("slide.json"), "{").unwrap();
        assert_eq!(list(&root).len(), 1);
        fs::remove_dir_all(root).unwrap();
    }
}
