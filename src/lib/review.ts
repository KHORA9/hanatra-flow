/**
 * Unified-diff parsing for the Review room.
 *
 * The backend returns `git diff <task base>` text (or a new-file pseudo diff). We keep
 * line numbers on both sides so a note can pin to added, removed or context
 * lines, and so it can follow its code after a later edit shifts the hunk.
 */

export type DiffLineKind = "context" | "add" | "del" | "meta";
export type ReviewSide = "new" | "old";

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  /** 1-based line in the old file, when this line exists there. */
  oldLine: number | null;
  /** 1-based line in the new file, when this line exists there. */
  newLine: number | null;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  newStart: number;
  lines: DiffLine[];
}

export interface DiffFile {
  path: string;
  oldPath: string | null;
  renamed: boolean;
  deleted: boolean;
  binary: boolean;
  hunks: DiffHunk[];
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function cleanPath(raw: string): string | null {
  let path = raw.trim();
  if (!path || path === "/dev/null") return null;
  if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1);
  path = path.replace(/^[ab]\//, "");
  return path || null;
}

function pathsFromGitHeader(line: string): { oldPath: string | null; path: string | null } {
  const rest = line.slice("diff --git ".length);
  const split = rest.lastIndexOf(" b/");
  if (split === -1) return { oldPath: null, path: null };
  return {
    oldPath: cleanPath(rest.slice(0, split)),
    path: cleanPath(rest.slice(split + 1)),
  };
}

export function parseUnifiedDiff(raw: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  const startFile = (path: string | null, oldPath: string | null): DiffFile => {
    const next: DiffFile = {
      path: path ?? oldPath ?? "(unknown file)",
      oldPath,
      renamed: !!oldPath && oldPath !== path,
      deleted: false,
      binary: false,
      hunks: [],
    };
    files.push(next);
    hunk = null;
    return next;
  };

  for (const line of raw.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const { oldPath, path } = pathsFromGitHeader(line);
      file = startFile(path, oldPath);
      continue;
    }

    if (line.startsWith("Binary files ")) {
      if (file) file.binary = true;
      hunk = null;
      continue;
    }

    if (line.startsWith("rename from ")) {
      if (!file) file = startFile(null, null);
      if (file) {
        file.oldPath = cleanPath(line.slice("rename from ".length));
        file.renamed = true;
      }
      continue;
    }
    if (line.startsWith("rename to ")) {
      if (file) file.path = cleanPath(line.slice("rename to ".length)) ?? file.path;
      file!.renamed = true;
      continue;
    }

    if (line.startsWith("--- ")) {
      const oldPath = cleanPath(line.slice(4));
      if (!file) file = startFile(null, oldPath);
      if (file && oldPath) file.oldPath = oldPath;
      continue;
    }
    if (line.startsWith("+++ ")) {
      const path = cleanPath(line.slice(4));
      if (!file) file = startFile(path, null);
      if (file && path) file.path = path;
      // `+++ /dev/null` is a deletion: review the old side under its old name.
      if (file && path === null) {
        file.deleted = true;
        file.path = file.oldPath ?? file.path;
      }
      continue;
    }

    const match = HUNK.exec(line);
    if (match) {
      if (!file) file = startFile(null, null);
      hunk = {
        header: line,
        oldStart: Number(match[1]),
        newStart: Number(match[3]),
        lines: [],
      };
      oldLine = Number(match[1]);
      newLine = Number(match[3]);
      file!.hunks.push(hunk);
      continue;
    }

    if (!file || !hunk) continue;

    if (line.startsWith("\\")) {
      hunk.lines.push({
        kind: "meta",
        text: line,
        oldLine: null,
        newLine: null,
      });
      continue;
    }

    // A diff never has a genuinely empty line inside a hunk; treat it as an
    // empty context line so truncated/pasted diffs still render.
    const marker = line === "" ? " " : line[0];
    const text = line === "" ? "" : line.slice(1);

    if (marker === "+") {
      hunk.lines.push({ kind: "add", text, oldLine: null, newLine });
      newLine += 1;
    } else if (marker === "-") {
      hunk.lines.push({ kind: "del", text, oldLine, newLine: null });
      oldLine += 1;
    } else if (marker === " ") {
      hunk.lines.push({ kind: "context", text, oldLine, newLine });
      oldLine += 1;
      newLine += 1;
    }
  }

  return files;
}

/** Flat lines of one side, in display order. */
export function sideLines(file: DiffFile, side: ReviewSide): DiffLine[] {
  const key = side === "new" ? "newLine" : "oldLine";
  return file.hunks.flatMap((h) => h.lines.filter((l) => l[key] != null));
}

export function lineAt(file: DiffFile, side: ReviewSide, line: number): DiffLine | null {
  for (const hunk of file.hunks) {
    for (const candidate of hunk.lines) {
      if ((side === "new" ? candidate.newLine : candidate.oldLine) === line) return candidate;
    }
  }
  return null;
}

/** Short, whitespace-trimmed nearby text stored with a note as its anchor. */
export function anchorFor(file: DiffFile, side: ReviewSide, line: number): string {
  const found = lineAt(file, side, line);
  return (found?.text ?? "").trim().slice(0, 160);
}

export interface Reanchored {
  line: number;
  endLine: number | null;
  orphan: boolean;
}

/**
 * Follow a note after an edit moves its line. Finds the stored anchor text on
 * the same side and picks the occurrence nearest the old position. If the code
 * is gone (anchor no longer present), the note stays on its old line and is
 * marked orphan so the UI can warn instead of silently pointing at the wrong code.
 */
export function reanchorNote(
  note: { side: ReviewSide; line: number; endLine?: number | null; anchor: string },
  file: DiffFile
): Reanchored {
  const lineKey = note.side === "new" ? "newLine" : "oldLine";
  const candidates = sideLines(file, note.side);
  if (candidates.length === 0) {
    return { line: note.line, endLine: note.endLine ?? null, orphan: true };
  }

  const anchor = note.anchor.trim();
  if (!anchor) {
    const present = candidates.some((l) => l[lineKey] === note.line);
    return { line: note.line, endLine: note.endLine ?? null, orphan: !present };
  }

  let best: { line: number; distance: number } | null = null;
  for (const candidate of candidates) {
    const text = candidate.text.trim();
    if (!text) continue;
    if (text !== anchor && !text.includes(anchor) && !anchor.includes(text)) continue;
    const number = candidate[lineKey] as number;
    const distance = Math.abs(number - note.line);
    if (!best || distance < best.distance) best = { line: number, distance };
  }

  if (!best) {
    return { line: note.line, endLine: note.endLine ?? null, orphan: true };
  }

  const delta = best.line - note.line;
  return {
    line: best.line,
    endLine: note.endLine != null ? note.endLine + delta : null,
    orphan: false,
  };
}

/** The exact batch text shown before sending notes to an agent. */
export function reviewPrompt(
  taskName: string,
  branch: string,
  notes: { file: string; side: ReviewSide; line: number; endLine?: number | null; text: string }[]
): string {
  const lines = [
    `Review notes for task "${taskName}" (${branch}):`,
    ...notes.map((n) => {
      const range = n.endLine != null && n.endLine !== n.line ? `-${n.endLine}` : "";
      return `- ${n.file}:${n.line}${range} (${n.side === "new" ? "new" : "old"} lines): ${n.text}`;
    }),
    "",
    "Please address these review notes. Do not commit or push.",
  ];
  return lines.join("\n");
}
