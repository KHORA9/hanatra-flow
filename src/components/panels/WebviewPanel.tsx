import { useState, useRef, useEffect, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Globe, Lock, ExternalLink, RefreshCw } from "lucide-react";
import {
  cinemaVeilDucksEmbed,
  shouldPaintEmbedVeil,
  type AtmospherePrefs,
} from "@/lib/workspace-atmosphere";
import { BUILTIN_TOOLS } from "@/lib/builtin-tools";
import { perfCount } from "@/lib/perf-probe";
import {
  isPanelObscuredByHigher,
  isTheaterDuckingEmbed,
  type PanelState,
  useWorkspaceStore,
} from "@/stores/workspace-store";

// Running inside the native Tauri shell? Only then can we spawn real child
// webviews. In a plain browser (vite dev / tests) we fall back to an <iframe>.
const IS_TAURI =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const QUICK_LINKS = BUILTIN_TOOLS.filter((t) => t.kind === "web").map((t) => ({
  label: t.id === "b-qwen" ? "Qwen" : t.name,
  url: t.target,
}));

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return trimmed;
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

function computeWebviewSurface(args: {
  panel: PanelState;
  panels: PanelState[];
  glanceMode: boolean;
  commandPaletteOpen: boolean;
  theaterMode: boolean;
  activePanelId: string | null;
  atmosphere: AtmospherePrefs;
}): boolean {
  const {
    panel: p,
    panels: all,
    glanceMode: g,
    commandPaletteOpen: pal,
    theaterMode: th,
    activePanelId: act,
    atmosphere: atm,
  } = args;
  if (p.minimized) return false;
  if (isPanelObscuredByHigher(p, all)) return false;
  if (g || pal) return false;
  if (isTheaterDuckingEmbed(th, p.id, act)) return false;
  if (cinemaVeilDucksEmbed(atm, act === p.id)) return false;
  return true;
}

export function WebviewPanelContent({ url, panelId }: { url?: string; panelId: string }) {
  const initial = normalizeUrl(url || "https://chat.z.ai");
  const [currentUrl, setCurrentUrl] = useState(initial);
  const [inputUrl, setInputUrl] = useState(initial);
  const [loadFailed, setLoadFailed] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const label = `wv-${panelId}`;

  // Primitive/boolean selectors — avoid `s.panels` array subscription so sibling
  // moves that don't change this embed's surface/obscure don't re-render.
  const geomKey = useWorkspaceStore((s) => {
    const p = s.panels.find((x) => x.id === panelId);
    return p ? `${p.x}:${p.y}:${p.width}:${p.height}:${p.zIndex}` : "";
  });
  const isActive = useWorkspaceStore((s) => s.activePanelId === panelId);
  const settling = useWorkspaceStore((s) => s.settlingPanelId === panelId);
  const layoutEpoch = useWorkspaceStore((s) => s.layoutEpoch);
  const obscured = useWorkspaceStore((s) => {
    const p = s.panels.find((x) => x.id === panelId);
    return p ? isPanelObscuredByHigher(p, s.panels) : true;
  });
  const theaterDuck = useWorkspaceStore((s) =>
    isTheaterDuckingEmbed(s.theaterMode, panelId, s.activePanelId)
  );
  const cinemaDuck = useWorkspaceStore((s) =>
    cinemaVeilDucksEmbed(s.atmosphere, s.activePanelId === panelId)
  );
  const surface = useWorkspaceStore((s) => {
    const p = s.panels.find((x) => x.id === panelId);
    if (!p) return false;
    return computeWebviewSurface({
      panel: p,
      panels: s.panels,
      glanceMode: s.glanceMode,
      commandPaletteOpen: s.commandPaletteOpen,
      theaterMode: s.theaterMode,
      activePanelId: s.activePanelId,
      atmosphere: s.atmosphere,
    });
  });
  // Mid-drag / snap-spring: keep HWND collapsed so it does not track mid-rect.
  const nativeLive = surface && !settling;
  const paintVeil = useWorkspaceStore((s) => {
    const p = s.panels.find((x) => x.id === panelId);
    if (!p) return false;
    const surf = computeWebviewSurface({
      panel: p,
      panels: s.panels,
      glanceMode: s.glanceMode,
      commandPaletteOpen: s.commandPaletteOpen,
      theaterMode: s.theaterMode,
      activePanelId: s.activePanelId,
      atmosphere: s.atmosphere,
    });
    return shouldPaintEmbedVeil(s.atmosphere, p.minimized, surf);
  });

  // When this panel is active and its embed is visible, focus the child webview
  // so typing lands in that site (tiled / non-overlapping embeds).
  useEffect(() => {
    if (!IS_TAURI || !isActive || obscured || !nativeLive) return;
    invoke("cmd_webview_focus", { label }).catch(() => {});
  }, [isActive, obscured, nativeLive, label]);

  const pushBounds = useCallback(
    (command: "cmd_webview_open" | "cmd_webview_set_bounds", extra?: Record<string, unknown>) => {
      const el = contentRef.current;
      if (!el || !IS_TAURI) return;
      const r = el.getBoundingClientRect();
      // Never push a zero-sized rect — that happens while the panel is hidden
      // (display:none) and would collapse the native overlay to nothing.
      if (r.width < 1 || r.height < 1) return;
      // WebView2 child HWNDs are positioned in physical pixels. Multiply CSS
      // rects by devicePixelRatio — Window.scale_factor() can disagree with
      // Chromium's DPR on Windows, which previously left overlays at ~½ size.
      const dpr = window.devicePixelRatio || 1;
      perfCount(command === "cmd_webview_open" ? "ipc.webviewOpen" : "ipc.webviewSetBounds");
      invoke(command, {
        label,
        x: Math.round(r.left * dpr),
        y: Math.round(r.top * dpr),
        width: Math.round(r.width * dpr),
        height: Math.round(r.height * dpr),
        ...extra,
      }).catch(() => {});
    },
    [label]
  );

  const collapseNative = useCallback(() => {
    if (!IS_TAURI) return;
    perfCount("ipc.webviewSetBounds");
    invoke("cmd_webview_set_bounds", { label, x: 0, y: 0, width: 0, height: 0 }).catch(() => {});
  }, [label]);

  // Create the child webview on mount, tear it down on unmount. Unmount now
  // only happens when the panel is truly closed — minimized panels stay
  // mounted (WorkspaceCanvas hides them with CSS), so the webview session
  // survives a minimize instead of being destroyed and reloaded.
  useEffect(() => {
    if (!IS_TAURI) return;
    // Defer past the panel entrance animation so getBoundingClientRect isn't
    // measured while the panel is still scaled by framer-motion.
    const timer = window.setTimeout(() => {
      pushBounds("cmd_webview_open", { url: currentUrl });
      // Re-sync once more after the entrance animation has fully settled so
      // the overlay exactly matches the panel's content region — only if this
      // panel is currently the surface; otherwise collapse immediately.
      window.setTimeout(() => {
        if (useWorkspaceStore.getState().panels.find((p) => p.id === panelId)) {
          const s = useWorkspaceStore.getState();
          const p = s.panels.find((x) => x.id === panelId);
          if (
            p &&
            s.settlingPanelId !== panelId &&
            computeWebviewSurface({
              panel: p,
              panels: s.panels,
              glanceMode: s.glanceMode,
              commandPaletteOpen: s.commandPaletteOpen,
              theaterMode: s.theaterMode,
              activePanelId: s.activePanelId,
              atmosphere: s.atmosphere,
            })
          ) {
            pushBounds("cmd_webview_set_bounds");
          } else {
            collapseNative();
          }
        }
      }, 250);
    }, 220);
    return () => {
      window.clearTimeout(timer);
      invoke("cmd_webview_close", { label }).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [label]);

  // Surface / settle / layout epoch: collapse mid-spring; otherwise double-rAF
  // + short safety push so HWND matches post-spring / post-palette rects.
  useEffect(() => {
    if (!IS_TAURI) return;
    if (!nativeLive) {
      collapseNative();
      return;
    }
    let cancelled = false;
    let safety: number | undefined;
    const raf1 = window.requestAnimationFrame(() => {
      const raf2 = window.requestAnimationFrame(() => {
        if (cancelled) return;
        pushBounds("cmd_webview_set_bounds");
        safety = window.setTimeout(() => {
          if (!cancelled) pushBounds("cmd_webview_set_bounds");
        }, 50);
      });
      // stash inner id on outer cleanup via cancelled flag only
      void raf2;
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf1);
      if (safety != null) window.clearTimeout(safety);
    };
  }, [nativeLive, layoutEpoch, geomKey, collapseNative, pushBounds]);

  // Follow layout changes inside the panel (rail toggles, url-bar wrapping).
  // Coalesce RO storms to one HWND push per frame.
  useEffect(() => {
    if (!IS_TAURI) return;
    const el = contentRef.current;
    if (!el) return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      if (!nativeLive) return;
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        pushBounds("cmd_webview_set_bounds");
      });
    });
    ro.observe(el);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [pushBounds, nativeLive]);

  // Keep the overlay glued to the panel when the main window is resized or the
  // display scale changes — the child webview does not auto-track its parent.
  useEffect(() => {
    if (!IS_TAURI) return;
    let raf = 0;
    const onResize = () => {
      if (!nativeLive) return;
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        pushBounds("cmd_webview_set_bounds");
      });
    };
    window.addEventListener("resize", onResize);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
    };
  }, [pushBounds, nativeLive]);

  const navigate = (raw: string) => {
    const next = normalizeUrl(raw);
    if (!next) return;
    setCurrentUrl(next);
    setInputUrl(next);
    setLoadFailed(false);
    if (IS_TAURI) {
      invoke("cmd_webview_navigate", { label, url: next }).catch(() => {});
    }
  };

  const openExternal = () => {
    window.open(currentUrl, "_blank");
  };

  return (
    <div className="flex h-full flex-col">
      {/* URL bar */}
      <div className="flex shrink-0 items-center gap-2 px-3 py-1.5" style={{ background: "rgba(255,255,255,0.02)" }}>
        <Lock size={10} className="text-[#4a4854]" />
        <input
          value={inputUrl}
          onChange={(e) => setInputUrl(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") navigate(inputUrl); }}
          className="flex-1 bg-transparent text-[11px] text-[#7a7880] focus:outline-none focus:text-[#e8e6e3]"
          spellCheck={false}
        />
        <button onClick={() => navigate(inputUrl)} className="text-[#4a4854] hover:text-[#7a7880]" title="Reload">
          <RefreshCw size={11} />
        </button>
        <button onClick={openExternal} className="text-[#4a4854] hover:text-[#7a7880]" title="Open in browser">
          <ExternalLink size={11} />
        </button>
      </div>

      {/* Content region. Native child HWND overlays this rect when surface.
          Cinema duck + atmosphere: transparent so AtmosphereLayer shows through
          (title-bar click focuses — same as Deck/Settings). */}
      <div
        ref={contentRef}
        className={`relative flex-1 ${paintVeil ? "bg-transparent" : "bg-[#0d0d13]"}`}
      >
        {IS_TAURI ? (
          !paintVeil && (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center px-4">
              <Globe size={20} className="text-[#2a2836]" />
              <p className="text-[10px] text-[#3a3846]">
                {surface
                  ? `Loading ${new URL(currentUrl).hostname}…`
                  : theaterDuck
                    ? "Theater — embed ducked while another panel is spotlighted"
                    : cinemaDuck
                      ? "Atmosphere — embed ducked; click title bar to show site"
                      : "Behind another panel — click the title bar to bring forward"}
              </p>
            </div>
          )
        ) : (
          !paintVeil && (
            <>
              <iframe
                key={currentUrl}
                src={currentUrl}
                className="h-full w-full bg-white"
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
                title="webview"
                onError={() => setLoadFailed(true)}
              />
              {loadFailed && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#111118]">
                  <Globe size={24} className="text-[#4a4854]" />
                  <p className="text-[12px] text-[#7a7880]">This site blocks embedded viewing</p>
                  <button
                    onClick={openExternal}
                    className="rounded-lg bg-indigo-500/10 px-4 py-2 text-[12px] text-indigo-400/80 transition-colors hover:bg-indigo-500/20"
                  >
                    Open in browser
                  </button>
                  <p className="text-[10px] text-[#4a4854]">
                    The native HANATRA build embeds this as a real webview
                  </p>
                </div>
              )}
            </>
          )
        )}
      </div>

      {/* Quick links */}
      <div className="flex shrink-0 gap-1 px-3 py-1.5" style={{ background: "rgba(255,255,255,0.02)" }}>
        {QUICK_LINKS.map((link) => (
          <button
            key={link.url}
            onClick={() => navigate(link.url)}
            className={`rounded px-2 py-0.5 text-[10px] transition-colors ${
              currentUrl === link.url
                ? "bg-indigo-500/10 text-indigo-400/70"
                : "text-[#4a4854] hover:text-[#7a7880]"
            }`}
          >
            {link.label}
          </button>
        ))}
      </div>
    </div>
  );
}
