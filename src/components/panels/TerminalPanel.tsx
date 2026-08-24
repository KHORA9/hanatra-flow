import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { api, sessionTokenQuery, wsBase } from "@/lib/api";
import { perfCount } from "@/lib/perf-probe";

const CWD_SETTING = "terminal-cwd";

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
  ghosted = false,
  stdinMuted = false,
}: {
  cmd?: string;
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
  ghostedRef.current = ghosted;
  stdinMutedRef.current = stdinMuted;
  const inputBlocked = () => ghostedRef.current || stdinMutedRef.current;
  /** Streaming UTF-8 decoder — handles multibyte chars split across WS frames. */
  const decoderRef = useRef<TextDecoder | null>(null);
  if (!decoderRef.current) decoderRef.current = new TextDecoder("utf-8");
  /** Ghost output buffer: bounded (see MAX_GHOST_BUFFER_BYTES); flushed on
      un-ghost so hidden Quartet members don't pump xterm render cost (P1-1)
      AND a long-ghosted agent can't replay megabytes into the renderer. */
  const ghostBufferRef = useRef<string[]>([]);
  /** Cap the replayed backlog to ~64KB (a few terminal screens) — drop the rest. */
  const MAX_GHOST_BUFFER_BYTES = 64 * 1024;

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
    (async () => {
      let cwd = "";
      try {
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
      const rest = params.toString();
      const qs = rest ? `${tokenQs}&${rest}` : tokenQs;
      const socket = new WebSocket(`${await wsBase()}/terminal?${qs}`);
      ws = socket;

      socket.onopen = () => sendSize();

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
        if (ghostedRef.current) {
          // Ghost: buffer (bounded) instead of pumping xterm hidden canvases.
          ghostBufferRef.current.push(text);
          // Hard byte cap — a long agent run can't grow this unboundedly and
          // replay megabytes on un-ghost.
          let bytes = ghostBufferRef.current.reduce((n, s) => n + s.length, 0);
          while (bytes > MAX_GHOST_BUFFER_BYTES && ghostBufferRef.current.length > 1) {
            const dropped = ghostBufferRef.current.shift() || "";
            bytes -= dropped.length;
          }
          return;
        }
        writeToTerm(text);
      };

      // Single write funnel — WS flush and the un-ghost effect both call this,
      // so buffered ghost output is always emitted before new live frames and
      // writes can never interleave.
      const writeToTerm = (text: string) => {
        if (ghostBufferRef.current.length > 0) {
          term.write(ghostBufferRef.current.join(""));
          ghostBufferRef.current = [];
        }
        term.write(text);
      };

      socket.onclose = () => {
        term.write("\r\n\x1b[90m[session ended]\x1b[0m\r\n");
      };

      socket.onerror = () => {
        term.write("\x1b[31m[connection failed - is the backend running?]\x1b[0m\r\n");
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
      if (fitRaf) window.cancelAnimationFrame(fitRaf);
      resizeObserver?.disconnect();
      ws?.close();
      termInstanceRef.current = null;
      fitAddonRef.current = null;
      sendSizeRef.current = null;
      term.dispose();
    };
  }, [cmd]);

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
      if (ghostBufferRef.current.length > 0) {
        term.write(ghostBufferRef.current.join(""));
        ghostBufferRef.current = [];
      }
      term.focus();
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
  );
}
