import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { api, sessionTokenQuery } from "@/lib/api";
import { perfCount } from "@/lib/perf-probe";

const WS_URL = "ws://127.0.0.1:19473/ws/terminal";
const CWD_SETTING = "terminal-cwd";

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

  useEffect(() => {
    if (!termRef.current) return;

    // Create xterm instance
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: '"JetBrains Mono", "Fira Code", monospace',
      theme: {
        background: "#0d0d12",
        foreground: "#e8e6e3",
        cursor: "#6366f1",
        selectionBackground: "rgba(99, 102, 241, 0.25)",
        black: "#1e1e2e",
        red: "#f38ba8",
        green: "#a6e3a1",
        yellow: "#f9e2af",
        blue: "#89b4fa",
        magenta: "#cba6f7",
        cyan: "#94e2d5",
        white: "#e8e6e3",
      },
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(termRef.current);
    fitAddon.fit();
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
      const socket = new WebSocket(`${WS_URL}?${qs}`);
      ws = socket;

      socket.onopen = () => sendSize();

      socket.onmessage = (event) => {
        perfCount(ghostedRef.current ? "pty.frameGhosted" : "pty.frameLive");
        term.write(event.data);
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
