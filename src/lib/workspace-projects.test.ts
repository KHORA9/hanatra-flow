import { describe, it, expect } from "vitest";
import {
  emptyProjectsStore,
  parseProjectsStore,
  serializeProjectsStore,
  upsertProject,
  deleteProject,
  type Project,
} from "./workspace-projects";

const P: Project = { id: "p1", name: "Flow", path: "D:\\HANATRA\\hanatra-flow-clone", updatedAt: "2026-01-01" };

describe("projects", () => {
  it("upsert adds + updates; delete removes", () => {
    let store = emptyProjectsStore();
    const r1 = upsertProject(store, P);
    if (!r1.ok) throw new Error("upsert failed");
    store = r1.store;
    expect(store.projects).toHaveLength(1);
    const r2 = upsertProject(store, { ...P, path: "D:\\other" });
    if (!r2.ok) throw new Error("upsert failed");
    expect(r2.store.projects[0].path).toBe("D:\\other");
    const d = deleteProject(r2.store, P.id);
    if (!d.ok) throw new Error("delete failed");
    expect(d.store.projects).toHaveLength(0);
  });

  it("rejects empty name/path", () => {
    expect(upsertProject(emptyProjectsStore(), { ...P, name: "  " }).ok).toBe(false);
    expect(upsertProject(emptyProjectsStore(), { ...P, path: "" }).ok).toBe(false);
  });

  it("parse/serialize round-trips and tolerates garbage", () => {
    let store = emptyProjectsStore();
    const r = upsertProject(store, P);
    if (r.ok) store = r.store;
    const parsed = parseProjectsStore(serializeProjectsStore(store));
    expect(parsed.projects[0].path).toBe("D:\\HANATRA\\hanatra-flow-clone");
    expect(parseProjectsStore("junk")).toEqual(emptyProjectsStore());
    expect(parseProjectsStore(null)).toEqual(emptyProjectsStore());
  });
});

