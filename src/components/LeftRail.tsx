import { motion, AnimatePresence } from "framer-motion";
import {
  useWorkspaceStore,
  type PanelState,
} from "@/stores/workspace-store";
import { Terminal, MessageSquare, Globe, BookOpen, FolderOpen, Rocket } from "lucide-react";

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
                <p className="mb-2 px-2 text-[10px] uppercase tracking-widest text-[#4a4854]">
                  Tools
                </p>
                <div className="space-y-0.5">
                  {tools.map((tool) => (
                    <button
                      key={tool.label}
                      onClick={() => { tool.action(); setLeftRail(false); }}
                      className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-[12px] text-[#7a7880] transition-colors hover:bg-white/[0.04] hover:text-[#e8e6e3]"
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
                  <p className="mb-2 px-2 text-[10px] uppercase tracking-widest text-[#4a4854]">
                    Active
                  </p>
                  <div className="space-y-0.5">
                    {activeSessions.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => bringToFront(p.id, p.minimized)}
                        className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left text-[11px] text-[#7a7880] transition-colors hover:bg-white/[0.04] hover:text-[#e8e6e3]"
                      >
                        <div
                          className={`h-1 w-1 shrink-0 rounded-full ${
                            p.minimized ? "bg-[#4a4854]" : "bg-emerald-400/60"
                          }`}
                        />
                        <span className="min-w-0 flex-1 truncate">{p.title}</span>
                        {p.minimized && (
                          <span className="shrink-0 text-[9px] text-[#4a4854]">min</span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Spacer */}
              <div className="flex-1" />

              {/* Project */}
              <div className="border-t border-white/[0.03] pt-3">
                <button className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-[12px] text-[#7a7880] transition-colors hover:bg-white/[0.04] hover:text-[#e8e6e3]">
                  <FolderOpen size={14} strokeWidth={1.5} />
                  HANATRA
                </button>
              </div>
            </motion.aside>
          </>
        )}
      </AnimatePresence>
    </>
  );
}
