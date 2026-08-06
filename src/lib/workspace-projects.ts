/**
 * Project registry (Phase 4) - name + path. Selecting a project sets the
 * terminal working directory (terminal-cwd kv), which new terminals and
 * CLI agents already inherit.
 */
export const WORKSPACE_PROJECTS_KEY = "workspace-projects";
export const MAX_PROJECTS = 12;

export interface Project {
  id: string;
  name: string;
  path: string;
  updatedAt: string;
}

export interface ProjectsStore {
  v: 1;
  projects: Project[];
}

export function emptyProjectsStore(): ProjectsStore {
  return { v: 1, projects: [] };
}

export function parseProjectsStore(raw: string | null | undefined): ProjectsStore {
  if (raw == null || raw === "") return emptyProjectsStore();
  try {
    const data = JSON.parse(raw) as unknown;
    if (!data || typeof data !== "object" || Array.isArray(data)) return emptyProjectsStore();
    const obj = data as Record<string, unknown>;
    if (obj.v !== 1 || !Array.isArray(obj.projects)) return emptyProjectsStore();
    const projects: Project[] = [];
    for (const item of obj.projects) {
      if (!item || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      const id = typeof row.id === "string" ? row.id.trim() : "";
      const name = typeof row.name === "string" ? row.name.trim() : "";
      const path = typeof row.path === "string" ? row.path.trim() : "";
      const updatedAt = typeof row.updatedAt === "string" ? row.updatedAt : "";
      if (!id || !name || !path) continue;
      projects.push({ id, name, path, updatedAt });
      if (projects.length >= MAX_PROJECTS) break;
    }
    return { v: 1, projects };
  } catch {
    return emptyProjectsStore();
  }
}


export function serializeProjectsStore(store: ProjectsStore): string {
  return JSON.stringify({ v: 1 as const, projects: store.projects.slice(0, MAX_PROJECTS) });
}

export function upsertProject(
  store: ProjectsStore,
  project: Project
): { ok: true; store: ProjectsStore } | { ok: false; reason: "max-projects" | "empty" } {
  if (!project.name.trim() || !project.path.trim()) return { ok: false, reason: "empty" };
  const idx = store.projects.findIndex((p) => p.id === project.id);
  if (idx >= 0) {
    const projects = store.projects.map((p, i) => (i === idx ? project : p));
    return { ok: true, store: { v: 1, projects } };
  }
  if (store.projects.length >= MAX_PROJECTS) return { ok: false, reason: "max-projects" };
  return { ok: true, store: { v: 1, projects: [...store.projects, project] } };
}

export function deleteProject(
  store: ProjectsStore,
  id: string
): { ok: true; store: ProjectsStore } | { ok: false } {
  if (!store.projects.some((p) => p.id === id)) return { ok: false };
  return { ok: true, store: { v: 1, projects: store.projects.filter((p) => p.id !== id) } };
}

