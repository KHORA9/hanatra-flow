import { describe, expect, it } from "vitest";
import {
  anchorFor,
  parseUnifiedDiff,
  reanchorNote,
  reviewPrompt,
  sideLines,
} from "./review";

const RENAME_DIFF = [
  "diff --git a/src/old.ts b/src/new.ts",
  "similarity index 80%",
  "rename from src/old.ts",
  "rename to src/new.ts",
  "index 1111111..2222222 100644",
  "--- a/src/old.ts",
  "+++ b/src/new.ts",
  "@@ -1,3 +1,4 @@",
  " const a = 1;",
  "-const b = 2;",
  "+const b = 3;",
  "+const c = 4;",
  " const d = 5;",
].join("\n");

const BINARY_DIFF = [
  "diff --git a/logo.png b/logo.png",
  "index 1111111..2222222 100644",
  "Binary files a/logo.png and b/logo.png differ",
].join("\n");

const NEW_FILE_DIFF = [
  "--- /dev/null",
  "+++ b/notes/todo.md",
  "@@ -0,0 +1,3 @@",
  "+first",
  "+second",
  "+third",
].join("\n");

const DELETE_FILE_DIFF = [
  "diff --git a/old.txt b/old.txt",
  "deleted file mode 100644",
  "--- a/old.txt",
  "+++ /dev/null",
  "@@ -1,2 +0,0 @@",
  "-gone",
  "-also gone",
].join("\n");

describe("parseUnifiedDiff", () => {
  it("parses a rename with both line number sides", () => {
    const [file] = parseUnifiedDiff(RENAME_DIFF);
    expect(file.path).toBe("src/new.ts");
    expect(file.oldPath).toBe("src/old.ts");
    expect(file.renamed).toBe(true);
    expect(file.hunks).toHaveLength(1);

    const added = file.hunks[0].lines.filter((l) => l.kind === "add");
    expect(added.map((l) => l.newLine)).toEqual([2, 3]);
    expect(added.map((l) => l.text)).toEqual(["const b = 3;", "const c = 4;"]);
    const deleted = file.hunks[0].lines.find((l) => l.kind === "del")!;
    expect(deleted.oldLine).toBe(2);
    expect(deleted.newLine).toBeNull();
    expect(sideLines(file, "new").map((l) => l.newLine)).toEqual([1, 2, 3, 4]);
    expect(sideLines(file, "old").map((l) => l.oldLine)).toEqual([1, 2, 3]);
  });

  it("flags binary files without inventing lines", () => {
    const [file] = parseUnifiedDiff(BINARY_DIFF);
    expect(file.binary).toBe(true);
    expect(file.hunks).toHaveLength(0);
    expect(file.path).toBe("logo.png");
  });

  it("parses an untracked new file with numbered additions", () => {
    const [file] = parseUnifiedDiff(NEW_FILE_DIFF);
    expect(file.deleted).toBe(false);
    expect(file.hunks[0].lines.map((l) => l.newLine)).toEqual([1, 2, 3]);
    expect(file.hunks[0].lines.every((l) => l.kind === "add")).toBe(true);
  });

  it("parses a deleted file on the old side", () => {
    const [file] = parseUnifiedDiff(DELETE_FILE_DIFF);
    expect(file.deleted).toBe(true);
    expect(file.path).toBe("old.txt");
    expect(sideLines(file, "old").map((l) => l.text)).toEqual(["gone", "also gone"]);
  });

  it("parses a large hunk without losing lines or numbers", () => {
    const additions = Array.from({ length: 4000 }, (_, i) => `+line ${i + 1}`).join("\n");
    const raw = `diff --git a/big.txt b/big.txt\n--- /dev/null\n+++ b/big.txt\n@@ -0,0 +1,4000 @@\n${additions}`;
    const [file] = parseUnifiedDiff(raw);
    expect(file.hunks[0].lines).toHaveLength(4000);
    expect(file.hunks[0].lines[0].newLine).toBe(1);
    expect(file.hunks[0].lines[3999].newLine).toBe(4000);
    expect(file.hunks[0].lines[3999].text).toBe("line 4000");
  });

  it("does not crash on a truncated diff", () => {
    const cut = RENAME_DIFF.split("\n").slice(0, 9).join("\n");
    const [file] = parseUnifiedDiff(cut);
    expect(file.path).toBe("src/new.ts");
    expect(file.hunks[0].lines.length).toBeGreaterThan(0);
  });
});

describe("reanchorNote", () => {
  it("follows code when lines are inserted above it", () => {
    const [file] = parseUnifiedDiff(
      [
        "diff --git a/a.ts b/a.ts",
        "--- a/a.ts",
        "+++ b/a.ts",
        "@@ -1,2 +1,3 @@",
        "+// new line",
        " const keep = 1;",
        " const other = 2;",
      ].join("\n")
    );
    const note = { side: "new" as const, line: 2, endLine: null, anchor: "const other = 2;" };
    expect(reanchorNote(note, file)).toEqual({ line: 3, endLine: null, orphan: false });
  });

  it("keeps the line but reports orphan when the code is gone", () => {
    const [file] = parseUnifiedDiff(RENAME_DIFF);
    const note = { side: "new" as const, line: 2, endLine: 3, anchor: "removed code" };
    expect(reanchorNote(note, file)).toEqual({ line: 2, endLine: 3, orphan: true });
  });

  it("uses nearby text as the stored anchor", () => {
    const [file] = parseUnifiedDiff(RENAME_DIFF);
    expect(anchorFor(file, "new", 2)).toBe("const b = 3;");
    expect(anchorFor(file, "new", 99)).toBe("");
  });
});

describe("reviewPrompt", () => {
  it("batches unresolved notes with file, range and side", () => {
    const text = reviewPrompt("Login fix", "flow/task/login-fix", [
      { file: "src/App.tsx", side: "new", line: 12, endLine: 14, text: "keep the timeout" },
      { file: "src/db.ts", side: "old", line: 3, text: "why remove this?" },
    ]);
    expect(text).toContain('task "Login fix" (flow/task/login-fix)');
    expect(text).toContain("- src/App.tsx:12-14 (new lines): keep the timeout");
    expect(text).toContain("- src/db.ts:3 (old lines): why remove this?");
    expect(text).toContain("Do not commit or push.");
  });
});
