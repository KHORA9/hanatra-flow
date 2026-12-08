import { useState, useEffect, useRef, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { Bookmark, StickyNote, Layers, Clipboard, Terminal, MessageSquare, Globe, BookOpen, Settings, Rocket, Radar, PanelsTopLeft, Moon } from "lucide-react";
import { api } from "@/lib/api";
import type { PanelType } from "@/stores/workspace-store";

const NOTES_KEY = "workspace-notes";
const CLIPS_KEY = "workspace-clips";
const BOOKMARKS_KEY = "research-bookmarks";

const typeIcon: Record<PanelType, typeof Terminal> = {
  terminal: Terminal,
  chat: MessageSquare,
  webview: Globe,
  research: BookOpen,
  settings: Settings,
  launcher: Rocket,
  mission: Radar,
  task: PanelsTopLeft,
  tonight: Moon,
};

type SectionId = "research" | "notes" | "context" | "clipboard";

const EMPTY_PANELS: import("@/stores/workspace-store").PanelState[] = [];

export function RightRail() {
  const rightRailOpen = useWorkspaceStore((s) => s.rightRailOpen);
  const setRightRail = useWorkspaceStore((s) => s.setRightRail);
  const openPanel = useWorkspaceStore((s) => s.openPanel);
  const focusPanel = useWorkspaceStore((s) => s.focusPanel);
  const restorePanel = useWorkspaceStore((s) => s.restorePanel);
  const panels = useWorkspaceStore((s) =>
    s.rightRailOpen ? s.panels : EMPTY_PANELS
  );

  const [open, setOpen] = useState<SectionId | null>(null);
  const [note, setNote] = useState("");
  const [noteLoaded, setNoteLoaded] = useState(false);
  const [bookmarkCount, setBookmarkCount] = useState<number | null>(null);
  const [clips, setClips] = useState<string[]>([]);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Load persisted note + bookmark count when the rail opens.
  useEffect(() => {
    if (!rightRailOpen) return;
    let cancelled = false;
    (async () => {
      try {
        const { value } = await api.getSetting(NOTES_KEY);
        if (!cancelled) { setNote(value || ""); setNoteLoaded(true); }
      } catch {
        if (!cancelled) setNoteLoaded(true);
      }
      try {
        const { value } = await api.getSetting(BOOKMARKS_KEY);
        const list = value ? (JSON.parse(value) as unknown[]) : [];
        if (!cancelled) setBookmarkCount(Array.isArray(list) ? list.length : 0);
      } catch {
        if (!cancelled) setBookmarkCount(0);
      }
    })();
    return () => { cancelled = true; };
  }, [rightRailOpen]);

  // Clipboard history via a document copy listener, persisted to settings
  // (Phase 4: durable across sessions).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { value } = await api.getSetting(CLIPS_KEY);
        if (!cancelled) {
          const list = value ? (JSON.parse(value) as unknown[]) : [];
          if (Array.isArray(list)) setClips(list.filter((x): x is string => typeof x === "string"));
        }
      } catch { /* fresh */ }
    })();
    const onCopy = () => {
      const text = window.getSelection?.()?.toString().trim();
      if (!text) return;
      setClips((prev) => {
        const next = [text, ...prev.filter((c) => c !== text)].slice(0, 10);
        void api.saveSetting(CLIPS_KEY, JSON.stringify(next)).catch(() => {});
        return next;
      });
    };
    document.addEventListener("copy", onCopy);
    return () => {
      cancelled = true;
      document.removeEventListener("copy", onCopy);
    };
  }, []);

  // Debounced note persistence.
  const onNoteChange = useCallback((value: string) => {
    setNote(value);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      api.saveSetting(NOTES_KEY, value).catch(() => {});
    }, 500);
  }, []);

  const toggle = (id: SectionId) => setOpen((cur) => (cur === id ? null : id));

  const sections: { id: SectionId; icon: typeof Bookmark; label: string; desc: string }[] = [
    { id: "research", icon: Bookmark, label: "Research", desc: bookmarkCount === null ? "bookmarks" : `${bookmarkCount} bookmark${bookmarkCount === 1 ? "" : "s"}` },
    { id: "notes", icon: StickyNote, label: "Notes", desc: "Quick scratchpad" },
    { id: "context", icon: Layers, label: "Context", desc: `${panels.length} open panel${panels.length === 1 ? "" : "s"}` },
    { id: "clipboard", icon: Clipboard, label: "Clipboard", desc: clips.length ? `${clips.length} recent` : "Recent copies" },
  ];

  return (
    <>
      {/* Hairline trigger zone */}
      <div
        className="absolute inset-y-0 right-0 z-40 w-1 cursor-pointer hairline-right opacity-0 transition-opacity hover:opacity-100"
        onMouseEnter={() => setRightRail(true)}
      />

      {/* Rail panel */}
      <AnimatePresence>
        {rightRailOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 z-40"
              onClick={() => setRightRail(false)}
            />
            <motion.aside
              initial={{ x: 280, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              exit={{ x: 280, opacity: 0 }}
              transition={{ duration: 0.2, ease: "easeOut" }}
              className="glass absolute inset-y-0 right-0 z-50 flex w-[280px] flex-col pt-12 pb-4 px-3"
              onMouseLeave={() => setRightRail(false)}
            >
              <p className="mb-3 px-2 text-[10px] uppercase tracking-widest text-[var(--fg-faint)]">
                Workspace
              </p>
              <div className="flex-1 space-y-0.5 overflow-y-auto scrollbar-ghost">
                {sections.map((s) => (
                  <div key={s.id}>
                    <button
                      onClick={() => {
                        if (s.id === "research") { openPanel("research"); setRightRail(false); return; }
                        toggle(s.id);
                      }}
                      className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-white/[0.06]"
                    >
                      <s.icon size={14} strokeWidth={1.5} className="text-[var(--fg-muted)]" />
                      <div className="flex-1">
                        <div className="text-[12px] text-[var(--fg)]">{s.label}</div>
                        <div className="text-[10px] text-[var(--fg-faint)]">{s.desc}</div>
                      </div>
                    </button>

                    {/* Context: live list of open panels */}
                    {s.id === "context" && open === "context" && (
                      <div className="mb-1 ml-4 space-y-0.5 border-l border-[var(--line)] pl-2">
                        {panels.length === 0 ? (
                          <p className="px-2 py-1.5 text-[11px] text-[var(--fg-faint)]">No panels open</p>
                        ) : (
                          panels.map((p) => {
                            const Icon = typeIcon[p.type];
                            return (
                              <button
                                key={p.id}
                                onClick={() => { if (p.minimized) restorePanel(p.id); else focusPanel(p.id); }}
                                className="group flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-white/[0.06]"
                              >
                                <Icon size={11} className="text-[var(--fg-faint)] group-hover:text-peach-400/70" />
                                <span className="flex-1 truncate text-[11px] text-[var(--fg-muted)] group-hover:text-[var(--fg)]">{p.title}</span>
                                {p.minimized && <span className="text-[9px] text-[var(--fg-faint)]">min</span>}
                              </button>
                            );
                          })
                        )}
                      </div>
                    )}

                    {/* Clipboard: session copy history */}
                    {s.id === "clipboard" && open === "clipboard" && (
                      <div className="mb-1 ml-4 space-y-0.5 border-l border-[var(--line)] pl-2">
                        {clips.length === 0 ? (
                          <p className="px-2 py-1.5 text-[11px] text-[var(--fg-faint)]">Copy text to collect it here</p>
                        ) : (
                          clips.map((c, i) => (
                            <button
                              key={`${i}-${c.slice(0, 12)}`}
                              onClick={() => navigator.clipboard?.writeText(c).catch(() => {})}
                              className="block w-full truncate rounded-md px-2 py-1.5 text-left text-[11px] text-[var(--fg-muted)] transition-colors hover:bg-white/[0.06] hover:text-[var(--fg)]"
                              title="Click to copy again"
                            >
                              {c}
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {/* Quick note area (persistent, debounced save) */}
              <div className="mt-2 rounded-lg bg-white/[0.06] p-3">
                <p className="mb-1.5 text-[10px] uppercase tracking-widest text-[var(--fg-faint)]">
                  Quick Note
                </p>
                <textarea
                  value={note}
                  onChange={(e) => onNoteChange(e.target.value)}
                  disabled={!noteLoaded}
                  placeholder={noteLoaded ? "Jot something down..." : "loading..."}
                  className="h-20 w-full resize-none bg-transparent text-[12px] text-[var(--fg)] placeholder:text-[var(--fg-faint)] focus:outline-none disabled:opacity-50"
                />
              </div>
            </motion.aside>
          </>
        )}
      </AnimatePresence>
    </>
  );
}
