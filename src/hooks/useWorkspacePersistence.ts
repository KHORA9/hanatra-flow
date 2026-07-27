import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import {
  parseEdgeSnapEnabled,
  WORKSPACE_EDGE_SNAP_KEY,
} from "@/lib/edge-snap";
import {
  parseAlwaysOnTop,
  parseAtmospherePrefs,
  WORKSPACE_ALWAYS_ON_TOP_KEY,
  WORKSPACE_ATMOSPHERE_KEY,
} from "@/lib/workspace-atmosphere";
import { applyAlwaysOnTop } from "@/lib/window-chrome";
import {
  parseLayout,
  serializeLayout,
  useWorkspaceStore,
} from "@/stores/workspace-store";

export const WORKSPACE_LAYOUT_KEY = "workspace-layout";
const DEBOUNCE_MS = 400;

/**
 * Load / save workspace layout via settings kv.
 * Gates saves until the initial hydrate finishes so we never clobber a
 * saved layout with the empty boot state.
 */
export function useWorkspacePersistence(): { hydrated: boolean } {
  const [hydrated, setHydrated] = useState(false);
  const hydratedRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useRef(() => {
    if (!hydratedRef.current) return;
    const raw = serializeLayout(useWorkspaceStore.getState().toLayoutSnapshot());
    api.saveSetting(WORKSPACE_LAYOUT_KEY, raw).catch((err) => {
      console.warn("[flow] workspace-layout save failed", err);
    });
  });

  // Boot: load → hydrate → mark ready
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [{ value }, snapSetting, atmoSetting, aotSetting] = await Promise.all([
          api.getSetting(WORKSPACE_LAYOUT_KEY),
          api.getSetting(WORKSPACE_EDGE_SNAP_KEY).catch(() => ({ value: null as string | null })),
          api.getSetting(WORKSPACE_ATMOSPHERE_KEY).catch(() => ({ value: null as string | null })),
          api.getSetting(WORKSPACE_ALWAYS_ON_TOP_KEY).catch(() => ({ value: null as string | null })),
        ]);
        if (cancelled) return;
        const snap = parseLayout(value);
        if (snap) useWorkspaceStore.getState().hydrateLayout(snap);
        const store = useWorkspaceStore.getState();
        store.setEdgeSnapEnabled(parseEdgeSnapEnabled(snapSetting.value));
        store.setAtmosphere(parseAtmospherePrefs(atmoSetting.value));
        const aot = parseAlwaysOnTop(aotSetting.value);
        store.setAlwaysOnTop(aot);
        await applyAlwaysOnTop(aot);
      } catch (err) {
        console.warn("[flow] workspace-layout load failed", err);
      } finally {
        if (!cancelled) {
          hydratedRef.current = true;
          setHydrated(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Debounced save on layout mutations
  useEffect(() => {
    if (!hydrated) return;
    const schedule = () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => flush.current(), DEBOUNCE_MS);
    };
    const unsub = useWorkspaceStore.subscribe((state, prev) => {
      // Skip mid-drag / snap-spring — movePanel fires every mousemove and would
      // thrash the 400ms debounce; commit saves on settle clear / layoutEpoch.
      if (state.settlingPanelId != null) return;
      if (
        state.panels !== prev.panels ||
        state.activePanelId !== prev.activePanelId ||
        state.leftRailOpen !== prev.leftRailOpen ||
        state.rightRailOpen !== prev.rightRailOpen ||
        state.layoutEpoch !== prev.layoutEpoch
      ) {
        schedule();
      }
    });
    return () => {
      unsub();
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [hydrated]);

  // Flush on hide / pagehide
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") flush.current();
    };
    const onPageHide = () => flush.current();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, []);

  return { hydrated };
}
