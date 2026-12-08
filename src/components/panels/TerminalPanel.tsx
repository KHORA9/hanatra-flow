import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { api, sessionTokenQuery, wsBase } from "@/lib/api";
import { perfCount } from "@/lib/perf-probe";
import { RadarTracker, stripAnsi } from "@/lib/agent-radar";
import { useRadarStore } from "@/stores/radar-store";
import { checkTerminal } from "@/lib/boardroom";
import { useWindowInFront } from "@/lib/window-focus";
import { registerTerminalInput } from "@/lib/terminal-input";

const CWD_SETTING = "terminal-cwd";
/** A single flush this large means output is flooding, not interactive. */
const FLOOD_BYTES_PER_FLUSH = 8 * 1024;
/** Stay in flood cadence this long after the last heavy flush. */
const FLOOD_HOLD_MS = 300;
/** Flush interval while flooding (~20 render passes/s). */
const FLOOD_FLUSH_MS = 50;

/** Minimum time the "Starting…" overlay stays up. */
const MIN_STARTING_MS = 1500;

/** Bleed law: the room shows through the terminal. Aggressive translucency —
 *  the shell slab, kiss lighting and atmosphere video read THROUGH the CLI. */
const TERMINAL_THEME = {
  background: "rgba(11, 3, 14, 0.12)",
  foreground: "#F7F0EA",
  cursor: "#53E0EA",
  cursorAccent: "#0B030E",
  selectionBackground: "rgba(255, 196, 155, 0.25)",
  black: "#2a0d1f",
  red: "#f38ba8",
  green: "#a6e3a1",
  yellow: "#ffc49b",
  blue: "#c7b8e8",
  magenta: "#cba6f7",
  cyan: "#53E0EA",
  white: "#F7F0EA",
} as const;

export function TerminalPanelContent({
  cmd,
  cwd: folder,
  panelId,
  inputId,
  seen = true,
  ghosted = false,
  stdinMuted = false,
}: {
  cmd?: string;
  /** Start here instead of the default folder (a project's windows, reopened). */
  cwd?: string;
  /** Agent Radar key. Without it the terminal is not tracked. */
  panelId?: string;
  /** Review-room target id (separate from the Radar panel key). */
  inputId?: string;
  /** Operator is looking at this terminal right now (live + focused + visible). */
  seen?: boolean;
  /** Siphon Quartet ghost — hide paint, keep PTY/ws alive. */
  ghosted?: boolean;
  /**
   * Block PTY input / autofocus without hiding paint.
   * Used for z-fallback “live” while workspace focus is outside the Quartet
   * (stops xterm stealing keys from chat/settings/etc).
   */
  stdinMuted?: boolean;
}) {
  const termRef = useRef<HTMLDivElement>(null);
  const termInstanceRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const sendSizeRef = useRef<(() => void) | null>(null);
  const ghostedRef = useRef(ghosted);
  const stdinMutedRef = useRef(stdinMuted);
  const seenRef = useRef(seen);
  ghostedRef.current = ghosted;
  stdinMutedRef.current = stdinMuted;
  // "Starting…" overlay: slow-starting CLI TUIs render a blank screen for
  // seconds — show the launch until a minimum display time has passed AND the
  // tool has printed. Early escape-only output (TUI setup) doesn't count, but
  // early VISIBLE text does: a fast tool may never print again.
  const [started, setStarted] = useState(!cmd);
  const startedRef = useRef(!cmd);
  const mountedAtRef = useRef(Date.now());
  const startTimerRef = useRef(0);
  const finishStarting = () => {
    clearTimeout(startTimerRef.current);
    startTimerRef.current = 0;
    if (startedRef.current) return;
    startedRef.current = true;
    setStarted(true);
  };
  const noteOutput = (text: string) => {
    if (startedRef.current || startTimerRef.current) return;
    const left = MIN_STARTING_MS - (Date.now() - mountedAtRef.current);
    if (left <= 0) finishStarting();
    else if (stripAnsi(text).trim()) {
      startTimerRef.current = window.setTimeout(finishStarting, left);
    }
  };
  // Alt-tabbed away = not looking, even if this is the active panel.
  const windowInFront = useWindowInFront();
  const looking = seen && windowInFront;
  seenRef.current = looking;
  const inputBlocked = () => ghostedRef.current || stdinMutedRef.current;
  /** Streaming UTF-8 decoder — handles multibyte chars split across WS frames. */
  const decoderRef = useRef<TextDecoder | null>(null);
  if (!decoderRef.current) decoderRef.current = new TextDecoder("utf-8");
  /** Ghost output buffer: bounded (see MAX_GHOST_BUFFER_BYTES); flushed on
      un-ghost so hidden Quartet members don't pump xterm render cost (P1-1)
      AND a long-ghosted agent can't replay megabytes into the renderer. */
  const ghostBufferRef = useRef<string[]>([]);
  const ghostBytesRef = useRef(0);
  /** Set by the socket effect: emits pending + ghost backlog in order. */
  const drainGhostRef = useRef<(() => void) | null>(null);
  /** Set by the socket effect: writes what waits for the next frame. */
  const flushRef = useRef<(() => void) | null>(null);
  /** Cap the replayed backlog to ~64KB (a few terminal screens) — drop the rest. */
  const MAX_GHOST_BUFFER_BYTES = 64 * 1024;
  /** Coalescer cap: rAF is throttled in hidden tabs — bound the pending write. */
  const MAX_PENDING_WRITE_BYTES = 64 * 1024;

  useEffect(() => {
    if (!termRef.current) return;

    // Create xterm instance
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: '"JetBrains Mono", "Fira Code", monospace',
      allowTransparency: true,
      theme: { ...TERMINAL_THEME },
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(termRef.current);
    fitAddon.fit();
    // NOTE: no WebGL addon — it paints its canvas bitmap opaque, which kills
    // the SOVEREIGN bleed (room showing through the CLI). The DOM renderer
    // honors allowTransparency. If Quartet perf ever demands WebGL back, it
    // must first ship a transparency fix upstream.
    termInstanceRef.current = term;
    fitAddonRef.current = fitAddon;
    // Apply current mute state immediately (mount may be mid-siphon).
    term.options.disableStdin = inputBlocked();
    term.options.cursorBlink = !inputBlocked();
    if (inputBlocked()) term.blur();

    let disposed = false;
    let ws: WebSocket | null = null;
    let unregisterInput: (() => void) | null = null;
    // Agent Radar: watches the raw stream (live AND ghosted) for questions,
    // errors and finished runs. feed() is O(1); judging waits for quiet.
    const radar = panelId
      ? new RadarTracker((state, detail) => {
          const was = useRadarStore.getState().entries[panelId]?.state;
          useRadarStore.getState().report(panelId, state, detail, seenRef.current);
          // Came to rest after work: a tool without hooks may have left a change unpresented.
          if (was === "working" && state !== "working") void checkTerminal(panelId);
        }, undefined, (then) => {
          // A ghost's backlog and a frame still waiting to paint belong on it too.
          drainGhostRef.current?.();
          flushRef.current?.();
          term.write("", () => {
            if (disposed) return;
            const buf = term.buffer.active;
            then(
              Array.from({ length: term.rows }, (_, y) =>
                buf.getLine(buf.baseY + y)?.translateToString(true) ?? ""
              )
            );
          });
        })
      : null;
    let resizeObserver: ResizeObserver | null = null;
    let fitRaf = 0;

    const sendSize = () => {
      const dims = fitAddon.proposeDimensions();
      if (dims && ws && ws.readyState === WebSocket.OPEN) {
        const buf = new Uint8Array(4);
        buf[0] = (dims.rows >> 8) & 0xff;
        buf[1] = dims.rows & 0xff;
        buf[2] = (dims.cols >> 8) & 0xff;
        buf[3] = dims.cols & 0xff;
        ws.send(buf);
      }
    };
    sendSizeRef.current = sendSize;

    const fitIfPainted = () => {
      // Ghost / display:none (minimized parent): skip fit — zero rects thrash
      // xterm measure + PTY resize for Quartet siblings during layout.
      if (ghostedRef.current) return;
      const el = termRef.current;
      if (!el || el.clientWidth < 2 || el.clientHeight < 2) return;
      fitAddon.fit();
      sendSize();
    };

    // Read the user's default working directory, then connect to the PTY so
    // the shell starts in their project instead of the process default.
    // WebSocket cannot set Authorization headers — pass the session token as ?token=.
    let writeRaf = 0;
    let writeTimer = 0;
    (async () => {
      let cwd = folder ?? "";
      if (!cwd) try {
        const { value } = await api.getSetting(CWD_SETTING);
        cwd = (value || "").trim();
      } catch {
        /* fall back to the backend process default */
      }
      if (disposed) return;

      let tokenQs = "";
      try {
        tokenQs = await sessionTokenQuery();
      } catch {
        term.write(
          "\x1b[31m[session token unavailable — is the Tauri backend running?]\x1b[0m\r\n"
        );
        return;
      }
      if (disposed) return;

      const params = new URLSearchParams();
      if (cmd) params.set("cmd", cmd);
      if (cwd) params.set("cwd", cwd);
      if (panelId) params.set("panel", panelId);
      const rest = params.toString();
      const qs = rest ? `${tokenQs}&${rest}` : tokenQs;
      const socket = new WebSocket(`${await wsBase()}/terminal?${qs}`);
      // ArrayBuffer frames are delivered synchronously and in order — the Blob
      // default needs an async arrayBuffer() hop per frame (extra allocation,
      // and a streaming decoder must never see frames out of order).
      socket.binaryType = "arraybuffer";
      ws = socket;

      socket.onopen = () => {
        sendSize();
        // Review-room batch target: accepts text without submitting it.
        if (inputId) {
          unregisterInput = registerTerminalInput(inputId, (text) => {
            if (socket.readyState !== WebSocket.OPEN) return false;
            socket.send(text);
            return true;
          });
        }
        // Immediate feedback: slow-starting CLI TUIs (opencode, hermes, cmdc…)
        // render a blank screen for seconds — say what's launching so the
        // terminal never reads as broken.
        if (cmd) {
          term.write(`\r\n\x1b[90m[launching ${cmd}...]\x1b[0m\r\n`);
        }
      };

      socket.onmessage = (event) => {
        // Backend now sends RAW BINARY frames (PTY bytes); decode with a
        // streaming TextDecoder so split multibyte sequences survive.
        if (event.data instanceof Blob) {
          void (async () => {
            const buf = new Uint8Array(await event.data.arrayBuffer());
            handlePtyBytes(buf);
          })();
          return;
        }
        if (typeof event.data === "string") {
          // Fallback: some proxies/tests may deliver text frames.
          handlePtyBytes(new TextEncoder().encode(event.data));
          return;
        }
        // ArrayBuffer / ArrayBufferView (Node/undici)
        const buf =
          event.data instanceof ArrayBuffer
            ? new Uint8Array(event.data)
            : new Uint8Array(event.data as ArrayBuffer);
        handlePtyBytes(buf);
      };

      const handlePtyBytes = (buf: Uint8Array) => {
        perfCount(ghostedRef.current ? "pty.frameGhosted" : "pty.frameLive");
        const text = decoderRef.current?.decode(buf, { stream: true }) ?? "";
        if (text) noteOutput(text);
        radar?.feed(text);
        if (ghostedRef.current) {
          // Ghost: buffer (bounded) instead of pumping xterm hidden canvases.
          ghostBufferRef.current.push(text);
          ghostBytesRef.current += text.length;
          // Hard byte cap — a long agent run can't grow this unboundedly and
          // replay megabytes on un-ghost. Running counter keeps this O(1).
          while (
            ghostBytesRef.current > MAX_GHOST_BUFFER_BYTES &&
            ghostBufferRef.current.length > 1
          ) {
            const dropped = ghostBufferRef.current.shift() || "";
            ghostBytesRef.current -= dropped.length;
          }
          return;
        }
        writeToTerm(text);
      };

      // Single write funnel — WS flush and the un-ghost effect both call this,
      // so buffered ghost output is always emitted before new live frames and
      // writes can never interleave.
      //
      // rAF-aligned coalescing: under sustained output (flood) PTY frames
      // arrive faster than the DOM renderer can paint — each term.write
      // triggers a render pass. Batching into one write per animation frame
      // gives the renderer one pass per frame instead of one per WS frame.
      //
      // Flood cadence: when output is sustained (a build log, an agent dump),
      // every xterm DOM render pass re-lays-out the whole viewport. Dropping to
      // ~20 flushes/s while flooding halves+ the render work with no visible
      // loss (nobody reads 60 screens/s); typing/echo stays on rAF.
      let pendingWrite = "";
      let floodUntil = 0;
      const flushWrite = () => {
        if (writeRaf) {
          window.cancelAnimationFrame(writeRaf);
          writeRaf = 0;
        }
        if (writeTimer) {
          clearTimeout(writeTimer);
          writeTimer = 0;
        }
        if (pendingWrite) {
          const text = pendingWrite;
          pendingWrite = "";
          if (text.length >= FLOOD_BYTES_PER_FLUSH) {
            floodUntil = performance.now() + FLOOD_HOLD_MS;
          }
          term.write(text);
        }
      };
      flushRef.current = flushWrite;
      const scheduleWrite = (text: string) => {
        if (pendingWrite.length + text.length > MAX_PENDING_WRITE_BYTES) {
          flushWrite();
        }
        pendingWrite += text;
        if (writeRaf || writeTimer) return;
        if (performance.now() < floodUntil) {
          writeTimer = window.setTimeout(flushWrite, FLOOD_FLUSH_MS);
        } else {
          writeRaf = window.requestAnimationFrame(flushWrite);
        }
      };
      const drainGhost = () => {
        if (ghostBufferRef.current.length === 0) return;
        // Anything already pending predates the ghost backlog — emit it first.
        flushWrite();
        term.write(ghostBufferRef.current.join(""));
        ghostBufferRef.current = [];
        ghostBytesRef.current = 0;
      };
      drainGhostRef.current = drainGhost;
      const writeToTerm = (text: string) => {
        drainGhost();
        scheduleWrite(text);
      };

      // Last words go after everything the tool printed, ghost backlog included.
      const writeFinal = (text: string) => {
        drainGhost();
        flushWrite();
        term.write(text);
      };

      socket.onclose = () => {
        if (disposed) return;
        finishStarting();
        radar?.close();
        writeFinal("\r\n\x1b[90m[session ended]\x1b[0m\r\n");
      };

      socket.onerror = () => {
        if (disposed) return;
        writeFinal("\x1b[31m[connection failed - is the backend running?]\x1b[0m\r\n");
      };

      // Forward terminal input to WebSocket — never into a muted/ghosted PTY.
      term.onData((data) => {
        if (inputBlocked()) return;
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(data);
        }
      });

      // Coalesce ResizeObserver storms (drag/cascade) to one fit per frame.
      resizeObserver = new ResizeObserver(() => {
        if (fitRaf) return;
        fitRaf = window.requestAnimationFrame(() => {
          fitRaf = 0;
          fitIfPainted();
        });
      });
      resizeObserver.observe(termRef.current as HTMLDivElement);
    })();

    return () => {
      disposed = true;
      clearTimeout(startTimerRef.current);
      startTimerRef.current = 0;
      if (fitRaf) window.cancelAnimationFrame(fitRaf);
      if (writeRaf) window.cancelAnimationFrame(writeRaf);
      if (writeTimer) clearTimeout(writeTimer);
      drainGhostRef.current = null;
      flushRef.current = null;
      radar?.dispose();
      if (panelId) useRadarStore.getState().remove(panelId);
      resizeObserver?.disconnect();
      unregisterInput?.();
      ws?.close();
      termInstanceRef.current = null;
      fitAddonRef.current = null;
      sendSizeRef.current = null;
      term.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cmd, inputId]);

  // Looking at the terminal answers its alert; leaving a question unanswered
  // raises it again.
  useEffect(() => {
    if (!panelId) return;
    const radarStore = useRadarStore.getState();
    if (looking) radarStore.acknowledge(panelId);
    else radarStore.lookAway(panelId);
  }, [looking, panelId]);

  // Live theme — existing terminals re-skin in place (no recreation needed).
  useEffect(() => {
    const term = termInstanceRef.current;
    if (term) term.options.theme = { ...TERMINAL_THEME };
  }, [TERMINAL_THEME]);

  // Siphon: blur + disable stdin when ghosted or focus is elsewhere;
  // only autofocus when this panel is the interactive live slot.
  useEffect(() => {
    const term = termInstanceRef.current;
    if (!term) return;
    const blocked = ghosted || stdinMuted;
    term.options.disableStdin = blocked;
    // Cursor blink is a continuous rAF-ish timer — off for ghosts/muted.
    term.options.cursorBlink = !blocked;
    if (blocked) {
      term.blur();
    } else {
      // Un-ghost: flush any buffered ghost output (P1-1) then restore focus.
      drainGhostRef.current?.();
      // preventScroll: xterm's helper <textarea> sits at the cursor; a plain
      // focus() makes the browser scroll the overflow-hidden app root to
      // reveal it, shoving the whole workspace off-screen with no way back.
      if (term.textarea) term.textarea.focus({ preventScroll: true });
      else term.focus();
      // Restore paint size after un-ghost (parent may have been display:none).
      const fit = fitAddonRef.current;
      const el = termRef.current;
      if (fit && el && el.clientWidth >= 2 && el.clientHeight >= 2) {
        fit.fit();
        sendSizeRef.current?.();
      }
    }
  }, [ghosted, stdinMuted]);

  return (
    <div className="relative h-full w-full">
      <div
        ref={termRef}
        className="h-full w-full"
        style={
          ghosted
            ? { opacity: 0, visibility: "hidden", pointerEvents: "none" }
            : undefined
        }
        aria-hidden={ghosted || undefined}
      />
      {!started && cmd && !ghosted && (
        <div className="pointer-events-none absolute inset-0 z-[3] flex items-center justify-center">
          <span className="flex items-center gap-2 text-[11px] text-[var(--fg-faint)]">
            <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--accent)]/70" />
            Starting {cmd}…
          </span>
        </div>
      )}
    </div>
  );
}
