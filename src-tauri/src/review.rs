//! Review notes: line-anchored comments on a task's diff.
//!
//! A note records the file, side (`new`/`old`), line range, the comment and a
//! short text anchor from the reviewed line. The anchor lets the UI keep the
//! note on the same code after a later edit shifts the line numbers.
//!
//! Notes belong to one task worktree, so two parallel tasks can never see each
//! other's review threads.

use sqlx::SqlitePool;
use uuid::Uuid;

#[derive(Debug, Clone, serde::Serialize, sqlx::FromRow)]
pub struct ReviewNote {
    pub id: String,
    pub task_id: String,
    pub file: String,
    pub side: String,
    pub line: i64,
    pub end_line: Option<i64>,
    pub text: String,
    pub anchor: String,
    pub resolved: i64,
    pub created_at: String,
}

const COLUMNS: &str =
    "id, task_id, file, side, line, end_line, text, anchor, resolved, created_at";

fn validate(
    task_id: &str,
    file: &str,
    side: &str,
    line: i64,
    end_line: Option<i64>,
    text: &str,
    anchor: &str,
) -> Result<(), String> {
    if task_id.trim().is_empty() {
        return Err("Review note has no task".to_string());
    }
    if file.trim().is_empty() || file.len() > 1024 || file.contains('\0') {
        return Err("Review note has no usable file".to_string());
    }
    if side != "new" && side != "old" {
        return Err("Review note side must be new or old".to_string());
    }
    if line < 1 {
        return Err("Review note line must be 1 or greater".to_string());
    }
    if let Some(end) = end_line {
        if end < line {
            return Err("Review note range ends before it starts".to_string());
        }
        if end - line > 400 {
            return Err("Review note range is too long".to_string());
        }
    }
    let text = text.trim();
    if text.is_empty() {
        return Err("Write the note first".to_string());
    }
    if text.chars().count() > 4000 {
        return Err("Review note is too long (4000 characters max)".to_string());
    }
    if anchor.chars().count() > 500 {
        return Err("Review note anchor is too long".to_string());
    }
    Ok(())
}

pub async fn list(pool: &SqlitePool, task_id: &str) -> Result<Vec<ReviewNote>, String> {
    sqlx::query_as::<_, ReviewNote>(&format!(
        "SELECT {COLUMNS} FROM review_notes WHERE task_id = ? ORDER BY file, line, created_at"
    ))
    .bind(task_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())
}

pub async fn add(
    pool: &SqlitePool,
    task_id: &str,
    file: &str,
    side: &str,
    line: i64,
    end_line: Option<i64>,
    text: &str,
    anchor: &str,
) -> Result<ReviewNote, String> {
    validate(task_id, file, side, line, end_line, text, anchor)?;

    let task: Option<(String,)> = sqlx::query_as("SELECT id FROM task_worktrees WHERE id = ?")
        .bind(task_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?;
    if task.is_none() {
        return Err("That task no longer exists".to_string());
    }

    let note = ReviewNote {
        id: Uuid::new_v4().to_string(),
        task_id: task_id.to_string(),
        file: file.to_string(),
        side: side.to_string(),
        line,
        end_line,
        text: text.trim().to_string(),
        anchor: anchor.trim().to_string(),
        resolved: 0,
        created_at: chrono::Utc::now().to_rfc3339(),
    };

    sqlx::query(&format!(
        "INSERT INTO review_notes ({COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ))
    .bind(&note.id)
    .bind(&note.task_id)
    .bind(&note.file)
    .bind(&note.side)
    .bind(note.line)
    .bind(note.end_line)
    .bind(&note.text)
    .bind(&note.anchor)
    .bind(note.resolved)
    .bind(&note.created_at)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(note)
}

/// Mark a note resolved (or reopen it). Resolved notes stay for history; only
/// unresolved notes are batched to an agent.
pub async fn set_resolved(pool: &SqlitePool, id: &str, resolved: bool) -> Result<(), String> {
    let result = sqlx::query("UPDATE review_notes SET resolved = ? WHERE id = ?")
        .bind(i64::from(resolved))
        .bind(id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    if result.rows_affected() == 0 {
        return Err("Review note not found".to_string());
    }
    Ok(())
}

pub async fn delete(pool: &SqlitePool, id: &str) -> Result<(), String> {
    sqlx::query("DELETE FROM review_notes WHERE id = ?")
        .bind(id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn pool() -> SqlitePool {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        crate::db::run_migrations(&pool).await.unwrap();
        for id in ["t1", "t2"] {
            sqlx::query(
                "INSERT INTO task_worktrees
                 (id, repo, name, slug, path, branch, base, created_at, shared_deps)
                 VALUES (?, 'D:/repo', ?, ?, ?, ?, 'abc', '2026-12-07', 0)",
            )
            .bind(id)
            .bind(id)
            .bind(id)
            .bind(format!("D:/repo-tasks/{id}"))
            .bind(format!("flow/task/{id}"))
            .execute(&pool)
            .await
            .unwrap();
        }
        pool
    }

    #[tokio::test]
    async fn notes_round_trip_and_stay_per_task() {
        let pool = pool().await;
        let note = add(
            &pool,
            "t1",
            "src/App.tsx",
            "new",
            12,
            Some(14),
            "  keep the timeout  ",
            "const timeout = 30",
        )
        .await
        .expect("note added");
        assert_eq!(note.text, "keep the timeout");
        assert_eq!(note.resolved, 0);
        assert_eq!(note.end_line, Some(14));

        add(&pool, "t1", "src/App.tsx", "new", 30, None, "second", "")
            .await
            .unwrap();
        add(&pool, "t2", "src/Other.tsx", "old", 3, None, "other task", "")
            .await
            .unwrap();

        let t1 = list(&pool, "t1").await.unwrap();
        let t2 = list(&pool, "t2").await.unwrap();
        assert_eq!(t1.len(), 2);
        assert_eq!(t2.len(), 1);
        assert_eq!(t2[0].file, "src/Other.tsx");
        assert_eq!(t1[0].line, 12);

        set_resolved(&pool, &note.id, true).await.unwrap();
        let reopened = list(&pool, "t1").await.unwrap();
        assert_eq!(reopened[0].resolved, 1);

        delete(&pool, &note.id).await.unwrap();
        assert_eq!(list(&pool, "t1").await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn invalid_notes_are_refused() {
        let pool = pool().await;
        assert!(add(&pool, "t1", "", "new", 1, None, "x", "").await.is_err());
        assert!(add(&pool, "t1", "a.ts", "side", 1, None, "x", "").await.is_err());
        assert!(add(&pool, "t1", "a.ts", "new", 0, None, "x", "").await.is_err());
        assert!(add(&pool, "t1", "a.ts", "new", 5, Some(2), "x", "").await.is_err());
        assert!(add(&pool, "t1", "a.ts", "new", 1, None, "   ", "").await.is_err());
        assert!(add(&pool, "missing", "a.ts", "new", 1, None, "x", "").await.is_err());
    }
}
