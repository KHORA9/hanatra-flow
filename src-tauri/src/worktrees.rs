//! Task work areas: one real git worktree per task.
//!
//! Every task gets its own folder and branch (`flow/task/<slug>`) so parallel
//! agents can work without touching each other's checkout. This module owns the
//! registry (SQLite) and the git calls; the UI only sees typed snapshots.
//!
//! Safety: git is always spawned as a child process with argument vectors —
//! never through a shell — and every call has a hard timeout. Removing a task
//! keeps its branch (Orca does the same): the work is never silently thrown
//! away because a folder was deleted.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use sqlx::SqlitePool;
use uuid::Uuid;

/// Ordinary reads (status/diff) must never hang the app.
const GIT_TIMEOUT: Duration = Duration::from_secs(30);
/// `worktree add` copies/links files; give it room but still bound it.
const CREATE_TIMEOUT: Duration = Duration::from_secs(180);
const REMOVE_TIMEOUT: Duration = Duration::from_secs(90);
/// Largest diff body handed to the UI in one piece.
const MAX_DIFF_BYTES: usize = 400_000;
/// Never buffer more than this from one git command (a huge diff/status must
/// not allocate the machine's memory before we get to truncate it).
const MAX_GIT_OUTPUT: u64 = 8 * 1024 * 1024;
const MAX_GIT_STDERR: u64 = 64 * 1024;
/// Most changed files listed per status refresh.
const MAX_CHANGED_FILES: usize = 500;

#[derive(Debug, Clone, serde::Serialize, sqlx::FromRow)]
pub struct TaskWorktree {
    pub id: String,
    pub repo: String,
    pub name: String,
    pub slug: String,
    pub path: String,
    pub branch: String,
    pub base: String,
    pub created_at: String,
    /// 1 when this workspace junctions the repo's `node_modules`.
    pub shared_deps: i64,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ChangedFile {
    /// Repo-relative path, forward slashes as git reports them.
    pub path: String,
    /// Two-character porcelain code (`M `, ` M`, `??`, `R `, …).
    pub code: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct TaskChanges {
    pub files: Vec<ChangedFile>,
    /// The list hit its safety cap; the UI must say so instead of looking complete.
    pub truncated: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct TaskStatus {
    pub id: String,
    pub branch: String,
    /// Null when the branch has no upstream (nothing to compare).
    pub ahead: Option<u32>,
    pub behind: Option<u32>,
    pub upstream: Option<String>,
    pub dirty: bool,
    pub changed: Vec<ChangedFile>,
    pub changed_truncated: bool,
    /// The folder disappeared (deleted outside Flow).
    pub missing: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct TaskDiff {
    pub file: String,
    pub diff: String,
    pub truncated: bool,
}

struct GitOutput {
    ok: bool,
    stdout: String,
    stderr: String,
}

/// Read at most `cap` bytes but keep draining the pipe, otherwise git blocks
/// on a full pipe and exits non-zero instead of returning its output.
fn read_capped<R: Read>(mut reader: R, cap: u64) -> Vec<u8> {
    let mut kept = Vec::new();
    let _ = (&mut reader).take(cap).read_to_end(&mut kept);
    let mut sink = std::io::sink();
    let _ = std::io::copy(&mut reader, &mut sink);
    kept
}

fn display(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

/// `git` with a hard deadline. Stdout/stderr are drained on their own threads
/// so a chatty command can never deadlock on a full pipe while we poll.
fn git_raw(cwd: &Path, args: &[&str], timeout: Duration) -> Result<GitOutput, String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(cwd)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW — git must not flash a console per poll.
        cmd.creation_flags(0x0800_0000);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("cannot run git (is it installed?): {e}"))?;
    let mut out = child
        .stdout
        .take()
        .ok_or_else(|| "git stdout unavailable".to_string())?;
    let mut err = child
        .stderr
        .take()
        .ok_or_else(|| "git stderr unavailable".to_string())?;
    let out_thread = std::thread::spawn(move || read_capped(out, MAX_GIT_OUTPUT));
    let err_thread = std::thread::spawn(move || read_capped(err, MAX_GIT_STDERR));

    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {}
            Err(e) => {
                let _ = child.kill();
                return Err(format!("git failed to report status: {e}"));
            }
        }
        if started.elapsed() > timeout {
            let _ = child.kill();
            let _ = child.wait();
            let verb = args.first().copied().unwrap_or("command");
            return Err(format!(
                "git {verb} timed out after {}s",
                timeout.as_secs()
            ));
        }
        std::thread::sleep(Duration::from_millis(20));
    };

    let stdout = out_thread.join().unwrap_or_default();
    let stderr = err_thread.join().unwrap_or_default();
    Ok(GitOutput {
        ok: status.success(),
        stdout: String::from_utf8_lossy(&stdout).into_owned(),
        stderr: String::from_utf8_lossy(&stderr).into_owned(),
    })
}

fn git(cwd: &Path, args: &[&str], timeout: Duration) -> Result<String, String> {
    let out = git_raw(cwd, args, timeout)?;
    if out.ok {
        return Ok(out.stdout);
    }
    Err(git_error(&out.stderr))
}

fn git_error(stderr: &str) -> String {
    let text = stderr.trim();
    if text.is_empty() {
        return "git command failed".to_string();
    }
    text.lines().take(6).collect::<Vec<_>>().join("\n")
}

/// Lowercase, ASCII, dash-separated slug used for the folder and branch.
pub fn slugify(name: &str) -> Result<String, String> {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.len() > 40 {
        out.truncate(40);
        while out.ends_with('-') {
            out.pop();
        }
    }
    if out.is_empty() {
        return Err("Task name needs at least one letter or number".to_string());
    }
    Ok(out)
}

pub fn branch_for(slug: &str) -> String {
    format!("flow/task/{slug}")
}

/// `<repo>-tasks/<slug>` beside the repository, so worktrees stay out of the
/// checkout and are easy to find in Explorer.
fn tasks_root(repo_root: &Path) -> Result<PathBuf, String> {
    let parent = repo_root
        .parent()
        .ok_or_else(|| "repository has no parent folder".to_string())?;
    let name = repo_root
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty())
        .ok_or_else(|| "repository folder has no usable name".to_string())?;
    Ok(parent.join(format!("{name}-tasks")))
}

fn resolve_repo(repo: &str) -> Result<PathBuf, String> {
    let raw = repo.trim();
    if raw.is_empty() {
        return Err("No project folder is set — choose one in Settings".to_string());
    }
    let dir = Path::new(raw);
    if !dir.is_dir() {
        return Err(format!("Project folder not found: {raw}"));
    }
    let top = git(dir, &["rev-parse", "--show-toplevel"], Duration::from_secs(15))?;
    let top = top.trim();
    if top.is_empty() {
        return Err(format!("{raw} is not inside a git repository"));
    }
    Ok(PathBuf::from(top))
}

async fn resolve_repo_async(repo: String) -> Result<PathBuf, String> {
    tokio::task::spawn_blocking(move || resolve_repo(&repo))
        .await
        .map_err(|e| format!("task resolver crashed: {e}"))?
}

pub(crate) async fn get_task(pool: &SqlitePool, id: &str) -> Result<TaskWorktree, String> {
    let row = sqlx::query_as::<_, TaskWorktree>(&format!(
        "SELECT {} FROM task_worktrees WHERE id = ?",
        TASK_COLUMNS
    ))
    .bind(id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;
    row.ok_or_else(|| "Task not found".to_string())
}

const TASK_COLUMNS: &str = "id, repo, name, slug, path, branch, base, created_at, shared_deps";

/// Copy `.env*` files from the repo root so agents start with the same keys.
/// Secrets stay on this machine; only regular files are copied.
fn copy_env_files(repo_root: &Path, worktree: &Path) {
    let Ok(entries) = std::fs::read_dir(repo_root) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !name.starts_with(".env") {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let dest = worktree.join(entry.file_name());
        if dest.exists() {
            continue;
        }
        let _ = std::fs::copy(entry.path(), &dest);
    }
}

/// Junction the parent checkout's `node_modules` into the task folder.
/// Best effort: a missing/junction-failed link just means the agent installs.
#[cfg(windows)]
fn link_node_modules(repo_root: &Path, worktree: &Path) -> bool {
    use std::os::windows::process::CommandExt;
    let source = repo_root.join("node_modules");
    let target = worktree.join("node_modules");
    if !source.is_dir() || target.exists() {
        return false;
    }
    let out = Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(&target)
        .arg(&source)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(0x0800_0000)
        .output();
    matches!(out, Ok(o) if o.status.success())
}

#[cfg(not(windows))]
fn link_node_modules(_repo_root: &Path, _worktree: &Path) -> bool {
    false
}

fn create_worktree(
    repo_root: &Path,
    path: &Path,
    branch: &str,
    base: &str,
    share_deps: bool,
) -> Result<bool, String> {
    let branch_ref = format!("refs/heads/{branch}");
    let exists = git_raw(
        repo_root,
        &["show-ref", "--verify", "--quiet", &branch_ref],
        Duration::from_secs(15),
    )?;

    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("cannot create {}: {e}", display(parent)))?;
    }

    let path_text = display(path);
    if exists.ok {
        // Branch kept from a removed task: reuse it, but never if another
        // worktree still has it checked out (git would refuse anyway).
        let listed = git(
            repo_root,
            &["worktree", "list", "--porcelain"],
            Duration::from_secs(20),
        )?;
        let in_use = listed.lines().any(|line| {
            line.strip_prefix("branch ")
                .map(|b| b.trim() == branch_ref)
                .unwrap_or(false)
        });
        if in_use {
            return Err(format!(
                "Branch {branch} is already checked out in another worktree."
            ));
        }
        git(
            repo_root,
            &["worktree", "add", &path_text, branch],
            CREATE_TIMEOUT,
        )?;
    } else {
        let base_rev = format!("{base}^{{commit}}");
        let base_ok = git_raw(
            repo_root,
            &["rev-parse", "--verify", &base_rev],
            Duration::from_secs(15),
        )?;
        if !base_ok.ok {
            return Err(format!("Base ref '{base}' was not found in this repository."));
        }
        git(
            repo_root,
            &["worktree", "add", "--no-track", "-b", branch, &path_text, base],
            CREATE_TIMEOUT,
        )?;
    }

    copy_env_files(repo_root, path);
    let shared = share_deps && link_node_modules(repo_root, path);
    Ok(shared)
}

/// Every task on this machine, newest first. Used by the phone page, which
/// does not know the repository a task came from.
pub async fn list_all(pool: &SqlitePool) -> Result<Vec<TaskWorktree>, String> {
    sqlx::query_as::<_, TaskWorktree>(&format!(
        "SELECT {TASK_COLUMNS} FROM task_worktrees ORDER BY created_at DESC LIMIT 50"
    ))
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())
}

pub async fn list(pool: &SqlitePool, repo: &str) -> Result<Vec<TaskWorktree>, String> {
    let root = resolve_repo_async(repo.to_string()).await?;
    let rows = sqlx::query_as::<_, TaskWorktree>(&format!(
        "SELECT {TASK_COLUMNS} FROM task_worktrees WHERE repo = ? ORDER BY created_at DESC"
    ))
    .bind(display(&root))
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(rows)
}

pub async fn create(
    pool: &SqlitePool,
    repo: &str,
    name: &str,
    base: Option<&str>,
    share_deps: bool,
) -> Result<TaskWorktree, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Give this task a name".to_string());
    }
    if name.chars().count() > 60 {
        return Err("Task name is too long (60 characters max)".to_string());
    }
    let slug = slugify(name)?;
    let base = base.map(str::trim).filter(|b| !b.is_empty()).unwrap_or("HEAD");
    let base = base.to_string();
    let root = resolve_repo_async(repo.to_string()).await?;
    let repo_key = display(&root);
    let path = tasks_root(&root)?.join(&slug);
    let branch = branch_for(&slug);

    // Store the resolved commit, not "HEAD": otherwise the panel's "since cut"
    // ahead/behind would compare HEAD against HEAD and always read 0/0.
    let base_commit = {
        let root_for_base = root.clone();
        let base_ref = base.clone();
        tokio::task::spawn_blocking(move || {
            let rev = format!("{base_ref}^{{commit}}");
            git(
                &root_for_base,
                &["rev-parse", "--verify", &rev],
                Duration::from_secs(15),
            )
            .map(|text| text.trim().to_string())
        })
        .await
        .map_err(|e| format!("base resolver crashed: {e}"))??
    };
    if base_commit.is_empty() {
        return Err(format!("Base ref '{base}' was not found in this repository."));
    }

    if path.exists() {
        return Err(format!("Folder already exists: {}", display(&path)));
    }
    let duplicate: Option<(String,)> =
        sqlx::query_as("SELECT id FROM task_worktrees WHERE repo = ? AND slug = ?")
            .bind(&repo_key)
            .bind(&slug)
            .fetch_optional(pool)
            .await
            .map_err(|e| e.to_string())?;
    if duplicate.is_some() {
        return Err("A task with that name is already registered — remove it first.".to_string());
    }

    let path_for_git = path.clone();
    let root_for_git = root.clone();
    let branch_for_git = branch.clone();
    let base_for_git = base.clone();
    let shared = tokio::task::spawn_blocking(move || {
        create_worktree(
            &root_for_git,
            &path_for_git,
            &branch_for_git,
            &base_for_git,
            share_deps,
        )
    })
    .await
    .map_err(|e| format!("task creation crashed: {e}"))??;

    let row = TaskWorktree {
        id: Uuid::new_v4().to_string(),
        repo: repo_key,
        name: name.to_string(),
        slug,
        path: display(&path),
        branch,
        base: base_commit,
        created_at: chrono::Utc::now().to_rfc3339(),
        shared_deps: i64::from(shared),
    };

    let inserted = sqlx::query(&format!(
        "INSERT INTO task_worktrees ({TASK_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ))
    .bind(&row.id)
    .bind(&row.repo)
    .bind(&row.name)
    .bind(&row.slug)
    .bind(&row.path)
    .bind(&row.branch)
    .bind(&row.base)
    .bind(&row.created_at)
    .bind(row.shared_deps)
    .execute(pool)
    .await;

    if let Err(e) = inserted {
        // Registry failed after the folder exists — undo the folder, not the branch.
        let root_cleanup = root.clone();
        let path_cleanup = path.clone();
        let _ = tokio::task::spawn_blocking(move || {
            let text = display(&path_cleanup);
            let _ = git(
                &root_cleanup,
                &["worktree", "remove", "--force", &text],
                REMOVE_TIMEOUT,
            );
            let _ = git_raw(&root_cleanup, &["worktree", "prune"], GIT_TIMEOUT);
        })
        .await;
        return Err(format!("could not register the task: {e}"));
    }

    Ok(row)
}

/// Parse `XY path\0[orig path\0]` records from `status --porcelain=v1 -z`.
fn parse_porcelain(raw: &str, limit: usize) -> (Vec<ChangedFile>, bool) {
    let mut files = Vec::new();
    let mut records = raw.split('\0').filter(|s| !s.is_empty());
    while let Some(record) = records.next() {
        if record.len() < 4 {
            continue;
        }
        let code = &record[..2];
        let path = &record[3..];
        if path.is_empty() {
            continue;
        }
        let renamed = code.starts_with('R') || code.starts_with('C');
        if renamed {
            // The original path follows as its own NUL-terminated record.
            records.next();
        }
        files.push(ChangedFile {
            path: path.to_string(),
            code: code.to_string(),
        });
        if files.len() >= limit {
            return (files, records.next().is_some());
        }
    }
    (files, false)
}

fn parse_ahead_behind(raw: &str) -> Option<(u32, u32)> {
    let mut parts = raw.split_whitespace();
    let behind = parts.next()?.parse::<u32>().ok()?;
    let ahead = parts.next()?.parse::<u32>().ok()?;
    Some((ahead, behind))
}

fn status_blocking(row: &TaskWorktree) -> TaskStatus {
    let path = Path::new(&row.path);
    let mut status = TaskStatus {
        id: row.id.clone(),
        branch: row.branch.clone(),
        ahead: None,
        behind: None,
        upstream: None,
        dirty: false,
        changed: Vec::new(),
        changed_truncated: false,
        missing: false,
        error: None,
    };
    if !path.is_dir() {
        status.missing = true;
        status.error = Some("Task folder is missing".to_string());
        return status;
    }

    if let Ok(text) = git(path, &["rev-parse", "--abbrev-ref", "HEAD"], Duration::from_secs(15))
    {
        let branch = text.trim();
        if !branch.is_empty() && branch != "HEAD" {
            status.branch = branch.to_string();
        }
    }

    let upstream = git_raw(
        path,
        &[
            "rev-parse",
            "--abbrev-ref",
            "--symbolic-full-name",
            "@{u}",
        ],
        Duration::from_secs(15),
    )
    .ok()
    .filter(|o| o.ok)
    .map(|o| o.stdout.trim().to_string())
    .filter(|s| !s.is_empty());

    // A task branch is cut with --no-track, so upstream is usually absent and
    // S1 forbids push. Compare against the stored cut point instead, otherwise
    // the requested ahead/behind readout would never appear.
    let compare = upstream.clone().unwrap_or_else(|| row.base.clone());
    let range = format!("{compare}...HEAD");
    if let Ok(out) = git_raw(
        path,
        &["rev-list", "--left-right", "--count", &range],
        Duration::from_secs(20),
    ) {
        if out.ok {
            if let Some((ahead, behind)) = parse_ahead_behind(&out.stdout) {
                status.ahead = Some(ahead);
                status.behind = Some(behind);
            }
        }
    }
    status.upstream = Some(match upstream {
        Some(branch) => branch,
        None => format!("{} (base)", row.base),
    });

    match git(
        path,
        &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
        Duration::from_secs(25),
    ) {
        Ok(raw) => {
            let (changed, truncated) = parse_porcelain(&raw, MAX_CHANGED_FILES);
            status.dirty = !changed.is_empty();
            status.changed = changed;
            status.changed_truncated = truncated;
        }
        Err(e) => status.error = Some(e),
    }
    status
}

pub async fn status(pool: &SqlitePool, id: &str) -> Result<TaskStatus, String> {
    let row = get_task(pool, id).await?;
    tokio::task::spawn_blocking(move || status_blocking(&row))
        .await
        .map_err(|e| format!("status crashed: {e}"))
}

/// Every path changed since the task's cut point (committed or not), plus
/// untracked files. Review is against the base, not HEAD: an agent's commit
/// must stay reviewable.
fn base_ref(row: &TaskWorktree) -> &str {
    if row.base.trim().is_empty() {
        "HEAD"
    } else {
        row.base.as_str()
    }
}

/// Parse `git diff --name-status -z`: records are NUL-separated, and a rename
/// is `R100\0old\0new\0`. NUL records are never quoted, so non-ASCII paths
/// survive instead of turning into `"caf\\303\\251"` and failing the next diff.
fn parse_name_status_z(raw: &str, limit: usize) -> (Vec<ChangedFile>, bool) {
    let mut files = Vec::new();
    let mut records = raw.split('\0').filter(|r| !r.is_empty());
    while let Some(raw_code) = records.next() {
        let Some(first_path) = records.next() else { break };
        let renamed = raw_code.starts_with('R') || raw_code.starts_with('C');
        let path = if renamed {
            match records.next() {
                Some(path) => path,
                None => break,
            }
        } else {
            first_path
        };
        if path.is_empty() {
            continue;
        }
        files.push(ChangedFile {
            path: path.to_string(),
            code: format!("{} ", raw_code.chars().next().unwrap_or('M')),
        });
        if files.len() >= limit {
            return (files, true);
        }
    }
    (files, false)
}

fn changes_blocking(row: &TaskWorktree) -> Result<TaskChanges, String> {
    let path = Path::new(&row.path);
    if !path.is_dir() {
        return Err("Task folder is missing".to_string());
    }
    let base = base_ref(row);
    let out = git_raw(
        path,
        &["diff", "--name-status", "-z", "-M", "--no-color", base],
        Duration::from_secs(25),
    )?;
    if !out.ok {
        return Err(git_error(&out.stderr));
    }
    let (mut files, mut truncated) = parse_name_status_z(&out.stdout, MAX_CHANGED_FILES);
    if truncated {
        return Ok(TaskChanges { files, truncated });
    }

    let out = git_raw(
        path,
        &["ls-files", "-z", "--others", "--exclude-standard"],
        Duration::from_secs(20),
    )?;
    if !out.ok {
        return Err(git_error(&out.stderr));
    }
    for line in out.stdout.split('\0') {
        let path = line.trim();
        if path.is_empty() || files.iter().any(|f| f.path == path) {
            continue;
        }
        files.push(ChangedFile {
            path: path.to_string(),
            code: "??".to_string(),
        });
        if files.len() >= MAX_CHANGED_FILES {
            truncated = true;
            break;
        }
    }
    Ok(TaskChanges { files, truncated })
}

pub async fn changes(pool: &SqlitePool, id: &str) -> Result<TaskChanges, String> {
    let row = get_task(pool, id).await?;
    tokio::task::spawn_blocking(move || changes_blocking(&row))
        .await
        .map_err(|e| format!("changes crashed: {e}"))?
}

fn valid_relative_path(file: &str) -> bool {
    if file.trim().is_empty() || file.contains('\0') {
        return false;
    }
    let path = Path::new(file);
    if path.is_absolute() {
        return false;
    }
    !file
        .split(['/', '\\'])
        .any(|part| part == ".." || part.is_empty())
}

fn diff_blocking(row: &TaskWorktree, file: &str) -> Result<TaskDiff, String> {
    let path = Path::new(&row.path);
    if !path.is_dir() {
        return Err("Task folder is missing".to_string());
    }
    let base = base_ref(row);
    let out = git_raw(
        path,
        &["diff", "--no-color", base, "--", file],
        Duration::from_secs(25),
    )?;
    if !out.ok {
        return Err(git_error(&out.stderr));
    }

    let mut text = out.stdout;
    let mut truncated = false;

    if text.trim().is_empty() {
        // Untracked (or unchanged): show new-file content so review still works.
        let abs = path.join(file);
        if abs.is_file() {
            let bytes = std::fs::read(&abs)
                .map_err(|e| format!("cannot read {file}: {e}"))?;
            let slice = &bytes[..bytes.len().min(MAX_DIFF_BYTES)];
            truncated = bytes.len() > MAX_DIFF_BYTES;
            if slice.contains(&0) {
                text = format!(
                    "Binary file {file} ({} bytes) — not previewed.\n",
                    bytes.len()
                );
            } else {
                let body = String::from_utf8_lossy(slice);
                let lines: Vec<&str> = body.lines().collect();
                let added: String = lines.iter().map(|line| format!("+{line}\n")).collect();
                // A real hunk header lets the review parser number the new file.
                text = format!(
                    "--- /dev/null\n+++ b/{file}\n@@ -0,0 +1,{} @@\n{added}",
                    lines.len()
                );
            }
        } else {
            text = format!("No changes against the task base for {file}.\n");
        }
    }

    if text.len() > MAX_DIFF_BYTES {
        text.truncate(MAX_DIFF_BYTES);
        truncated = true;
    }
    Ok(TaskDiff {
        file: file.to_string(),
        diff: text,
        truncated,
    })
}

pub async fn diff(pool: &SqlitePool, id: &str, file: &str) -> Result<TaskDiff, String> {
    if !valid_relative_path(file) {
        return Err("Refusing to read an unsafe path".to_string());
    }
    let row = get_task(pool, id).await?;
    let file = file.to_string();
    tokio::task::spawn_blocking(move || diff_blocking(&row, &file))
        .await
        .map_err(|e| format!("diff crashed: {e}"))?
}

pub async fn remove(pool: &SqlitePool, id: &str, force: bool) -> Result<String, String> {
    let row = get_task(pool, id).await?;
    // A live Claude chat holds the worktree as its cwd. Stop it and wait for
    // the child before Windows tries to delete the folder.
    if !crate::claude_chat::stop_task(id).await {
        return Err(
            "A Claude chat is still running in this task. Stop it and try again."
                .to_string(),
        );
    }
    let remove_row = row.clone();
    tokio::task::spawn_blocking(move || {
        let path = Path::new(&remove_row.path);
        if path.is_dir() {
            let path_text = display(path);
            let mut args: Vec<&str> = vec!["worktree", "remove"];
            if force {
                args.push("--force");
            }
            args.push(&path_text);
            // Windows keeps a handle on a folder while a PTY child still has it
            // as cwd. The UI stops the task's areas first; retry briefly for the
            // handle to drop instead of failing the default path.
            let mut last = String::new();
            let mut removed = false;
            for attempt in 0..6 {
                let out = git_raw(Path::new(&remove_row.repo), &args, REMOVE_TIMEOUT)?;
                if out.ok {
                    removed = true;
                    break;
                }
                last = git_error(&out.stderr);
                if last.contains("contains modified or untracked files") {
                    return Err(
                        "This task has uncommitted changes. Use \"Remove anyway\" to discard them."
                            .to_string(),
                    );
                }
                let locked = last.contains("Permission denied")
                    || last.contains("failed to delete")
                    || last.contains("being used by another process")
                    || last.contains("is in use");
                if !locked || attempt == 5 {
                    break;
                }
                std::thread::sleep(Duration::from_millis(250));
            }
            if !removed {
                let locked = last.contains("Permission denied")
                    || last.contains("failed to delete")
                    || last.contains("being used by another process")
                    || last.contains("is in use");
                if locked {
                    return Err(
                        "The task folder is still in use — a terminal or editor has it open. Close it and try again."
                            .to_string(),
                    );
                }
                return Err(last);
            }
        }
        let _ = git_raw(
            Path::new(&remove_row.repo),
            &["worktree", "prune"],
            GIT_TIMEOUT,
        );
        Ok::<(), String>(())
    })
    .await
    .map_err(|e| format!("removal crashed: {e}"))??;

    sqlx::query("DELETE FROM task_worktrees WHERE id = ?")
        .bind(id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    // A removed task must not leave review threads or chat transcripts behind.
    sqlx::query("DELETE FROM review_notes WHERE task_id = ?")
        .bind(id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    crate::claude_chat::delete_transcript(pool, id).await?;

    Ok(format!(
        "Removed the task folder. Branch {} is kept.",
        row.branch
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugs_are_safe_and_bounded() {
        assert_eq!(slugify("Task Work Areas").unwrap(), "task-work-areas");
        assert_eq!(slugify("  Fix: login--bug!! ").unwrap(), "fix-login-bug");
        assert_eq!(slugify("Café / UI").unwrap(), "caf-ui");
        assert!(slugify("!!!").is_err());
        assert!(slugify("").is_err());
        let long = slugify(&"a".repeat(120)).unwrap();
        assert_eq!(long.len(), 40);
    }

    #[test]
    fn branch_is_namespaced() {
        assert_eq!(branch_for("two-agents"), "flow/task/two-agents");
    }

    #[test]
    fn porcelain_parses_modified_untracked_and_renames() {
        let raw = " M src/App.tsx\0?? notes/todo.md\0R  src/new.ts\0src/old.ts\0";
        let (files, truncated) = parse_porcelain(raw, 10);
        assert!(!truncated);
        assert_eq!(files.len(), 3);
        assert_eq!(files[0].path, "src/App.tsx");
        assert_eq!(files[0].code, " M");
        assert_eq!(files[1].path, "notes/todo.md");
        assert_eq!(files[1].code, "??");
        assert_eq!(files[2].code, "R ");
        assert_eq!(files[2].path, "src/new.ts");
    }

    #[test]
    fn name_status_z_keeps_non_ascii_and_rename_paths() {
        let raw = "M\0caf\u{e9} note.txt\0R100\0old name.txt\0new name.txt\0A\0fresh.txt\0";
        let (files, truncated) = parse_name_status_z(raw, 10);
        assert!(!truncated);
        assert_eq!(files.len(), 3);
        assert_eq!(files[0].path, "caf\u{e9} note.txt");
        assert_eq!(files[0].code, "M ");
        assert_eq!(files[1].code, "R ");
        assert_eq!(files[1].path, "new name.txt");
        assert_eq!(files[2].path, "fresh.txt");
    }

    #[test]
    fn porcelain_reports_truncation_past_the_limit() {
        let raw = "?? a\0?? b\0?? c\0";
        let (files, truncated) = parse_porcelain(raw, 2);
        assert_eq!(files.len(), 2);
        assert!(truncated);
    }

    #[test]
    fn ahead_behind_parses_both_counts() {
        assert_eq!(parse_ahead_behind("2\t3\n"), Some((3, 2)));
        assert_eq!(parse_ahead_behind("nope"), None);
    }

    #[test]
    fn unsafe_paths_are_rejected() {
        assert!(valid_relative_path("src/App.tsx"));
        assert!(!valid_relative_path("../secret.txt"));
        assert!(!valid_relative_path("src/../../secret.txt"));
        assert!(!valid_relative_path("C:/Windows/win.ini"));
        assert!(!valid_relative_path("/etc/passwd"));
        assert!(!valid_relative_path(""));
    }

    fn test_git(dir: &Path, args: &[&str]) -> String {
        let out = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .env("GIT_AUTHOR_NAME", "Flow Test")
            .env("GIT_AUTHOR_EMAIL", "flow@test.local")
            .env("GIT_COMMITTER_NAME", "Flow Test")
            .env("GIT_COMMITTER_EMAIL", "flow@test.local")
            .output()
            .expect("git available");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).into_owned()
    }

    #[tokio::test]
    async fn service_round_trip_creates_reviews_and_removes() {
        let base = std::env::temp_dir().join(format!("flow-task-service-{}", Uuid::new_v4()));
        let repo = base.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        test_git(&repo, &["init", "-q"]);
        std::fs::write(repo.join("README.md"), "hello\n").unwrap();
        test_git(&repo, &["add", "."]);
        test_git(&repo, &["commit", "-q", "-m", "init"]);

        // One connection: every :memory: connection would otherwise be its own DB.
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        crate::db::run_migrations(&pool).await.unwrap();
        let repo_text = display(&repo);

        let task = create(&pool, &repo_text, "Round Trip", None, false)
            .await
            .expect("task created");
        assert_eq!(task.branch, "flow/task/round-trip");
        assert!(Path::new(&task.path).is_dir());
        assert_eq!(list(&pool, &repo_text).await.unwrap().len(), 1);

        let clean = status(&pool, &task.id).await.unwrap();
        assert!(!clean.dirty);
        assert_eq!(clean.branch, "flow/task/round-trip");
        assert!(!clean.missing);
        assert_eq!(clean.ahead, Some(0));
        assert_eq!(clean.behind, Some(0));

        // A commit on the task branch must show as ahead of the stored base.
        std::fs::write(Path::new(&task.path).join("second.txt"), "second\n").unwrap();
        test_git(Path::new(&task.path), &["add", "."]);
        test_git(Path::new(&task.path), &["commit", "-q", "-m", "task work"]);
        let committed = status(&pool, &task.id).await.unwrap();
        assert_eq!(committed.ahead, Some(1));
        assert_eq!(committed.behind, Some(0));
        assert!(!committed.dirty);

        // Review compares the task against its cut point, so a committed file
        // is still listed and still has a diff.
        let since_base = changes(&pool, &task.id).await.unwrap();
        assert!(!since_base.truncated);
        assert!(since_base.files.iter().any(|f| f.path == "second.txt"));
        let committed_diff = diff(&pool, &task.id, "second.txt").await.unwrap();
        assert!(committed_diff.diff.contains("+second"));

        std::fs::write(Path::new(&task.path).join("note.txt"), "first line\n").unwrap();
        let dirty = status(&pool, &task.id).await.unwrap();
        assert!(dirty.dirty);
        assert!(dirty.changed.iter().any(|f| f.path == "note.txt"));

        let reviewed = diff(&pool, &task.id, "note.txt").await.unwrap();
        assert!(reviewed.diff.contains("+first line"));
        assert!(diff(&pool, &task.id, "../escape").await.is_err());

        // S3: a removed task must not leave its chat transcript or session row.
        sqlx::query(
            "INSERT INTO task_chat_messages (id, task_id, role, content, created_at)
             VALUES ('chat-1', ?, 'user', 'hello', '2026-12-07T23:00:00Z')",
        )
        .bind(&task.id)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO task_claude_sessions (task_id, session_id, created_at, updated_at)
             VALUES (?, 'f783ca95-979c-4550-bd72-bfe728c271db', '2026-12-07T23:00:00Z', '2026-12-07T23:00:00Z')",
        )
        .bind(&task.id)
        .execute(&pool)
        .await
        .unwrap();

        assert!(remove(&pool, &task.id, false).await.is_err());
        remove(&pool, &task.id, true).await.expect("forced removal");
        assert!(!Path::new(&task.path).exists());
        assert!(list(&pool, &repo_text).await.unwrap().is_empty());
        let chats: (i64,) =
            sqlx::query_as("SELECT COUNT(*) FROM task_chat_messages WHERE task_id = ?")
                .bind(&task.id)
                .fetch_one(&pool)
                .await
                .unwrap();
        let sessions: (i64,) =
            sqlx::query_as("SELECT COUNT(*) FROM task_claude_sessions WHERE task_id = ?")
                .bind(&task.id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(chats.0, 0);
        assert_eq!(sessions.0, 0);

        let branches = git(&repo, &["branch", "--list", "flow/task/round-trip"], GIT_TIMEOUT).unwrap();
        assert!(branches.contains("flow/task/round-trip"));

        // Removing a task keeps its branch; recreating the same name must reuse
        // it instead of burning the name forever.
        let reused = create(&pool, &repo_text, "Round Trip", None, false)
            .await
            .expect("branch reused");
        assert_eq!(reused.branch, task.branch);
        assert!(Path::new(&reused.path).is_dir());
        remove(&pool, &reused.id, true).await.unwrap();
        assert!(list(&pool, &repo_text).await.unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&base);
    }

    /// The real acceptance test for S1: two task folders, one commit each,
    /// neither checkout can see the other's work.
    #[test]
    fn two_worktrees_are_isolated() {
        let base = std::env::temp_dir().join(format!("flow-worktree-test-{}", Uuid::new_v4()));
        let repo = base.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        test_git(&repo, &["init", "-q"]);
        std::fs::write(repo.join("README.md"), "hello\n").unwrap();
        test_git(&repo, &["add", "."]);
        test_git(&repo, &["commit", "-q", "-m", "init"]);

        let root = resolve_repo(repo.to_str().unwrap()).unwrap();
        let one = tasks_root(&root).unwrap().join("agent-one");
        let two = tasks_root(&root).unwrap().join("agent-two");
        create_worktree(&root, &one, "flow/task/agent-one", "HEAD", false).unwrap();
        create_worktree(&root, &two, "flow/task/agent-two", "HEAD", false).unwrap();

        std::fs::write(one.join("only-one.txt"), "one\n").unwrap();
        assert!(one.join("only-one.txt").is_file());
        assert!(!two.join("only-one.txt").exists());

        let dirty_one = git(&one, &["status", "--porcelain"], GIT_TIMEOUT).unwrap();
        let dirty_two = git(&two, &["status", "--porcelain"], GIT_TIMEOUT).unwrap();
        assert!(dirty_one.contains("only-one.txt"));
        assert!(dirty_two.trim().is_empty());

        let branches = git(&root, &["worktree", "list", "--porcelain"], GIT_TIMEOUT).unwrap();
        assert!(branches.contains("refs/heads/flow/task/agent-one"));
        assert!(branches.contains("refs/heads/flow/task/agent-two"));

        let _ = git(&root, &["worktree", "remove", "--force", &display(&one)], REMOVE_TIMEOUT);
        let _ = git(&root, &["worktree", "remove", "--force", &display(&two)], REMOVE_TIMEOUT);
        let _ = std::fs::remove_dir_all(&base);
    }
}
