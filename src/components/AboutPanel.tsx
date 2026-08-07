import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Aperture } from "lucide-react";

/**
 * Phase 5 brand surface: mark + version + attribution. Version comes from
 * the backend /health (CARGO_PKG_VERSION = 0.1.0).
 */
export function AboutPanel() {
  const [version, setVersion] = useState(String.fromCharCode(8230));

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
        <Aperture size={18} className="text-amber-400/80" />
        <div>
          <p className="text-[12px] text-[var(--fg)]">HANATRA Flow</p>
          <p className="text-[10px] text-[var(--fg-faint)]">v{version} | HANATRA LIMITED | MIT licence</p>
        </div>
      </div>
      <p className="mt-2 text-[10px] leading-relaxed text-[var(--fg-faint)]">
        Local-first context-switching overlay: terminals, webviews, chat and
        agent workspaces in one frameless surface. Keys stay on this machine.
      </p>
    </div>
  );
}
