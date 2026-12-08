import { motion, AnimatePresence } from "framer-motion";
import { useState, useEffect } from "react";
import {
  useWorkspaceStore,
  type PanelState,
} from "@/stores/workspace-store";
import { Terminal, MessageSquare, Globe, BookOpen, Rocket, FolderOpen, Plus, Trash2, Radar, PanelsTopLeft } from "lucide-react";
import { api } from "@/lib/api";
import {
  WORKSPACE_PROJECTS_KEY,
  type Project,
  parseProjectsStore,
  serializeProjectsStore,
  upsertProject,
  deleteProject,
} from "@/lib/workspace-projects";

const EMPTY_PANELS: PanelState[] = [];

export function LeftRail() {
  const leftRailOpen = useWorkspaceStore((s) => s.leftRailOpen);
  const setLeftRail = useWorkspaceStore((s) => s.setLeftRail);
  const openPanel = useWorkspaceStore((s) => s.openPanel);
  const focusPanel = useWorkspaceStore((s) => s.focusPanel);
  const restorePanel = useWorkspaceStore((s) => s.restorePanel);
  // Closed rail returns a stable empty ref so panel moves don't re-render it.
  const panels = useWorkspaceStore((s) =>
    s.leftRailOpen ? s.panels : EMPTY_PANELS
  );

  const tools = [
    { icon: Rocket, label: "Command Deck", action: () => openPanel("launcher") },
    { icon: PanelsTopLeft, label: "New Task", action: () => openPanel("task", { title: "Task Space" }) },
    { icon: Radar, label: "Mission Control", action: () => openPanel("mission") },
    { icon: Terminal, label: "Terminal", action: () => openPanel("terminal") },
    { icon: MessageSquare, label: "API Chat", action: () => openPanel("chat") },
    { icon: Globe, label: "Browser", action: () => openPanel("webview", { url: "https://chat.z.ai" }) },
    { icon: BookOpen, label: "Research", action: () => openPanel("research") },
  ];

  // Include minimized so restore works (mirror Glance / RightRail context).
  const activeSessions = panels;

  const bringToFront = (id: string, minimized: boolean) => {
    if (minimized) restorePanel(id);
    else focusPanel(id);
    setLeftRail(false);
  };
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectName, setProjectName] = useState("");
  const [projectPath, setProjectPath] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { value } = await api.getSetting(WORKSPACE_PROJECTS_KEY);
        if (!cancelled) setProjects(parseProjectsStore(value).projects);
      } catch { /* empty */ }
    })();
    return () => { cancelled = true; };
  }, []);

  const selectProject = async (project: Project) => {
    await api.saveSetting("terminal-cwd", project.path).catch(() => {});
    setLeftRail(false);
  };

  const addProject = async () => {
    const name = projectName.trim();
    const path = projectPath.trim();
    if (!name || !path) return;
    const project: Project = {
      id: `proj-${Date.now()}`,
      name,
      path,
      updatedAt: new Date().toISOString(),
    };
    const { value } = await api.getSetting(WORKSPACE_PROJECTS_KEY);
    const result = upsertProject(parseProjectsStore(value), project);
    if (result.ok) {
      await api.saveSetting(WORKSPACE_PROJECTS_KEY, serializeProjectsStore(result.store));
      setProjects(result.store.projects);
      setProjectName("");
      setProjectPath("");
    }
  };

  const removeProject = async (id: string) => {
    const { value } = await api.getSetting(WORKSPACE_PROJECTS_KEY);
    const result = deleteProject(parseProjectsStore(value), id);
    if (result.ok) {
      await api.saveSetting(WORKSPACE_PROJECTS_KEY, serializeProjectsStore(result.store));
      setProjects(result.store.projects);
    }
  };

  return (
    <>
      {/* Hairline trigger zone */}
      <div
        className="absolute inset-y-0 left-0 z-40 w-1 cursor-pointer hairline-left opacity-0 transition-opacity hover:opacity-100"
        onMouseEnter={() => setLeftRail(true)}
      />

      {/* Rail panel */}
      <AnimatePresence>
        {leftRailOpen && (
          <>
            {/* Backdrop (click to close) */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 z-40"
              onClick={() => setLeftRail(false)}
            />
            {/* Panel */}
            <motion.aside
              initial={{ x: -280, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              exit={{ x: -280, opacity: 0 }}
              transition={{ duration: 0.2, ease: "easeOut" }}
              className="glass absolute inset-y-0 left-0 z-50 flex w-[280px] flex-col pt-12 pb-4 px-3"
              onMouseLeave={() => setLeftRail(false)}
            >
              {/* Tools */}
              <div className="mb-6">
                <p className="mb-2 px-2 text-[10px] uppercase tracking-widest text-[var(--fg-faint)]">
                  Tools
                </p>
                <div className="space-y-0.5">
                  {tools.map((tool) => (
                    <button
                      key={tool.label}
                      onClick={() => { tool.action(); setLeftRail(false); }}
                      className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-[12px] text-[var(--fg-muted)] transition-colors hover:bg-white/[0.06] hover:text-[var(--fg)]"
                    >
                      <tool.icon size={14} strokeWidth={1.5} />
                      {tool.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Active Sessions */}
              {activeSessions.length > 0 && (
                <div className="mb-6">
                  <p className="mb-2 px-2 text-[10px] uppercase tracking-widest text-[var(--fg-faint)]">
                    Active
                  </p>
                  <div className="space-y-0.5">
                    {activeSessions.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => bringToFront(p.id, p.minimized)}
                        className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left text-[11px] text-[var(--fg-muted)] transition-colors hover:bg-white/[0.06] hover:text-[var(--fg)]"
                      >
                        <div
                          className={`h-1 w-1 shrink-0 rounded-full ${
                            p.minimized ? "bg-[#4a4854]" : "bg-emerald-400/60"
                          }`}
                        />
                        <span className="min-w-0 flex-1 truncate">{p.title}</span>
                        {p.minimized && (
                          <span className="shrink-0 text-[9px] text-[var(--fg-faint)]">min</span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Projects (Phase 4) */}
              <div className="border-t border-[var(--line)] pt-3">
                <p className="mb-1.5 px-2 text-[10px] uppercase tracking-widest text-[var(--fg-faint)]">Projects</p>
                <div className="mb-1.5 space-y-0.5">
                  {projects.length === 0 ? (
                    <p className="px-2 text-[10px] text-[var(--fg-faint)]">No projects yet</p>
                  ) : (
                    projects.map((project) => (
                      <div key={project.id} className="group flex items-center gap-1">
                        <button
                          onClick={() => void selectProject(project)}
                          className="min-w-0 flex-1 truncate rounded px-2 py-1 text-left text-[11px] text-[var(--fg-muted)] transition-colors hover:bg-white/[0.06] hover:text-[var(--fg)]"
                          title={project.path}
                        >
                          <FolderOpen size={12} strokeWidth={1.5} className="mr-1.5 inline" />
                          {project.name}
                        </button>
                        <button
                          type="button"
                          onClick={() => void removeProject(project.id)}
                          className="shrink-0 rounded p-0.5 text-[var(--fg-faint)] opacity-0 transition-opacity hover:text-rose-400/80 group-hover:opacity-100"
                          title="Remove project"
                        >
                          <Trash2 size={10} />
                        </button>
                      </div>
                    ))
                  )}
                </div>
                <div className="flex gap-1">
                  <input
                    value={projectName}
                    onChange={(e) => setProjectName(e.target.value)}
                    placeholder="Name"
                    className="w-0 min-w-0 flex-1 rounded bg-white/[0.06] px-1.5 py-1 text-[10px] text-[var(--fg)] placeholder:text-[var(--fg-faint)]/60 focus:outline-none"
                  />
                  <input
                    value={projectPath}
                    onChange={(e) => setProjectPath(e.target.value)}
                    placeholder="D:\path"
                    className="w-0 min-w-0 flex-1 rounded bg-white/[0.06] px-1.5 py-1 text-[10px] text-[var(--fg)] placeholder:text-[var(--fg-faint)]/60 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void addProject()}
                    disabled={!projectName.trim() || !projectPath.trim()}
                    className="shrink-0 rounded bg-white/[0.06] px-1.5 py-1 text-[var(--fg-muted)] hover:text-[var(--fg)] disabled:opacity-30"
                    title="Add project"
                  >
                    <Plus size={11} />
                  </button>
                </div>
              </div>
              <div className="flex-1" />
            </motion.aside>
          </>
        )}
      </AnimatePresence>
    </>
  );
}
