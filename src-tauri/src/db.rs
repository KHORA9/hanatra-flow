use sqlx::SqlitePool;
use uuid::Uuid;
use chrono::Utc;

use crate::models::{Conversation, Message};

pub async fn run_migrations(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS conversations (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            model_id TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'active',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )",
    )
    .execute(pool)
    .await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS messages (
            id TEXT PRIMARY KEY,
            conversation_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            model_id TEXT,
            created_at TEXT NOT NULL,
            FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
        )",
    )
    .execute(pool)
    .await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        )",
    )
    .execute(pool)
    .await?;

    // S1 task work areas: one real git worktree per task. `repo` is the
    // repository root so a task created from a subfolder still lists.
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS task_worktrees (
            id TEXT PRIMARY KEY,
            repo TEXT NOT NULL,
            name TEXT NOT NULL,
            slug TEXT NOT NULL,
            path TEXT NOT NULL,
            branch TEXT NOT NULL,
            base TEXT NOT NULL,
            created_at TEXT NOT NULL,
            shared_deps INTEGER NOT NULL DEFAULT 0
        )",
    )
    .execute(pool)
    .await?;

    sqlx::query(
        "CREATE UNIQUE INDEX IF NOT EXISTS task_worktrees_repo_slug
         ON task_worktrees (repo, slug)",
    )
    .execute(pool)
    .await?;

    // S2 review room: line-anchored notes per task. The anchor is nearby text
    // so a note can follow its line when a later edit shifts the diff.
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS review_notes (
            id TEXT PRIMARY KEY,
            task_id TEXT NOT NULL,
            file TEXT NOT NULL,
            side TEXT NOT NULL DEFAULT 'new',
            line INTEGER NOT NULL,
            end_line INTEGER,
            text TEXT NOT NULL,
            anchor TEXT NOT NULL DEFAULT '',
            resolved INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        )",
    )
    .execute(pool)
    .await?;

    sqlx::query(
        "CREATE INDEX IF NOT EXISTS review_notes_task
         ON review_notes (task_id, resolved)",
    )
    .execute(pool)
    .await?;

    // S3 chat <-> terminal: one Claude Code session and its local transcript
    // per task. The session id is what lets a chat resume after restart, and
    // what a terminal copy is forked from.
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS task_claude_sessions (
            task_id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )",
    )
    .execute(pool)
    .await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS task_chat_messages (
            id TEXT PRIMARY KEY,
            task_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            created_at TEXT NOT NULL
        )",
    )
    .execute(pool)
    .await?;

    sqlx::query(
        "CREATE INDEX IF NOT EXISTS task_chat_messages_task
         ON task_chat_messages (task_id, created_at)",
    )
    .execute(pool)
    .await?;

    // Enable WAL mode for better concurrency
    sqlx::query("PRAGMA journal_mode=WAL")
        .execute(pool)
        .await?;

    // Create FTS5 virtual table for full-text search
    sqlx::query(
        "CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
            content,
            content='messages',
            content_rowid='rowid'
        )",
    )
    .execute(pool)
    .await?;


    // The night shift's Tonight list (night.rs).
    crate::night::init(pool).await?;
    Ok(())
}

pub async fn get_conversations(pool: &SqlitePool) -> Result<Vec<Conversation>, sqlx::Error> {
    let rows = sqlx::query_as::<_, Conversation>(
        "SELECT id, title, model_id, status, created_at, updated_at FROM conversations ORDER BY updated_at DESC"
    )
    .fetch_all(pool)
    .await?;
    Ok(rows)
}

pub async fn create_conversation(
    pool: &SqlitePool,
    title: &str,
    model_id: &str,
) -> Result<Conversation, sqlx::Error> {
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO conversations (id, title, model_id, status, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)",
    )
    .bind(&id)
    .bind(title)
    .bind(model_id)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await?;

    Ok(Conversation {
        id,
        title: title.to_string(),
        model_id: model_id.to_string(),
        status: "active".to_string(),
        created_at: now.clone(),
        updated_at: now,
    })
}

pub async fn delete_conversation(pool: &SqlitePool, id: &str) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM messages WHERE conversation_id = ?")
        .bind(id)
        .execute(pool)
        .await?;
    sqlx::query("DELETE FROM conversations WHERE id = ?")
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn get_messages(
    pool: &SqlitePool,
    conversation_id: &str,
) -> Result<Vec<Message>, sqlx::Error> {
    let rows = sqlx::query_as::<_, Message>(
        "SELECT id, conversation_id, role, content, model_id, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at ASC"
    )
    .bind(conversation_id)
    .fetch_all(pool)
    .await?;
    Ok(rows)
}

pub async fn save_message(
    pool: &SqlitePool,
    conversation_id: &str,
    role: &str,
    content: &str,
    model_id: Option<&str>,
) -> Result<Message, sqlx::Error> {
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO messages (id, conversation_id, role, content, model_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(conversation_id)
    .bind(role)
    .bind(content)
    .bind(model_id)
    .bind(&now)
    .execute(pool)
    .await?;

    // Update conversation timestamp
    sqlx::query("UPDATE conversations SET updated_at = ? WHERE id = ?")
        .bind(&now)
        .bind(conversation_id)
        .execute(pool)
        .await?;

    Ok(Message {
        id,
        conversation_id: conversation_id.to_string(),
        role: role.to_string(),
        content: content.to_string(),
        model_id: model_id.map(|s| s.to_string()),
        created_at: now,
    })
}

pub async fn save_setting(
    pool: &SqlitePool,
    key: &str,
    value: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)")
        .bind(key)
        .bind(value)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn load_setting(
    pool: &SqlitePool,
    key: &str,
) -> Result<Option<String>, sqlx::Error> {
    let row: Option<(String,)> = sqlx::query_as("SELECT value FROM settings WHERE key = ?")
        .bind(key)
        .fetch_optional(pool)
        .await?;
    Ok(row.map(|r| r.0))
}

pub async fn rename_conversation(
    pool: &SqlitePool,
    id: &str,
    title: &str,
) -> Result<Conversation, sqlx::Error> {
    let now = Utc::now().to_rfc3339();
    sqlx::query("UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?")
        .bind(title)
        .bind(&now)
        .bind(id)
        .execute(pool)
        .await?;

    let conv = sqlx::query_as::<_, Conversation>(
        "SELECT id, title, model_id, status, created_at, updated_at FROM conversations WHERE id = ?",
    )
    .bind(id)
    .fetch_one(pool)
    .await?;

    Ok(conv)
}

pub async fn search_messages(
    pool: &SqlitePool,
    query: &str,
) -> Result<Vec<Message>, sqlx::Error> {
    let pattern = format!("%{}%", query);
    let rows = sqlx::query_as::<_, Message>(
        "SELECT id, conversation_id, role, content, model_id, created_at FROM messages WHERE content LIKE ? ORDER BY created_at DESC LIMIT 50",
    )
    .bind(&pattern)
    .fetch_all(pool)
    .await?;
    Ok(rows)
}
