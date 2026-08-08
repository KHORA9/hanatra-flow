import { useState, useEffect, useCallback } from "react";
import { Terminal, Globe, Youtube, Plus, Trash2, Loader2, Search, Aperture, Pencil, Check, Zap, X } from "lucide-react";
import { motion } from "framer-motion";
import { api } from "@/lib/api";
import {
  TOOL_OVERRIDES_KEY,
  parseToolOverrides,
  effectiveCliCommand,
} from "@/lib/tool-overrides";
import {
  BUILTIN_TOOLS,
  type BuiltinTool,
  type ToolKind,
} from "@/lib/builtin-tools";
import {
  WORKSPACE_TOOLS_KEY,
  parseWorkspaceTools,
} from "@/lib/workspace-tools";
import {
  WORKSPACE_LENS_KEY,
  SOFT_START_STAGGER_MS,
  type LensId,
  parseWorkspaceLens,
  toolMatchesLens,
  planSoftStart,
  shouldRunSoftStartEnter,
  isEditableKeyTarget,
} from "@/lib/workspace-lens";
import { useWorkspaceStore } from "@/stores/workspace-store";

type Tool =
  | BuiltinTool
  | {
      id: string;
      name: string;
      kind: ToolKind;
      target: string;
      builtin?: boolean;
    };

const LENS_CHIPS: { id: LensId; label: string }[] = [
  { id: "all", label: "All" },
  { id: "code", label: "Code" },
  { id: "research", label: "Research" },
  { id: "chat", label: "Chat" },
];

const KIND_META: Record<ToolKind, { label: string; icon: typeof Terminal }> = {
  cli: { label: "CLI Agents", icon: Terminal },
  web: { label: "Web Chat", icon: Globe },
  research: { label: "Research", icon: Youtube },
};

export function LauncherPanelContent() {
  const openPanel = useWorkspaceStore((s) => s.openPanel);
  const [custom, setCustom] = useState<Tool[]>([]);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [lens, setLens] = useState<LensId>("all");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editVal, setEditVal] = useState("");
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<{ name: string; kind: ToolKind; target: string }>({
    name: "",
    kind: "cli",
    target: "",
  });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { value } = await api.getSetting(WORKSPACE_TOOLS_KEY);
        if (!cancelled) setCustom(parseWorkspaceTools(value));
      } catch {
        if (!cancelled) setCustom([]);
      }
      try {
        const { value } = await api.getSetting(TOOL_OVERRIDES_KEY);
        if (!cancelled) setOverrides(parseToolOverrides(value));
      } catch {
        if (!cancelled) setOverrides({});
      }
      try {
        const { value } = await api.getSetting(WORKSPACE_LENS_KEY);
        if (!cancelled) setLens(parseWorkspaceLens(value).activeId);
      } catch {
        if (!cancelled) setLens("all");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const persist = (next: Tool[]) => {
    setCustom(next);
    api.saveSetting(WORKSPACE_TOOLS_KEY, JSON.stringify(next)).catch(() => {});
  };

  const persistLens = (next: LensId) => {
    setLens(next);
    api.saveSetting(WORKSPACE_LENS_KEY, JSON.stringify({ activeId: next })).catch(() => {});
  };

  // A CLI tool's effective command is the user's override (reconciled with their
  // actual PATH) when set, otherwise the built-in best-guess binary name.
  const effectiveTarget = (t: Tool) =>
    effectiveCliCommand(t.id, t.target, overrides);

  const persistOverrides = (next: Record<string, string>) => {
    setOverrides(next);
    api.saveSetting(TOOL_OVERRIDES_KEY, JSON.stringify(next)).catch(() => {});
  };

  const runSoftStart = useCallback(
    (id: LensId) => {
      if (id === "all") return;
      const panels = useWorkspaceStore.getState().panels;
      const plan = planSoftStart(id, panels, {
        claudeCmd: effectiveCliCommand("b-claude", "claude", overrides),
      });
      // Focus/restore Deck first (singleton); pack panels stagger after so Deck leads.
      if (plan.focusLauncher) openPanel("launcher");
      plan.steps.forEach((step, i) => {
        const delay = (plan.focusLauncher ? i + 1 : i) * SOFT_START_STAGGER_MS;
        window.setTimeout(() => openPanel(step.type, step.meta), delay);
      });
    },
    [openPanel, overrides]
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter") return;
      const state = useWorkspaceStore.getState();
      const active = state.panels.find((p) => p.id === state.activePanelId);
      if (
        !shouldRunSoftStartEnter({
          lens,
          isEditableTarget: isEditableKeyTarget(e.target),
          activePanelType: active?.type ?? null,
        })
      ) {
        return;
      }
      // Deck may be inactive/minimized — still soft-start (focusLauncher restores it).
      e.preventDefault();
      runSoftStart(lens);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lens, runSoftStart]);

  const startEdit = (t: Tool) => {
    setEditingId(t.id);
    setEditVal(effectiveTarget(t));
  };

  const saveEdit = (t: Tool) => {
    const next = { ...overrides, [t.id]: editVal.trim() };
    persistOverrides(next);
    setEditingId(null);
    setEditVal("");
  };

  const launch = (t: Tool) => {
    if (t.kind === "cli") openPanel("terminal", { cmd: effectiveTarget(t), title: t.name });
    else openPanel("webview", { url: t.target });
  };

  const addTool = () => {
    const name = draft.name.trim();
    let target = draft.target.trim();
    if (!name) return;
    if (draft.kind !== "cli") {
      if (!target) return;
      if (!/^https?:\/\//i.test(target)) target = `https://${target}`;
    }
    persist([...custom, { id: `c-${Date.now()}`, name, kind: draft.kind, target }]);
    setDraft({ name: "", kind: "cli", target: "" });
    setAdding(false);
  };

  const removeTool = (id: string) => persist(custom.filter((t) => t.id !== id));

  const all = [...BUILTIN_TOOLS, ...custom];
  const match = (t: Tool) =>
    t.name.toLowerCase().includes(query.toLowerCase()) ||
    t.target.toLowerCase().includes(query.toLowerCase());
  const lensFiltered = all.filter((t) => toolMatchesLens(t.kind, lens));
  const filtered = query.trim() ? lensFiltered.filter(match) : lensFiltered;

  const groups: ToolKind[] = ["cli", "web", "research"];

  return (
    <div className="flex h-full flex-col p-4">
      {/* Brand header with enhanced visual hierarchy */}
      <div className="mb-5 flex items-center gap-3 animate-slide-up">
        <div className="relative">
          <Aperture size={24} className="brand-mark text-brass-200 animate-glow-pulse" />
          <div className="absolute inset-0 animate-pulse-ring rounded-full" />
        </div>
        <div>
          <p className="brand-wordmark text-[16px] tracking-[0.35em]">HANATRA</p>
          <p className="text-[10px] text-[var(--fg-faint)] mt-0.5">Command Deck — launch any tool instantly</p>
        </div>
      </div>

      {/* Workspace lens chips with improved interaction */}
      <div className="mb-4 flex items-center gap-1.5 flex-wrap">
        {LENS_CHIPS.map((chip) => (
          <motion.button
            key={chip.id}
            type="button"
            onClick={() => persistLens(chip.id)}
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.95 }}
            className={`rounded-lg px-3 py-1.5 text-[10px] uppercase tracking-wider font-medium transition-all duration-200 border ${
              lens === chip.id
                ? "bg-[var(--accent-dim)] text-[var(--accent-text)] border-[var(--accent)]/30 glow-soft"
                : "text-[var(--fg-faint)] border-transparent hover:bg-white/[0.06] hover:text-[var(--fg-muted)] hover:border-[var(--line)]"
            }`}
          >
            {chip.label}
          </motion.button>
        ))}
        {lens !== "all" && (
          <motion.span 
            initial={{ opacity: 0, x: -8 }}
            animate={{ opacity: 1, x: 0 }}
            className="ml-1 text-[10px] text-[var(--fg-faint)] flex items-center gap-1"
          >
            <Zap size={8} className="text-[var(--accent)]" /> Press Enter for soft start
          </motion.span>
        )}
      </div>

      {/* Enhanced search input */}
      <div className="mb-4 relative group">
        <div className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--fg-faint)] group-focus-within:text-[var(--accent)] transition-colors">
          <Search size={14} />
        </div>
        <input
          value={query}
          onChange={(e) => { setQuery(e.target.value); setSelected(0); }}
          placeholder="Filter tools by name or URL..."
          className="w-full pl-10 pr-4 py-2.5 rounded-lg bg-white/[0.06] border border-[var(--line)] text-[12px] text-[var(--fg)] placeholder:text-[var(--fg-faint)]/60 focus:outline-none focus:ring-2 focus:ring-[var(--accent-glow)] focus:border-transparent transition-all duration-200 group-hover:border-[var(--line-strong)]"
        />
        {query && (
          <motion.button
            initial={{ opacity: 0, scale: 0.8 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.8 }}
            onClick={() => setQuery("")}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--fg-faint)] hover:text-[var(--fg)] transition-colors"
          >
            <X size={12} />
          </motion.button>
        )}
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto scrollbar-ghost pr-1">
        {loading ? (
          <div className="flex items-center gap-2 px-1 py-4 text-[11px] text-[var(--fg-faint)] animate-pulse">
            <Loader2 size={12} className="animate-spin" /> Initializing Command Deck...
          </div>
        ) : filtered.length === 0 ? (
          <motion.div 
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            className="px-1 py-12 text-center"
          >
            <Aperture size={32} className="mx-auto mb-3 text-[var(--fg-faint)]/40" />
            <p className="text-[12px] text-[var(--fg-muted)]">No tools match your filter</p>
            {lens !== "all" && (
              <button
                type="button"
                onClick={() => persistLens("all")}
                className="mt-3 inline-flex items-center gap-1.5 text-[11px] text-[var(--accent-text)] hover:text-[var(--accent-strong)] transition-colors"
              >
                Show all tools
              </button>
            )}
          </motion.div>
        ) : (
          groups.map((kind) => {
            const items = filtered.filter((t) => t.kind === kind);
            if (items.length === 0) return null;
            const Meta = KIND_META[kind];
            return (
              <motion.div 
                key={kind}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.05 }}
              >
                <p className="mb-2.5 flex items-center gap-2 text-[10px] uppercase tracking-widest text-[var(--fg-faint)] font-medium">
                  <Meta.icon size={12} className="text-[var(--accent)]/70" /> 
                  <span>{Meta.label}</span>
                  <span className="ml-auto text-[9px] bg-white/[0.06] px-1.5 py-0.5 rounded-full">{items.length}</span>
                </p>
                <div className="grid grid-cols-2 gap-2">
                  {items.map((t, idx) => (
                    <motion.div
                      key={t.id}
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: idx * 0.03 }}
                      whileHover={{ scale: 1.02, y: -1 }}
                      className="group relative flex items-center gap-2.5 rounded-xl bg-white/[0.04] px-3 py-2.5 border border-transparent hover:border-[var(--line)] hover:bg-white/[0.06] transition-all duration-200 hover-lift"
                    >
                      {editingId === t.id ? (
                        <div className="flex flex-1 items-center gap-1">
                          <input
                            autoFocus
                            value={editVal}
                            onChange={(e) => setEditVal(e.target.value)}
                            onKeyDown={(e) => { if (e.key === "Enter") saveEdit(t); if (e.key === "Escape") setEditingId(null); }}
                            placeholder="command on your PATH"
                            className="flex-1 rounded bg-white/[0.06] px-1.5 py-1 text-[11px] text-[var(--fg)] placeholder:text-[var(--fg-faint)]/60 focus:outline-none"
                          />
                          <button onClick={() => saveEdit(t)} className="text-emerald-400/70 hover:text-emerald-400" title="Save command">
                            <Check size={12} />
                          </button>
                        </div>
                      ) : (
                        <>
                          <button onClick={() => launch(t)} className="flex flex-1 flex-col items-start text-left">
                            <span className="text-[12px] text-[var(--fg)]">{t.name}</span>
                            <span className="truncate text-[10px] text-[var(--fg-faint)]">
                              {t.kind === "cli" ? (effectiveTarget(t) || "shell") : t.target.replace(/^https?:\/\//, "")}
                            </span>
                          </button>
                          {t.kind === "cli" && (
                            <button
                              onClick={() => startEdit(t)}
                              className="text-[var(--fg-faint)] opacity-0 transition-opacity hover:text-brass-200/90 group-hover:opacity-100"
                              title="Edit launch command"
                            >
                              <Pencil size={11} />
                            </button>
                          )}
                          {!t.builtin && (
                            <motion.button
                              initial={{ opacity: 0, scale: 0.8 }}
                              animate={{ opacity: 1, scale: 1 }}
                              whileHover={{ scale: 1.1 }}
                              whileTap={{ scale: 0.9 }}
                              onClick={() => removeTool(t.id)}
                              className="text-[var(--fg-faint)] opacity-0 transition-opacity hover:text-red-400/80 group-hover:opacity-100 p-1 hover:bg-red-500/10 rounded"
                              title="Remove tool"
                            >
                              <Trash2 size={11} />
                            </motion.button>
                          )}
                        </>
                      )}
                    </motion.div>
                  ))}
                </div>
              </motion.div>
            );
          })
        )}
      </div>

      {/* Add custom tool - Enhanced with motion */}
      {adding ? (
        <motion.div 
          initial={{ opacity: 0, y: 8, height: 0 }}
          animate={{ opacity: 1, y: 0, height: "auto" }}
          exit={{ opacity: 0, y: -8, height: 0 }}
          className="mt-3 space-y-2 rounded-xl bg-white/[0.06] border border-[var(--line)] p-3"
        >
          <div className="flex gap-1.5">
            <input
              autoFocus
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              placeholder="Name"
              className="flex-1 rounded-md bg-white/[0.06] px-2.5 py-1.5 text-[11px] text-[var(--fg)] placeholder:text-[var(--fg-faint)]/60 focus:outline-none"
            />
            <select
              value={draft.kind}
              onChange={(e) => setDraft({ ...draft, kind: e.target.value as ToolKind })}
              className="rounded-md bg-white/[0.06] px-2 py-1.5 text-[11px] text-[var(--fg)] focus:outline-none"
            >
              <option value="cli">CLI</option>
              <option value="web">Web</option>
              <option value="research">Research</option>
            </select>
          </div>
          <input
            value={draft.target}
            onChange={(e) => setDraft({ ...draft, target: e.target.value })}
            onKeyDown={(e) => { if (e.key === "Enter") addTool(); }}
            placeholder={draft.kind === "cli" ? "Command (e.g. opencode)" : "URL (e.g. chat.z.ai)"}
            className="w-full rounded-md bg-white/[0.06] px-2.5 py-1.5 text-[11px] text-[var(--fg)] placeholder:text-[var(--fg-faint)]/60 focus:outline-none"
          />
          <div className="flex gap-2 pt-1">
            <motion.button
              onClick={addTool}
              disabled={!draft.name.trim() || (draft.kind !== "cli" && !draft.target.trim())}
              whileHover={{ scale: draft.name.trim() && (draft.kind === "cli" || draft.target.trim()) ? 1.02 : 1 }}
              whileTap={{ scale: draft.name.trim() && (draft.kind === "cli" || draft.target.trim()) ? 0.98 : 1 }}
              className="flex-1 rounded-lg bg-[var(--accent-dim)] px-3 py-2 text-[11px] font-medium text-[var(--accent-text)] border border-[var(--accent)]/20 transition-all hover:bg-[var(--accent)]/20 disabled:opacity-30 disabled:cursor-not-allowed"
            >
              Add Tool
            </motion.button>
            <motion.button
              onClick={() => { setAdding(false); setDraft({ name: "", kind: "cli", target: "" }); }}
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              className="rounded-lg px-3 py-2 text-[11px] font-medium text-[var(--fg-faint)] hover:text-[var(--fg-muted)] hover:bg-white/[0.06] transition-colors"
            >
              Cancel
            </motion.button>
          </div>
        </motion.div>
      ) : (
        <motion.button
          onClick={() => setAdding(true)}
          whileHover={{ scale: 1.01, y: -1 }}
          whileTap={{ scale: 0.99 }}
          className="mt-3 w-full flex items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--line)] py-2.5 text-[11px] font-medium text-[var(--fg-faint)] transition-all hover:border-[var(--accent)]/30 hover:bg-[var(--accent-dim)]/20 hover:text-[var(--accent-text)]"
        >
          <Plus size={12} /> 
          <span>Add custom tool</span>
        </motion.button>
      )}
    </div>
  );
}
