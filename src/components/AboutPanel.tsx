import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Aperture, RefreshCw, Download } from "lucide-react";
import { useUpdater } from "@/lib/use-updater";

/**
 * Phase 5 brand surface: mark + version + attribution. Version comes from
 * the backend /health (CARGO_PKG_VERSION = 0.1.0).
 */
export function AboutPanel() {
  const [version, setVersion] = useState(String.fromCharCode(8230));
  const { status, checkForUpdates, installUpdate } = useUpdater();

  useEffect(() => {
    let cancelled = false;
    void api.health()
      .then((h) => { if (!cancelled) setVersion(h.version); })
      .catch(() => { if (!cancelled) setVersion("dev"); });
    return () => { cancelled = true; };
  }, []);

  return (
    <div className="mt-4 rounded-lg border border-[var(--line)] p-3">
      <div className="flex items-center gap-3">
        <Aperture size={18} className="text-peach-400/80" />
        <div>
          <p className="text-[12px] text-[var(--fg)]">HANATRA Flow</p>
          <p className="text-[10px] text-[var(--fg-faint)]">v{version} | HANATRA LIMITED | MIT licence</p>
        </div>
      </div>
      <p className="mt-2 text-[10px] leading-relaxed text-[var(--fg-faint)]">
        Local-first context-switching overlay: terminals, webviews, chat and
        agent workspaces in one frameless surface. Keys stay on this machine.
      </p>

      {/* Updates */}
      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--line)] pt-3">
        {status.state === "idle" && (
          <button
            type="button"
            onClick={() => void checkForUpdates()}
            className="flex items-center gap-1.5 rounded-md bg-white/[0.06] px-2.5 py-1.5 text-[11px] text-[var(--fg-muted)] transition-colors hover:text-[var(--fg)]"
          >
            <RefreshCw size={12} />
            Check for updates
          </button>
        )}
        {status.state === "checking" && (
          <span className="text-[11px] text-[var(--fg-faint)]">Checking for updates…</span>
        )}
        {status.state === "up-to-date" && (
          <span className="text-[11px] text-emerald-400/80">You're up to date.</span>
        )}
        {status.state === "available" && (
          <>
            <span className="text-[11px] text-peach-400/80">
              Update available: v{status.update.version}
            </span>
            <button
              type="button"
              onClick={() => void installUpdate()}
              className="flex items-center gap-1.5 rounded-md bg-peach-500/10 px-2.5 py-1.5 text-[11px] text-peach-400/80 transition-colors hover:bg-peach-500/20"
            >
              <Download size={12} />
              Download &amp; install
            </button>
          </>
        )}
        {status.state === "downloading" && (
          <span className="text-[11px] text-[var(--fg-faint)]">Downloading update…</span>
        )}
        {status.state === "error" && (
          <span className="text-[11px] text-red-400/80">Update check failed: {status.message}</span>
        )}
      </div>
    </div>
  );
}
