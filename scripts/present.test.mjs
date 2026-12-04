// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { activeProjects, claim, handIn, problems, setProjects, tell, UNDO_MS } from "./present.mjs";

let dir = "";
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "present-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const done = { project: "TENANT", kind: "done", title: "It plays", checked: { state: "no" } };

it("refuses slides the director could not judge", () => {
  expect(problems(done)).toEqual([]);
  expect(problems({ ...done, title: "Fixed src/lib/foo.ts" }).join()).toMatch(/file/);
  expect(problems({ ...done, checked: { state: "yes" } }).join()).toMatch(/checked.by/);
  expect(problems({ ...done, points: [Array(70).fill("a").join(" ")] }).join()).toMatch(/limit/);
  const options = [{ name: "A", detail: "x" }, { name: "B", detail: "y" }];
  expect(problems({ project: "T", kind: "decision", title: "Which?", options }).join()).toMatch(/recommended/);
});

it("lets only the director's current projects present, three at most", () => {
  setProjects(["ZERO MERIDIAN", "TENANT", "HANATRA FLOW"].map((n) => `${n}=${dir}`), dir);
  handIn(done, dir);
  handIn({ ...done, project: "Zero-Meridian" }, dir);
  expect(() => handIn({ ...done, project: "HELLBORN" }, dir)).toThrow(/current projects/);
  expect(() => setProjects(["A", "B", "C", "D"].map((n) => `${n}=${dir}`), dir)).toThrow(/At most 3/);
  expect(activeProjects(dir)).toEqual(["ZERO MERIDIAN", "TENANT", "HANATRA FLOW"]);
});

it("gives an answer once, and only after the undo time", () => {
  const id = handIn(done, dir);
  const file = path.join(dir, id, "answer.json");
  fs.writeFileSync(file, JSON.stringify({ verdict: "rework", text: "slower", at: 1000 }));
  expect(claim(id, dir, 1000 + UNDO_MS - 1)).toBeNull();
  const a = claim(id, dir, 1000 + UNDO_MS);
  expect(tell(id, a, dir)).toContain('"slower"');
  expect(claim(id, dir, 1e15)).toBeNull();
});
