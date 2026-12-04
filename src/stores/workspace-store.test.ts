import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  useWorkspaceStore,
  clampPanelGeometry,
  serializeLayout,
  parseLayout,
  rectsOverlap,
  isPanelObscuredByHigher,
  isChromePanelType,
  pruneMinimizedChromeWhenEmpty,
  panelTheaterOpacity,
  panelShellOpacity,
  isTheaterDuckingEmbed,
  isSiphonMember,
  siphonMembers,
  liveSiphonId,
  isSiphonGhost,
  THEATER_DIM_OPACITY,
  STAGE_ISLAND_SCALE,
  panelStageScale,
  panelStageOpacity,
  shouldShowStageLetterbox,
  SIPHON_GROUP_QUARTET,
  SIPHON_QUARTET_COUNT,
  type LayoutSnapshot,
  type PanelState,
  __resetWorkspaceStoreForTests,
} from "@/stores/workspace-store";
import { defaultAtmospherePrefs } from "@/lib/workspace-atmosphere";

describe("clampPanelGeometry", () => {
  it("keeps panels fully inside the viewport with padding", () => {
    const out = clampPanelGeometry(
      { x: -50, y: -10, width: 500, height: 400 },
      { vw: 800, vh: 600 }
    );
    expect(out.x).toBeGreaterThanOrEqual(16);
    expect(out.y).toBeGreaterThanOrEqual(48);
    expect(out.x + out.width).toBeLessThanOrEqual(800 - 16);
    expect(out.y + out.height).toBeLessThanOrEqual(600 - 16);
  });

  it("shrinks oversized panels to fit", () => {
    const out = clampPanelGeometry(
      { x: 0, y: 0, width: 5000, height: 5000 },
      { vw: 1000, vh: 700 }
    );
    expect(out.width).toBeLessThanOrEqual(1000 - 32);
    expect(out.height).toBeLessThanOrEqual(700 - 64);
  });
});

describe("rectsOverlap / isPanelObscuredByHigher", () => {
  const base = (over: Partial<PanelState>): PanelState => ({
    id: "a",
    type: "terminal",
    title: "A",
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    minimized: false,
    zIndex: 1,
    ...over,
  });

  it("rectsOverlap detects intersection and separation", () => {
    expect(rectsOverlap({ x: 0, y: 0, width: 100, height: 100 }, { x: 50, y: 50, width: 100, height: 100 })).toBe(true);
    expect(rectsOverlap({ x: 0, y: 0, width: 100, height: 100 }, { x: 100, y: 0, width: 50, height: 50 })).toBe(false);
  });

  it("isPanelObscuredByHigher only when a higher-z panel overlaps", () => {
    const back = base({ id: "back", zIndex: 1 });
    const front = base({ id: "front", zIndex: 5, x: 20, y: 20 });
    const side = base({ id: "side", zIndex: 9, x: 200, y: 0 });
    expect(isPanelObscuredByHigher(back, [back, front])).toBe(true);
    expect(isPanelObscuredByHigher(front, [back, front])).toBe(false);
    expect(isPanelObscuredByHigher(back, [back, side])).toBe(false);
  });
});

describe("ambient theater helpers", () => {
  it("panelTheaterOpacity dims only inactive visible panels", () => {
    expect(panelTheaterOpacity(false, false, false)).toBe(1);
    expect(panelTheaterOpacity(true, true, false)).toBe(1);
    expect(panelTheaterOpacity(true, false, true)).toBe(1);
    expect(panelTheaterOpacity(true, false, false)).toBe(THEATER_DIM_OPACITY);
  });

  it("isTheaterDuckingEmbed ducks inactive panels when theater is on", () => {
    expect(isTheaterDuckingEmbed(false, "a", "b")).toBe(false);
    expect(isTheaterDuckingEmbed(true, "a", "a")).toBe(false);
    expect(isTheaterDuckingEmbed(true, "a", "b")).toBe(true);
    expect(isTheaterDuckingEmbed(true, "a", null)).toBe(true);
  });

  it("toggleTheaterMode flips session-only flag", () => {
    expect(useWorkspaceStore.getState().theaterMode).toBe(false);
    useWorkspaceStore.getState().toggleTheaterMode();
    expect(useWorkspaceStore.getState().theaterMode).toBe(true);
    useWorkspaceStore.getState().setTheaterMode(false);
    expect(useWorkspaceStore.getState().theaterMode).toBe(false);
  });
});

describe("serializeLayout / parseLayout", () => {
  it("round-trips a valid snapshot", () => {
    const snap: LayoutSnapshot = {
      v: 1,
      leftRailOpen: true,
      rightRailOpen: false,
      activeIndex: 0,
      panels: [
        {
          type: "terminal",
          title: "Terminal",
          x: 40,
          y: 60,
          width: 680,
          height: 420,
          minimized: false,
          zIndex: 12,
          meta: { cmd: "claude" },
        },
      ],
    };
    const raw = serializeLayout(snap);
    expect(parseLayout(raw)).toEqual(snap);
  });

  it("returns null for corrupt or wrong-version payloads", () => {
    expect(parseLayout(null)).toBeNull();
    expect(parseLayout("")).toBeNull();
    expect(parseLayout("{")).toBeNull();
    expect(parseLayout(JSON.stringify({ v: 99, panels: [] }))).toBeNull();
    expect(parseLayout(JSON.stringify({ v: 1, panels: "nope" }))).toBeNull();
  });
});

describe("workspace store layout actions", () => {
  beforeEach(() => {
    __resetWorkspaceStoreForTests();
    vi.stubGlobal("innerWidth", 1400);
    vi.stubGlobal("innerHeight", 900);
  });

  it("hydrateLayout remints ids, remaps active by index, and clamps", () => {
    useWorkspaceStore.getState().hydrateLayout({
      v: 1,
      leftRailOpen: true,
      rightRailOpen: false,
      activeIndex: 1,
      panels: [
        {
          type: "chat",
          title: "Chat",
          x: -200,
          y: -50,
          width: 480,
          height: 560,
          minimized: false,
          zIndex: 5,
        },
        {
          type: "webview",
          title: "z.ai",
          x: 100,
          y: 100,
          width: 800,
          height: 600,
          minimized: true,
          zIndex: 6,
          meta: { url: "https://chat.z.ai" },
        },
      ],
    });

    const s = useWorkspaceStore.getState();
    expect(s.panels).toHaveLength(2);
    expect(s.panels[0].id).toBe("panel-1");
    expect(s.panels[1].id).toBe("panel-2");
    expect(s.activePanelId).toBe("panel-2");
    expect(s.leftRailOpen).toBe(true);
    expect(s.panels[0].x).toBeGreaterThanOrEqual(16);
    expect(s.panels[0].y).toBeGreaterThanOrEqual(48);
    expect(s.nextZ).toBeGreaterThan(6);

    // Fresh openPanel continues counter after hydrate
    s.openPanel("settings");
    const after = useWorkspaceStore.getState().panels;
    expect(after[after.length - 1]?.id).toBe("panel-3");
  });

  it("hydrateLayout keeps a widened Command Deck inside the window", () => {
    useWorkspaceStore.getState().hydrateLayout(
      {
        v: 1,
        panels: [
          { type: "launcher", title: "Deck", x: 1100, y: 700, width: 280, height: 180, minimized: false, zIndex: 10 },
        ],
        activeIndex: 0,
      } as LayoutSnapshot,
      { vw: 1400, vh: 900 }
    );
    const deck = useWorkspaceStore.getState().panels[0];
    expect(deck.width).toBeGreaterThanOrEqual(480);
    expect(deck.height).toBeGreaterThanOrEqual(400);
    expect(deck.x + deck.width).toBeLessThanOrEqual(1400);
    expect(deck.y + deck.height).toBeLessThanOrEqual(900);
  });

  it("hydrateLayout no-ops on null / corrupt input", () => {
    useWorkspaceStore.getState().openPanel("terminal");
    const before = useWorkspaceStore.getState().panels;
    useWorkspaceStore.getState().hydrateLayout(null);
    expect(useWorkspaceStore.getState().panels).toEqual(before);
  });

  it("cascadePanels lays out first 4 visible into 2×2 quadrants", () => {
    const store = useWorkspaceStore.getState();
    store.openPanel("terminal");
    store.openPanel("chat");
    store.openPanel("research");
    const ids = useWorkspaceStore.getState().panels.map((p) => p.id);
    store.minimizePanel(ids[1]);
    store.cascadePanels({ vw: 1400, vh: 900 });

    const panels = useWorkspaceStore.getState().panels;
    const visible = panels.filter((p) => !p.minimized);
    // 2 visible → left-top + left-bottom (same x, different y)
    expect(visible[0].x).toBe(visible[1].x);
    expect(visible[1].y).toBeGreaterThan(visible[0].y);
    expect(visible[0].width).toBe(visible[1].width);
    expect(visible[0].height).toBe(visible[1].height);
    expect(visible[1].zIndex).toBeGreaterThan(visible[0].zIndex);
    expect(useWorkspaceStore.getState().activePanelId).toBe(visible[visible.length - 1].id);
    expect(panels.find((p) => p.id === ids[1])?.minimized).toBe(true);
  });

  it("cascadePanels on ultrawide fills left/right × top/bottom quadrants", () => {
    const store = useWorkspaceStore.getState();
    store.openPanel("webview", { url: "https://a.example", title: "A" });
    store.openPanel("webview", { url: "https://b.example", title: "B" });
    store.openPanel("webview", { url: "https://c.example", title: "C" });
    store.openPanel("webview", { url: "https://d.example", title: "D" });
    const before = useWorkspaceStore.getState().layoutEpoch;
    store.cascadePanels({ vw: 1720, vh: 720 });

    const visible = useWorkspaceStore.getState().panels.filter((p) => !p.minimized);
    expect(visible).toHaveLength(4);
    // [0] LT [1] LB [2] RT [3] RB
    expect(visible[0].x).toBe(visible[1].x); // left column
    expect(visible[2].x).toBe(visible[3].x); // right column
    expect(visible[2].x).toBeGreaterThan(visible[0].x);
    expect(visible[0].y).toBe(visible[2].y); // top row
    expect(visible[1].y).toBe(visible[3].y); // bottom row
    expect(visible[1].y).toBeGreaterThan(visible[0].y);
    expect(new Set(visible.map((p) => `${p.x},${p.y}`)).size).toBe(4);
    expect(useWorkspaceStore.getState().activePanelId).toBe(visible[3].id);
    expect(useWorkspaceStore.getState().layoutEpoch).toBe(before + 1);
  });

  it("cascadePanels ignores panels beyond the first 4 visible", () => {
    const store = useWorkspaceStore.getState();
    for (let i = 0; i < 5; i++) {
      store.openPanel("terminal", { title: `T${i}` });
    }
    const fifthBefore = useWorkspaceStore.getState().panels[4];
    store.cascadePanels({ vw: 1400, vh: 900 });
    const fifthAfter = useWorkspaceStore.getState().panels.find((p) => p.id === fifthBefore.id)!;
    expect(fifthAfter.x).toBe(fifthBefore.x);
    expect(fifthAfter.y).toBe(fifthBefore.y);
  });
  it("layoutEpoch bumps on setPanelGeometry / tile / hydrate", () => {
    const store = useWorkspaceStore.getState();
    store.openPanel("terminal");
    const id = useWorkspaceStore.getState().panels[0].id;
    const e0 = useWorkspaceStore.getState().layoutEpoch;

    store.setPanelGeometry(id, { x: 40, y: 60, width: 400, height: 300 }, { vw: 1400, vh: 900 });
    expect(useWorkspaceStore.getState().layoutEpoch).toBe(e0 + 1);

    store.tilePanels2({ vw: 1400, vh: 900 });
    expect(useWorkspaceStore.getState().layoutEpoch).toBe(e0 + 2);

    store.hydrateLayout(
      {
        v: 1,
        leftRailOpen: false,
        rightRailOpen: false,
        activeIndex: 0,
        panels: [
          {
            type: "terminal",
            title: "T",
            x: 20,
            y: 50,
            width: 400,
            height: 300,
            minimized: false,
            zIndex: 10,
          },
        ],
      },
      { vw: 1400, vh: 900 }
    );
    expect(useWorkspaceStore.getState().layoutEpoch).toBe(e0 + 3);
  });

  it("setSettlingPanelId tracks snap/drag settle for HWND glue", () => {
    const store = useWorkspaceStore.getState();
    expect(useWorkspaceStore.getState().settlingPanelId).toBeNull();
    store.setSettlingPanelId("panel-1");
    expect(useWorkspaceStore.getState().settlingPanelId).toBe("panel-1");
    store.setSettlingPanelId(null);
    expect(useWorkspaceStore.getState().settlingPanelId).toBeNull();
  });

  it("tilePanels2 lays out two columns", () => {
    const store = useWorkspaceStore.getState();
    store.openPanel("terminal");
    store.openPanel("chat");
    store.openPanel("research");
    store.tilePanels2();

    const visible = useWorkspaceStore.getState().panels.filter((p) => !p.minimized);
    expect(visible[0].x).toBeLessThan(visible[1].x);
    expect(visible[2].y).toBeGreaterThan(visible[0].y);
  });

  it("tile and cascade leave the bottom dock strip free", () => {
    const store = useWorkspaceStore.getState();
    for (const t of ["terminal", "chat", "research", "settings"] as const) store.openPanel(t);
    const vp = { vw: 1529, vh: 640 };
    for (const arrange of [store.tilePanels2, store.cascadePanels]) {
      arrange(vp);
      for (const p of useWorkspaceStore.getState().panels) {
        expect(p.y + p.height).toBeLessThanOrEqual(vp.vh - 72);
      }
    }
  });

  it("restoreAllPanels un-minimizes every panel", () => {
    const store = useWorkspaceStore.getState();
    store.openPanel("terminal");
    store.openPanel("chat");
    const [a, b] = useWorkspaceStore.getState().panels.map((p) => p.id);
    store.minimizePanel(a);
    store.minimizePanel(b);
    store.restoreAllPanels();
    expect(useWorkspaceStore.getState().panels.every((p) => !p.minimized)).toBe(true);
  });

  it("minimizeOthers minimizes all except the active panel", () => {
    const store = useWorkspaceStore.getState();
    store.openPanel("terminal");
    store.openPanel("chat");
    store.openPanel("research");
    const active = useWorkspaceStore.getState().activePanelId!;
    store.minimizeOthers();
    const panels = useWorkspaceStore.getState().panels;
    expect(panels.find((p) => p.id === active)?.minimized).toBe(false);
    expect(panels.filter((p) => p.id !== active).every((p) => p.minimized)).toBe(true);
  });

  it("pruneMinimizedChromeWhenEmpty drops chrome only when brand-empty", () => {
    expect(isChromePanelType("launcher")).toBe(true);
    expect(isChromePanelType("terminal")).toBe(false);
    const base = (over: Partial<PanelState>): PanelState => ({
      id: "x",
      type: "terminal",
      title: "T",
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      minimized: true,
      zIndex: 1,
      ...over,
    });
    const mixed = [
      base({ id: "deck", type: "launcher", minimized: true }),
      base({ id: "cli", type: "terminal", minimized: true }),
    ];
    expect(pruneMinimizedChromeWhenEmpty(mixed).map((p) => p.id)).toEqual(["cli"]);
    const withVisible = [
      base({ id: "deck", type: "launcher", minimized: true }),
      base({ id: "cli", type: "terminal", minimized: false }),
    ];
    expect(pruneMinimizedChromeWhenEmpty(withVisible)).toEqual(withVisible);
  });

  it("minimizePanel into brand-empty closes minimized chrome, keeps sessions", () => {
    const s = useWorkspaceStore.getState();
    s.openPanel("launcher");
    s.openPanel("terminal");
    s.openPanel("chat");
    const [deck, term, chat] = useWorkspaceStore.getState().panels.map((p) => p.id);
    s.minimizePanel(deck);
    s.minimizePanel(term);
    expect(useWorkspaceStore.getState().panels.map((p) => p.id)).toEqual([deck, term, chat]);
    s.minimizePanel(chat);
    const after = useWorkspaceStore.getState().panels;
    expect(after.map((p) => p.id)).toEqual([term, chat]);
    expect(after.every((p) => p.minimized)).toBe(true);
  });

  it("closeMinimizedChrome leaves visible chrome and all sessions", () => {
    const s = useWorkspaceStore.getState();
    s.openPanel("launcher");
    s.openPanel("settings");
    s.openPanel("terminal");
    const [deck, settings, term] = useWorkspaceStore.getState().panels.map((p) => p.id);
    s.minimizePanel(deck);
    s.closeMinimizedChrome();
    const panels = useWorkspaceStore.getState().panels;
    expect(panels.map((p) => p.id)).toEqual([settings, term]);
    expect(panels.find((p) => p.id === settings)?.minimized).toBe(false);
  });

  it("closeAllPanels clears every panel", () => {
    const s = useWorkspaceStore.getState();
    s.openPanel("terminal");
    s.openPanel("chat");
    s.closeAllPanels();
    expect(useWorkspaceStore.getState().panels).toEqual([]);
    expect(useWorkspaceStore.getState().activePanelId).toBeNull();
  });

  it("serializeLayout from live store matches parseable shape", () => {
    const store = useWorkspaceStore.getState();
    store.openPanel("terminal", { cmd: "claude" });
    store.setLeftRail(true);
    const raw = serializeLayout(store.toLayoutSnapshot());
    const parsed = parseLayout(raw);
    expect(parsed?.v).toBe(1);
    expect(parsed?.panels).toHaveLength(1);
    expect(parsed?.panels[0].meta?.cmd).toBe("claude");
    expect(parsed?.leftRailOpen).toBe(true);
  });

  it("patchPanelMeta merges without dropping other keys", () => {
    const s = useWorkspaceStore.getState();
    s.openPanel("chat", { model: "gpt-4o" });
    const id = useWorkspaceStore.getState().panels[0].id;
    s.patchPanelMeta(id, { conversationId: "conv-1" });
    const p = useWorkspaceStore.getState().panels[0];
    expect(p.meta).toEqual({ model: "gpt-4o", conversationId: "conv-1" });
  });

  it("openPanel launcher focuses/restores existing Deck instead of stacking", () => {
    const s = useWorkspaceStore.getState();
    s.openPanel("launcher");
    s.openPanel("launcher");
    expect(useWorkspaceStore.getState().panels.filter((p) => p.type === "launcher")).toHaveLength(1);

    const id = useWorkspaceStore.getState().panels[0].id;
    // Keep a visible session so brand-empty chrome prune does not drop Deck.
    s.openPanel("terminal");
    s.minimizePanel(id);
    s.openPanel("launcher");
    const launcher = useWorkspaceStore.getState().panels.find((p) => p.type === "launcher")!;
    expect(launcher.id).toBe(id);
    expect(launcher.minimized).toBe(false);
    expect(useWorkspaceStore.getState().activePanelId).toBe(id);
  });

  it("openPanel settings focuses/restores existing Settings instead of stacking", () => {
    const s = useWorkspaceStore.getState();
    s.openPanel("settings");
    s.openPanel("settings");
    expect(useWorkspaceStore.getState().panels.filter((p) => p.type === "settings")).toHaveLength(1);

    const id = useWorkspaceStore.getState().panels[0].id;
    s.openPanel("terminal");
    s.minimizePanel(id);
    s.openPanel("settings");
    const settings = useWorkspaceStore.getState().panels.find((p) => p.type === "settings")!;
    expect(settings.id).toBe(id);
    expect(settings.minimized).toBe(false);
    expect(useWorkspaceStore.getState().activePanelId).toBe(id);
  });

  it("openPanel research focuses/restores existing Research instead of stacking", () => {
    const s = useWorkspaceStore.getState();
    s.openPanel("research");
    s.openPanel("research");
    expect(useWorkspaceStore.getState().panels.filter((p) => p.type === "research")).toHaveLength(1);

    const id = useWorkspaceStore.getState().panels[0].id;
    s.openPanel("terminal");
    s.minimizePanel(id);
    s.openPanel("research");
    const research = useWorkspaceStore.getState().panels.find((p) => p.type === "research")!;
    expect(research.id).toBe(id);
    expect(research.minimized).toBe(false);
    expect(useWorkspaceStore.getState().activePanelId).toBe(id);
  });

  it("openPanel still allows multiple terminals, chats, and distinct webview URLs", () => {
    const s = useWorkspaceStore.getState();
    s.openPanel("terminal");
    s.openPanel("terminal");
    s.openPanel("chat");
    s.openPanel("chat");
    s.openPanel("webview", { url: "https://a.example" });
    s.openPanel("webview", { url: "https://b.example" });
    s.openPanel("webview", { url: "https://a.example" });
    const panels = useWorkspaceStore.getState().panels;
    expect(panels.filter((p) => p.type === "terminal")).toHaveLength(2);
    expect(panels.filter((p) => p.type === "chat")).toHaveLength(2);
    expect(panels.filter((p) => p.type === "webview")).toHaveLength(2);
  });
});

describe("Siphon Quartet", () => {
  beforeEach(() => {
    __resetWorkspaceStoreForTests();
  });

  it("ensureSiphonQuartet fills to 4 bare terminals and cascades staircase", () => {
    const s = useWorkspaceStore.getState();
    s.openPanel("chat");
    const chatId = useWorkspaceStore.getState().panels[0].id;
    s.ensureSiphonQuartet({ vw: 1720, vh: 720 });

    const panels = useWorkspaceStore.getState().panels;
    const members = siphonMembers(panels);
    expect(members).toHaveLength(SIPHON_QUARTET_COUNT);
    expect(members.every((m) => m.meta?.siphonGroup === SIPHON_GROUP_QUARTET)).toBe(true);
    expect(members[1].x - members[0].x).toBe(36);
    expect(members[2].x - members[1].x).toBe(36);
    expect(members[3].x - members[2].x).toBe(36);
    expect(new Set(members.map((m) => `${m.x},${m.y}`)).size).toBe(4);
    // Non-quartet panels untouched by cascade geometry
    const chat = panels.find((p) => p.id === chatId)!;
    expect(chat.x).not.toBe(members[0].x);
    expect(isSiphonMember(chat)).toBe(false);
  });

  it("ensureSiphonQuartet reuses existing visible terminals before opening new ones", () => {
    const s = useWorkspaceStore.getState();
    s.openPanel("terminal", { cmd: "claude", title: "Claude" });
    s.openPanel("terminal", { title: "Shell A" });
    s.ensureSiphonQuartet({ vw: 1400, vh: 900 });

    const terminals = useWorkspaceStore.getState().panels.filter((p) => p.type === "terminal");
    expect(terminals).toHaveLength(4);
    expect(terminals.some((t) => t.meta?.cmd === "claude")).toBe(true);
    expect(siphonMembers(terminals)).toHaveLength(4);
    // Custom titles survive; default "Terminal" slots get their slot number.
    expect(terminals.map((t) => t.title)).toEqual(["Claude", "Shell A", "Quartet 3", "Quartet 4"]);
  });

  it("ensureSiphonQuartet names bare slots Quartet 1-4 and is idempotent", () => {
    const s = useWorkspaceStore.getState();
    s.ensureSiphonQuartet({ vw: 1400, vh: 900 });
    s.ensureSiphonQuartet({ vw: 1400, vh: 900 });
    const titles = siphonMembers(useWorkspaceStore.getState().panels).map((p) => p.title);
    expect(titles).toEqual(["Quartet 1", "Quartet 2", "Quartet 3", "Quartet 4"]);
  });

  it("siphonTo raises live; cycleSiphon wraps; ghosts detect correctly", () => {
    const s = useWorkspaceStore.getState();
    s.ensureSiphonQuartet({ vw: 1400, vh: 900 });
    const members = siphonMembers(useWorkspaceStore.getState().panels);
    expect(members).toHaveLength(4);

    s.siphonTo(members[2].id);
    expect(useWorkspaceStore.getState().activePanelId).toBe(members[2].id);
    const after = useWorkspaceStore.getState();
    expect(liveSiphonId(after.panels, after.activePanelId)).toBe(members[2].id);
    expect(isSiphonGhost(members[0], after.panels, after.activePanelId)).toBe(true);
    expect(isSiphonGhost(members[2], after.panels, after.activePanelId)).toBe(false);

    s.cycleSiphon(1);
    expect(useWorkspaceStore.getState().activePanelId).toBe(members[3].id);
    s.cycleSiphon(1);
    expect(useWorkspaceStore.getState().activePanelId).toBe(members[0].id);
    s.cycleSiphon(-1);
    expect(useWorkspaceStore.getState().activePanelId).toBe(members[3].id);
  });

  it("siphonTo no-ops for non-members; panelShellOpacity skips theater dim on ghosts", () => {
    const s = useWorkspaceStore.getState();
    s.openPanel("chat");
    const chatId = useWorkspaceStore.getState().panels[0].id;
    s.ensureSiphonQuartet({ vw: 1400, vh: 900 });
    const liveBefore = useWorkspaceStore.getState().activePanelId;
    s.siphonTo(chatId);
    expect(useWorkspaceStore.getState().activePanelId).toBe(liveBefore);

    expect(panelShellOpacity(true, false, false, true)).toBe(1);
    expect(panelShellOpacity(true, false, false, false)).toBe(THEATER_DIM_OPACITY);
  });
});

describe("Siphon Quartet + Cascade edge / robustness", () => {
  beforeEach(() => {
    __resetWorkspaceStoreForTests();
    vi.stubGlobal("innerWidth", 1400);
    vi.stubGlobal("innerHeight", 900);
  });

  it("cascadePanels with 0 panels does not throw", () => {
    expect(useWorkspaceStore.getState().panels).toHaveLength(0);
    expect(() =>
      useWorkspaceStore.getState().cascadePanels({ vw: 1400, vh: 900 })
    ).not.toThrow();
    expect(useWorkspaceStore.getState().panels).toHaveLength(0);
  });

  it("cascadePanels with 1 panel fills left-top only", () => {
    const s = useWorkspaceStore.getState();
    s.openPanel("terminal");
    s.cascadePanels({ vw: 1400, vh: 900 });
    const [p] = useWorkspaceStore.getState().panels;
    expect(p.x).toBe(16 + 86);
    expect(p.y).toBe(48);
    expect(p.width).toBeGreaterThan(0);
    expect(p.height).toBeGreaterThan(0);
  });

  it("cascadePanels with exactly 4 shares columns/rows and equal size", () => {
    const s = useWorkspaceStore.getState();
    for (let i = 0; i < 4; i++) s.openPanel("terminal", { title: `T${i}` });
    s.cascadePanels({ vw: 1400, vh: 900 });
    const v = useWorkspaceStore.getState().panels.filter((p) => !p.minimized);
    expect(v).toHaveLength(4);
    // [0] LT [1] LB [2] RT [3] RB
    expect(v[0].x).toBe(v[1].x);
    expect(v[2].x).toBe(v[3].x);
    expect(v[0].y).toBe(v[2].y);
    expect(v[1].y).toBe(v[3].y);
    expect(v[2].x).toBeGreaterThan(v[0].x);
    expect(v[1].y).toBeGreaterThan(v[0].y);
    expect(new Set(v.map((p) => `${p.x},${p.y}`)).size).toBe(4);
    expect(v.every((p) => p.width === v[0].width && p.height === v[0].height)).toBe(true);
  });

  it("cascadePanels with 5+ leaves 5th geometry unchanged", () => {
    const s = useWorkspaceStore.getState();
    for (let i = 0; i < 5; i++) s.openPanel("terminal", { title: `T${i}` });
    const fifthId = useWorkspaceStore.getState().panels[4].id;
    const before = { ...useWorkspaceStore.getState().panels[4] };
    s.cascadePanels({ vw: 1400, vh: 900 });
    const after = useWorkspaceStore.getState().panels.find((p) => p.id === fifthId)!;
    expect(after.x).toBe(before.x);
    expect(after.y).toBe(before.y);
    expect(after.width).toBe(before.width);
    expect(after.height).toBe(before.height);
    expect(after.zIndex).toBe(before.zIndex);
  });

  it("cascadePanels skips minimized when picking first 4", () => {
    const s = useWorkspaceStore.getState();
    // 6 = the auto-arrange ceiling — nothing drops to the dock on open.
    for (let i = 0; i < 6; i++) s.openPanel("terminal", { title: `T${i}` });
    const ids = useWorkspaceStore.getState().panels.map((p) => p.id);
    s.minimizePanel(ids[1]);
    // Visible order: 0,2,3,4,5 — first 4 cascade into LT/LB/RT/RB; ids[5] unchanged
    const spareBefore = { ...useWorkspaceStore.getState().panels.find((p) => p.id === ids[5])! };
    const minBefore = {
      [ids[1]]: { ...useWorkspaceStore.getState().panels.find((p) => p.id === ids[1])! },
    };
    s.cascadePanels({ vw: 1400, vh: 900 });
    const panels = useWorkspaceStore.getState().panels;
    const slot0 = panels.find((p) => p.id === ids[0])!;
    const slot1 = panels.find((p) => p.id === ids[2])!;
    const slot2 = panels.find((p) => p.id === ids[3])!;
    const slot3 = panels.find((p) => p.id === ids[4])!;
    expect(slot0.x).toBe(slot1.x);
    expect(slot2.x).toBe(slot3.x);
    expect(slot0.y).toBe(slot2.y);
    expect(slot1.y).toBe(slot3.y);
    expect(new Set([slot0, slot1, slot2, slot3].map((p) => `${p.x},${p.y}`)).size).toBe(4);

    const mid = ids[1];
    const m = panels.find((p) => p.id === mid)!;
    expect(m.minimized).toBe(true);
    expect(m.x).toBe(minBefore[mid].x);
    expect(m.y).toBe(minBefore[mid].y);
    expect(m.width).toBe(minBefore[mid].width);
    expect(m.height).toBe(minBefore[mid].height);

    const spare = panels.find((p) => p.id === ids[5])!;
    expect(spare.x).toBe(spareBefore.x);
    expect(spare.y).toBe(spareBefore.y);
    expect(spare.width).toBe(spareBefore.width);
    expect(spare.height).toBe(spareBefore.height);
  });

  it("ensureSiphonQuartet when already 4 tagged is idempotent", () => {
    const s = useWorkspaceStore.getState();
    s.ensureSiphonQuartet({ vw: 1400, vh: 900 });
    const first = siphonMembers(useWorkspaceStore.getState().panels);
    expect(first).toHaveLength(4);
    const ids = first.map((m) => m.id);
    const stairs = first.map((m) => `${m.x},${m.y}`);
    s.ensureSiphonQuartet({ vw: 1400, vh: 900 });
    const second = siphonMembers(useWorkspaceStore.getState().panels);
    expect(second).toHaveLength(4);
    expect(second.map((m) => m.id)).toEqual(ids);
    expect(second[1].x - second[0].x).toBe(36);
    expect(second[2].x - second[1].x).toBe(36);
    expect(second[3].x - second[2].x).toBe(36);
    expect(new Set(second.map((m) => `${m.x},${m.y}`)).size).toBe(4);
    // Re-cascade may bump z but staircase offsets remain
    expect(second.map((m) => `${m.x},${m.y}`)).toEqual(stairs);
  });

  it("ensureSiphonQuartet restores minimized members instead of minting extras", () => {
    const s = useWorkspaceStore.getState();
    s.ensureSiphonQuartet({ vw: 1400, vh: 900 });
    const members = siphonMembers(useWorkspaceStore.getState().panels);
    const ids = members.map((m) => m.id);
    s.minimizePanel(members[0].id);
    s.minimizePanel(members[1].id);
    expect(siphonMembers(useWorkspaceStore.getState().panels)).toHaveLength(2);

    s.ensureSiphonQuartet({ vw: 1400, vh: 900 });
    const visible = siphonMembers(useWorkspaceStore.getState().panels);
    expect(visible).toHaveLength(4);
    expect(visible.every((m) => !m.minimized)).toBe(true);
    expect(visible.map((m) => m.id).sort()).toEqual([...ids].sort());
    expect(visible[1].x - visible[0].x).toBe(36);
    // No leftover minimized tagged extras
    const allTagged = useWorkspaceStore
      .getState()
      .panels.filter((p) => isSiphonMember(p));
    expect(allTagged).toHaveLength(4);
    expect(allTagged.every((p) => !p.minimized)).toBe(true);
  });

  it("siphonTo on unknown id or non-member is a no-op", () => {
    const s = useWorkspaceStore.getState();
    s.openPanel("chat");
    s.ensureSiphonQuartet({ vw: 1400, vh: 900 });
    const before = useWorkspaceStore.getState();
    const live = before.activePanelId;
    const snap = before.panels.map((p) => ({ id: p.id, zIndex: p.zIndex }));

    s.siphonTo("panel-does-not-exist");
    expect(useWorkspaceStore.getState().activePanelId).toBe(live);
    expect(
      useWorkspaceStore.getState().panels.map((p) => ({ id: p.id, zIndex: p.zIndex }))
    ).toEqual(snap);

    const chatId = before.panels.find((p) => p.type === "chat")!.id;
    s.siphonTo(chatId);
    expect(useWorkspaceStore.getState().activePanelId).toBe(live);
  });

  it("cycleSiphon with 0 members no-ops; with 1 member stays on that id", () => {
    const s = useWorkspaceStore.getState();
    expect(siphonMembers(useWorkspaceStore.getState().panels)).toHaveLength(0);
    s.cycleSiphon(1);
    s.cycleSiphon(-1);
    expect(useWorkspaceStore.getState().activePanelId).toBeNull();

    s.openPanel("terminal");
    const id = useWorkspaceStore.getState().panels[0].id;
    s.patchPanelMeta(id, { siphonGroup: SIPHON_GROUP_QUARTET });
    s.focusPanel(id);
    expect(siphonMembers(useWorkspaceStore.getState().panels)).toHaveLength(1);
    s.cycleSiphon(1);
    expect(useWorkspaceStore.getState().activePanelId).toBe(id);
    s.cycleSiphon(-1);
    expect(useWorkspaceStore.getState().activePanelId).toBe(id);
  });

  it("liveSiphonId falls back to highest-z when active is outside group", () => {
    const s = useWorkspaceStore.getState();
    s.ensureSiphonQuartet({ vw: 1400, vh: 900 });
    s.openPanel("chat");
    const state = useWorkspaceStore.getState();
    const chatId = state.panels.find((p) => p.type === "chat")!.id;
    expect(state.activePanelId).toBe(chatId);
    const members = siphonMembers(state.panels);
    const highest = members.reduce((best, p) => (p.zIndex >= best.zIndex ? p : best));
    expect(liveSiphonId(state.panels, chatId)).toBe(highest.id);
    expect(liveSiphonId(state.panels, null)).toBe(highest.id);
  });

  it("focusPanel is a no-op when already active and on top (no z thrash)", () => {
    const s = useWorkspaceStore.getState();
    s.ensureSiphonQuartet({ vw: 1400, vh: 900 });
    const id = useWorkspaceStore.getState().activePanelId!;
    const before = useWorkspaceStore.getState();
    const zBefore = before.panels.find((p) => p.id === id)!.zIndex;
    const nextZBefore = before.nextZ;
    s.focusPanel(id);
    const after = useWorkspaceStore.getState();
    expect(after.activePanelId).toBe(id);
    expect(after.nextZ).toBe(nextZBefore);
    expect(after.panels.find((p) => p.id === id)!.zIndex).toBe(zBefore);
  });

  it("cycleSiphon from outside-group focus still advances from liveSiphonId", () => {
    const s = useWorkspaceStore.getState();
    s.ensureSiphonQuartet({ vw: 1400, vh: 900 });
    const members = siphonMembers(useWorkspaceStore.getState().panels);
    s.siphonTo(members[1].id);
    s.openPanel("chat");
    expect(useWorkspaceStore.getState().activePanelId).not.toBe(members[1].id);
    const live = liveSiphonId(
      useWorkspaceStore.getState().panels,
      useWorkspaceStore.getState().activePanelId
    );
    expect(live).toBe(members[1].id);
    s.cycleSiphon(1);
    expect(useWorkspaceStore.getState().activePanelId).toBe(members[2].id);
  });

  it("isSiphonGhost false for live, true for other members, false for non-members", () => {
    const s = useWorkspaceStore.getState();
    s.openPanel("chat");
    s.ensureSiphonQuartet({ vw: 1400, vh: 900 });
    const state = useWorkspaceStore.getState();
    const members = siphonMembers(state.panels);
    const live = liveSiphonId(state.panels, state.activePanelId)!;
    const livePanel = members.find((m) => m.id === live)!;
    const ghost = members.find((m) => m.id !== live)!;
    const chat = state.panels.find((p) => p.type === "chat")!;

    expect(isSiphonGhost(livePanel, state.panels, state.activePanelId)).toBe(false);
    expect(isSiphonGhost(ghost, state.panels, state.activePanelId)).toBe(true);
    expect(isSiphonGhost(chat, state.panels, state.activePanelId)).toBe(false);
    expect(isSiphonMember(chat)).toBe(false);
  });

  it("panelShellOpacity: ghost stays 1 under theater; inactive non-ghost dims", () => {
    expect(panelShellOpacity(true, false, false, true)).toBe(1);
    expect(panelShellOpacity(true, true, false, true)).toBe(1);
    expect(panelShellOpacity(false, false, false, true)).toBe(1);
    expect(panelShellOpacity(true, false, false, false)).toBe(THEATER_DIM_OPACITY);
    expect(panelShellOpacity(true, true, false, false)).toBe(1);
    expect(panelShellOpacity(false, false, false, false)).toBe(1);
    // Any Quartet member skips theater dim (z-fallback live when focus is elsewhere)
    expect(panelShellOpacity(true, false, false, false, true)).toBe(1);
  });

  it("closing a siphon member leaves a hole until ensure refills to 4", () => {
    const s = useWorkspaceStore.getState();
    s.ensureSiphonQuartet({ vw: 1400, vh: 900 });
    const members = siphonMembers(useWorkspaceStore.getState().panels);
    expect(members).toHaveLength(4);
    s.closePanel(members[1].id);
    expect(siphonMembers(useWorkspaceStore.getState().panels)).toHaveLength(3);

    s.ensureSiphonQuartet({ vw: 1400, vh: 900 });
    const refilled = siphonMembers(useWorkspaceStore.getState().panels);
    expect(refilled).toHaveLength(4);
    expect(refilled[1].x - refilled[0].x).toBe(36);
  });

  it("closing the LIVE siphon member promotes the next member (no input lockout)", () => {
    const s = useWorkspaceStore.getState();
    s.ensureSiphonQuartet({ vw: 1400, vh: 900 });
    const members = siphonMembers(useWorkspaceStore.getState().panels);
    // Focus the live member (activePanelId == live).
    s.focusPanel(members[0].id);
    expect(useWorkspaceStore.getState().activePanelId).toBe(members[0].id);

    s.closePanel(members[0].id);
    const after = useWorkspaceStore.getState();
    // A remaining Quartet member must be active so it is not stdin-muted.
    expect(after.activePanelId).not.toBeNull();
    expect(siphonMembers(after.panels).some((m) => m.id === after.activePanelId)).toBe(true);
    // And it must be the live one (not a ghost).
    expect(isSiphonGhost(
      after.panels.find((p) => p.id === after.activePanelId)!,
      after.panels,
      after.activePanelId
    )).toBe(false);
  });

  it("minimizing the LIVE siphon member promotes the next member", () => {
    const s = useWorkspaceStore.getState();
    s.ensureSiphonQuartet({ vw: 1400, vh: 900 });
    const members = siphonMembers(useWorkspaceStore.getState().panels);
    s.focusPanel(members[2].id);
    s.minimizePanel(members[2].id);
    const after = useWorkspaceStore.getState();
    expect(after.activePanelId).not.toBeNull();
    expect(siphonMembers(after.panels).some((m) => m.id === after.activePanelId)).toBe(true);
  });

  it("ensureSiphonQuartet does not staircase non-terminal / non-quartet panels", () => {
    const s = useWorkspaceStore.getState();
    s.openPanel("chat");
    s.openPanel("research");
    s.openPanel("webview", { url: "https://example.com", title: "Web" });
    const before = useWorkspaceStore.getState().panels.filter((p) => p.type !== "terminal");
    const geoBefore = Object.fromEntries(
      before.map((p) => [p.id, { x: p.x, y: p.y, width: p.width, height: p.height }])
    );

    s.ensureSiphonQuartet({ vw: 1720, vh: 720 });
    const members = siphonMembers(useWorkspaceStore.getState().panels);
    expect(members).toHaveLength(4);
    expect(members[1].x - members[0].x).toBe(36);

    for (const p of useWorkspaceStore.getState().panels.filter((x) => x.type !== "terminal")) {
      expect(isSiphonMember(p)).toBe(false);
      expect(p.x).toBe(geoBefore[p.id].x);
      expect(p.y).toBe(geoBefore[p.id].y);
      expect(p.width).toBe(geoBefore[p.id].width);
      expect(p.height).toBe(geoBefore[p.id].height);
      // Not pulled onto staircase origins
      expect(members.some((m) => m.x === p.x && m.y === p.y)).toBe(false);
    }
  });

  it("cascadePanels on tiny viewport clamps without throw", () => {
    const s = useWorkspaceStore.getState();
    for (let i = 0; i < 4; i++) s.openPanel("terminal", { title: `T${i}` });
    expect(() => s.cascadePanels({ vw: 400, vh: 300 })).not.toThrow();
    const v = useWorkspaceStore.getState().panels.filter((p) => !p.minimized);
    expect(v).toHaveLength(4);
    for (const p of v) {
      expect(p.x).toBeGreaterThanOrEqual(16);
      expect(p.y).toBeGreaterThanOrEqual(48);
      expect(p.x + p.width).toBeLessThanOrEqual(400 - 16);
      expect(p.y + p.height).toBeLessThanOrEqual(300 - 16);
      expect(p.width).toBeGreaterThanOrEqual(280);
      expect(p.height).toBeGreaterThanOrEqual(180);
    }
  });
});

describe("stage mode helpers", () => {
  it("panelStageScale islands only inactive visible panels", () => {
    expect(panelStageScale(false, false, false)).toBe(1);
    expect(panelStageScale(true, true, false)).toBe(1);
    expect(panelStageScale(true, false, true)).toBe(1);
    expect(panelStageScale(true, false, false)).toBe(STAGE_ISLAND_SCALE);
  });

  it("panelStageOpacity uses theater dim when stage on", () => {
    expect(panelStageOpacity(true, false, false, false)).toBe(THEATER_DIM_OPACITY);
    expect(panelStageOpacity(true, true, true, false)).toBe(1);
    expect(panelStageOpacity(false, true, false, false)).toBe(THEATER_DIM_OPACITY);
    expect(panelStageOpacity(false, false, false, false)).toBe(1);
  });

  it("shouldShowStageLetterbox requires stage + atmosphere video", () => {
    const off = defaultAtmospherePrefs();
    const on = { ...defaultAtmospherePrefs(), enabled: true, path: "C:/clip.mp4" };
    expect(shouldShowStageLetterbox(false, on)).toBe(false);
    expect(shouldShowStageLetterbox(true, off)).toBe(false);
    expect(shouldShowStageLetterbox(true, on)).toBe(true);
  });
});

describe("stage mode enter/exit", () => {
  beforeEach(() => {
    __resetWorkspaceStoreForTests();
  });

  it("enter forces theater and latches prior false", () => {
    const s = useWorkspaceStore.getState();
    expect(s.stageMode).toBe(false);
    expect(s.theaterMode).toBe(false);
    s.enterStageMode();
    const after = useWorkspaceStore.getState();
    expect(after.stageMode).toBe(true);
    expect(after.theaterMode).toBe(true);
    expect(after.stageTheaterPrior).toBe(false);
  });

  it("enter latches prior true and exit restores it", () => {
    useWorkspaceStore.getState().setTheaterMode(true);
    useWorkspaceStore.getState().enterStageMode();
    expect(useWorkspaceStore.getState().stageTheaterPrior).toBe(true);
    useWorkspaceStore.getState().exitStageMode();
    const after = useWorkspaceStore.getState();
    expect(after.stageMode).toBe(false);
    expect(after.theaterMode).toBe(true);
    expect(after.stageTheaterPrior).toBe(null);
  });

  it("exit restores prior false", () => {
    useWorkspaceStore.getState().enterStageMode();
    useWorkspaceStore.getState().exitStageMode();
    expect(useWorkspaceStore.getState().theaterMode).toBe(false);
  });

  it("enter/exit are idempotent", () => {
    const s = useWorkspaceStore.getState();
    s.enterStageMode();
    s.enterStageMode();
    expect(useWorkspaceStore.getState().stageTheaterPrior).toBe(false);
    s.exitStageMode();
    s.exitStageMode();
    expect(useWorkspaceStore.getState().stageMode).toBe(false);
  });

  it("toggleTheaterMode while stage on exits and restores prior false", () => {
    useWorkspaceStore.getState().setTheaterMode(false);
    useWorkspaceStore.getState().enterStageMode();
    useWorkspaceStore.getState().toggleTheaterMode();
    const after = useWorkspaceStore.getState();
    expect(after.stageMode).toBe(false);
    expect(after.theaterMode).toBe(false);
  });

  it("toggleTheaterMode while stage on restores prior true (no flip)", () => {
    useWorkspaceStore.getState().setTheaterMode(true);
    useWorkspaceStore.getState().enterStageMode();
    useWorkspaceStore.getState().toggleTheaterMode();
    const after = useWorkspaceStore.getState();
    expect(after.stageMode).toBe(false);
    expect(after.theaterMode).toBe(true);
  });

  it("setTheaterMode(false) while stage on is no-op", () => {
    useWorkspaceStore.getState().enterStageMode();
    useWorkspaceStore.getState().setTheaterMode(false);
    const after = useWorkspaceStore.getState();
    expect(after.stageMode).toBe(true);
    expect(after.theaterMode).toBe(true);
  });

  it("toggleStageMode flips", () => {
    useWorkspaceStore.getState().toggleStageMode();
    expect(useWorkspaceStore.getState().stageMode).toBe(true);
    useWorkspaceStore.getState().toggleStageMode();
    expect(useWorkspaceStore.getState().stageMode).toBe(false);
  });
});
