import { useState, useEffect, useCallback } from "react";
import { Terminal, Globe, Youtube, Plus, Trash2, Loader2, Search, Rocket, Pencil, Check } from "lucide-react";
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
    <div className="flex h-full flex-col p-3">
      {/* Header + search */}
      <div className="mb-3 flex items-center gap-2">
        <Rocket size={13} className="text-indigo-400/70" />
        <p className="text-[12px] text-[#e8e6e3]">Command Deck</p>
        <span className="text-[10px] text-[#4a4854]">launch any tool without leaving here</span>
      </div>

      {/* Workspace lens chips */}
      <div className="mb-3 flex items-center gap-1">
        {LENS_CHIPS.map((chip) => (
          <button
            key={chip.id}
            type="button"
            onClick={() => persistLens(chip.id)}
            className={`rounded-md px-2 py-1 text-[10px] uppercase tracking-wider transition-colors ${
              lens === chip.id
                ? "bg-indigo-500/15 text-indigo-300/90"
                : "text-[#4a4854] hover:bg-white/[0.03] hover:text-[#7a7880]"
            }`}
          >
            {chip.label}
          </button>
        ))}
        {lens !== "all" && (
          <span className="ml-1 text-[10px] text-[#4a4854]">Enter soft start</span>
        )}
      </div>

      <div className="mb-3 flex items-center gap-2 rounded-lg bg-white/[0.03] px-3 py-2">
        <Search size={12} className="text-[#4a4854]" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter tools..."
          className="flex-1 bg-transparent text-[12px] text-[#e8e6e3] placeholder:text-[#4a4854] focus:outline-none"
        />
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto scrollbar-ghost">
        {loading ? (
          <div className="flex items-center gap-2 px-1 text-[11px] text-[#4a4854]">
            <Loader2 size={11} className="animate-spin" /> loading deck
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-1 py-8 text-center">
            <p className="text-[12px] text-[#4a4854]">Nothing in this lens</p>
            <button
              type="button"
              onClick={() => persistLens("all")}
              className="mt-2 text-[11px] text-indigo-400/80 hover:text-indigo-300"
            >
              Show All
            </button>
          </div>
        ) : (
          groups.map((kind) => {
            const items = filtered.filter((t) => t.kind === kind);
            if (items.length === 0) return null;
            const Meta = KIND_META[kind];
            return (
              <div key={kind}>
                <p className="mb-2 flex items-center gap-1.5 text-[10px] uppercase tracking-widest text-[#4a4854]">
                  <Meta.icon size={11} /> {Meta.label}
                </p>
                <div className="grid grid-cols-2 gap-1.5">
                  {items.map((t) => (
                    <div
                      key={t.id}
                      className="group flex items-center gap-2 rounded-lg bg-white/[0.02] px-2.5 py-2 transition-colors hover:bg-white/[0.05]"
                    >
                      {editingId === t.id ? (
                        <div className="flex flex-1 items-center gap-1">
                          <input
                            autoFocus
                            value={editVal}
                            onChange={(e) => setEditVal(e.target.value)}
                            onKeyDown={(e) => { if (e.key === "Enter") saveEdit(t); if (e.key === "Escape") setEditingId(null); }}
                            placeholder="command on your PATH"
                            className="flex-1 rounded bg-white/[0.05] px-1.5 py-1 text-[11px] text-[#e8e6e3] placeholder:text-[#4a4854]/60 focus:outline-none"
                          />
                          <button onClick={() => saveEdit(t)} className="text-emerald-400/70 hover:text-emerald-400" title="Save command">
                            <Check size={12} />
                          </button>
                        </div>
                      ) : (
                        <>
                          <button onClick={() => launch(t)} className="flex flex-1 flex-col items-start text-left">
                            <span className="text-[12px] text-[#e8e6e3]">{t.name}</span>
                            <span className="truncate text-[10px] text-[#4a4854]">
                              {t.kind === "cli" ? (effectiveTarget(t) || "shell") : t.target.replace(/^https?:\/\//, "")}
                            </span>
                          </button>
                          {t.kind === "cli" && (
                            <button
                              onClick={() => startEdit(t)}
                              className="text-[#4a4854] opacity-0 transition-opacity hover:text-indigo-400/80 group-hover:opacity-100"
                              title="Edit launch command"
                            >
                              <Pencil size={11} />
                            </button>
                          )}
                          {!t.builtin && (
                            <button
                              onClick={() => removeTool(t.id)}
                              className="text-[#4a4854] opacity-0 transition-opacity hover:text-red-400/80 group-hover:opacity-100"
                              title="Remove"
                            >
                              <Trash2 size={11} />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Add custom tool */}
      {adding ? (
        <div className="mt-2 space-y-1.5 rounded-lg bg-white/[0.02] p-2.5">
          <div className="flex gap-1.5">
            <input
              autoFocus
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              placeholder="Name"
              className="flex-1 rounded-md bg-white/[0.03] px-2.5 py-1.5 text-[11px] text-[#e8e6e3] placeholder:text-[#4a4854]/60 focus:outline-none"
            />
            <select
              value={draft.kind}
              onChange={(e) => setDraft({ ...draft, kind: e.target.value as ToolKind })}
              className="rounded-md bg-white/[0.03] px-2 py-1.5 text-[11px] text-[#e8e6e3] focus:outline-none"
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
            className="w-full rounded-md bg-white/[0.03] px-2.5 py-1.5 text-[11px] text-[#e8e6e3] placeholder:text-[#4a4854]/60 focus:outline-none"
          />
          <div className="flex gap-1.5">
            <button
              onClick={addTool}
              disabled={!draft.name.trim() || (draft.kind !== "cli" && !draft.target.trim())}
              className="rounded-md bg-indigo-500/10 px-3 py-1.5 text-[11px] text-indigo-400/80 transition-colors hover:bg-indigo-500/20 disabled:opacity-30"
            >
              Add
            </button>
            <button
              onClick={() => { setAdding(false); setDraft({ name: "", kind: "cli", target: "" }); }}
              className="rounded-md px-2 py-1.5 text-[11px] text-[#4a4854] hover:text-[#7a7880]"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button
          onClick={() => setAdding(true)}
          className="mt-2 flex items-center justify-center gap-1.5 rounded-lg py-2 text-[11px] text-[#4a4854] transition-colors hover:bg-white/[0.03] hover:text-[#7a7880]"
        >
          <Plus size={11} /> Add tool
        </button>
      )}
    </div>
  );
}
