import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { api } from "@/lib/api";

interface GitStatus {
  ok: boolean;
  branch?: string;
  dirty?: number;
  error?: string;
}

const IS_TAURI =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/**
 * Phase 4 git pulse: read-only branch + dirty-count statusline for the
 * terminal working directory. Polls every 30s; never blocks (async IPC).
 */
export function GitPulse() {
  const [status, setStatus] = useState<GitStatus | null>(null);

  useEffect(() => {
    if (!IS_TAURI) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const poll = async () => {
      try {
        const { value } = await api.getSetting("terminal-cwd");
        const dir = value || "";
        if (!dir) {
          if (!cancelled) setStatus(null);
          return;
        }
        const s = await invoke<GitStatus>("cmd_git_status", { dir });
        if (!cancelled) setStatus(s);
      } catch {
        if (!cancelled) setStatus(null);
      }
    };
    void poll();
    timer = setInterval(() => { void poll(); }, 30000);
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, []);

  if (!status || !status.ok || !status.branch) return null;
  return (
    <div
      className="pointer-events-none absolute bottom-4 left-4 z-30 flex items-center gap-2 rounded-full bg-black/40 px-2.5 py-1 font-mono text-[10px] text-[var(--fg-muted)] backdrop-blur-sm"
      title="Git status of the terminal working directory"
    >
      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400/70" />
      <span>{status.branch}</span>
      {status.dirty ? <span className="text-amber-400/80">{status.dirty} dirty</span> : null}
    </div>
  );
}

