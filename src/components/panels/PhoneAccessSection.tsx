import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Check,
  Copy,
  ExternalLink,
  Loader2,
  Monitor,
  RefreshCw,
  ShieldAlert,
  Smartphone,
} from "lucide-react";

type RemoteStatus = {
  enabled: boolean;
  url: string | null;
  head_url?: string | null;
  expires_at: number | null;
};

const IS_TAURI =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/**
 * Opt-in phone access. The listener is off by default, the link carries its
 * own short-lived token, and the page never sees the loopback API token.
 */
export function PhoneAccessSection() {
  const [status, setStatus] = useState<RemoteStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<"phone" | "head" | null>(null);
  const linkRef = useRef<HTMLInputElement>(null);
  const headRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!IS_TAURI) return;
    let cancelled = false;
    invoke<RemoteStatus>("cmd_remote_status")
      .then((next) => {
        if (!cancelled) setStatus(next);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  if (!IS_TAURI) return null;

  const enable = async () => {
    if (
      !window.confirm(
        "Phone and head access let anyone with the link answer Boardroom cards, send task follow-ups, and run a real terminal in a task folder from another computer. Use it only on your Tailscale network. Home Wi-Fi is not encrypted, so anyone on it could read the link. Windows may ask for firewall permission. Turn it on?"
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await invoke<RemoteStatus>("cmd_remote_enable");
      setStatus(next);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await invoke<RemoteStatus>("cmd_remote_disable");
      setStatus(next);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const newLink = async () => {
    setBusy(true);
    setError(null);
    try {
      await invoke<RemoteStatus>("cmd_remote_disable");
      const next = await invoke<RemoteStatus>("cmd_remote_enable");
      setStatus(next);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const copy = async (url: string | null | undefined, which: "phone" | "head") => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(which);
    } catch {
      (which === "head" ? headRef : linkRef).current?.select();
      setError("Select the link and copy it manually.");
    }
  };

  const expires = status?.expires_at
    ? new Date(status.expires_at * 1000).toLocaleString()
    : null;

  return (
    <div className="mt-4 rounded-lg bg-white/[0.06] p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Smartphone size={12} className="text-[var(--fg-muted)]" />
          <span className="text-[12px] text-[var(--fg)]">Phone &amp; head access</span>
          <span
            className={`rounded-full border px-2 py-0.5 text-[9px] ${
              status?.enabled
                ? "border-emerald-400/25 text-emerald-300/80"
                : "border-white/10 text-[var(--fg-faint)]"
            }`}
          >
            {status?.enabled ? "on" : "off"}
          </span>
        </div>
        {busy && <Loader2 size={11} className="animate-spin text-[var(--fg-faint)]" />}
      </div>

      <p className="text-[10px] leading-relaxed text-[var(--fg-faint)]">
        A phone window for the Boardroom, alerts and task follow-ups, plus a head mode that runs a
        task's real terminal on a second computer. Not the full Flow desktop. Tailscale only: that
        link is encrypted; home Wi-Fi is not. Anyone with the link can use it. It expires after 12 hours.
      </p>

      {error && (
        <p className="mt-2 rounded-md border border-rose-400/20 bg-rose-400/[0.06] px-2 py-1.5 text-[10px] text-rose-300/90">
          {error}
        </p>
      )}

      {!status?.enabled ? (
        <div className="mt-2 flex items-start gap-2 rounded-md border border-amber-400/15 bg-amber-400/[0.04] px-2 py-2">
          <ShieldAlert size={12} className="mt-0.5 shrink-0 text-amber-300/70" />
          <div className="min-w-0 flex-1">
            <p className="text-[10px] leading-relaxed text-[var(--fg-muted)]">
              Start it only when you want the link. Turning it off closes the port immediately.
            </p>
            <button
              type="button"
              onClick={() => void enable()}
              disabled={busy}
              className="mt-1.5 rounded-md border border-[var(--edge)] px-2 py-1 text-[10px] text-[var(--fg)] hover:bg-white/[0.06] disabled:opacity-40"
            >
              Enable phone access
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-2 space-y-2">
          <div className="flex gap-1.5">
            <input
              ref={linkRef}
              readOnly
              value={status?.url ?? ""}
              aria-label="Phone access link"
              onFocus={(e) => e.currentTarget.select()}
              className="min-w-0 flex-1 rounded-md border border-[var(--edge)] bg-black/25 px-2 py-1.5 text-[10px] text-[var(--fg-muted)] outline-none"
            />
            <button
              type="button"
              onClick={() => void copy(status?.url, "phone")}
              title="Copy phone link"
              aria-label="Copy phone link"
              className="shrink-0 rounded-md border border-[var(--edge)] px-2 text-[var(--fg-muted)] hover:bg-white/[0.06]"
            >
              {copied === "phone" ? <Check size={12} /> : <Copy size={12} />}
            </button>
            <button
              type="button"
              onClick={() => status?.url && window.open(status.url, "_blank", "noopener,noreferrer")}
              title="Open phone page"
              aria-label="Open phone page"
              className="shrink-0 rounded-md border border-[var(--edge)] px-2 text-[var(--fg-muted)] hover:bg-white/[0.06]"
            >
              <ExternalLink size={12} />
            </button>
          </div>
          <div className="rounded-md border border-[var(--edge)] bg-black/15 p-2">
            <div className="mb-1.5 flex items-center gap-1.5">
              <Monitor size={11} className="text-[var(--gold)]" />
              <span className="text-[10px] text-[var(--fg)]">Head mode</span>
              <span className="text-[9px] text-[var(--fg-faint)]">real task terminal</span>
            </div>
            <div className="flex gap-1.5">
              <input
                ref={headRef}
                readOnly
                value={status?.head_url ?? ""}
                aria-label="Head mode link"
                onFocus={(e) => e.currentTarget.select()}
                className="min-w-0 flex-1 rounded-md border border-[var(--edge)] bg-black/25 px-2 py-1.5 text-[10px] text-[var(--fg-muted)] outline-none"
              />
              <button
                type="button"
                onClick={() => void copy(status?.head_url, "head")}
                title="Copy head mode link"
                aria-label="Copy head mode link"
                disabled={!status?.head_url}
                className="shrink-0 rounded-md border border-[var(--edge)] px-2 text-[var(--fg-muted)] hover:bg-white/[0.06] disabled:opacity-40"
              >
                {copied === "head" ? <Check size={12} /> : <Copy size={12} />}
              </button>
              <button
                type="button"
                onClick={() => status?.head_url && window.open(status.head_url, "_blank", "noopener,noreferrer")}
                title="Open head mode"
                aria-label="Open head mode"
                disabled={!status?.head_url}
                className="shrink-0 rounded-md border border-[var(--edge)] px-2 text-[var(--fg-muted)] hover:bg-white/[0.06] disabled:opacity-40"
              >
                <ExternalLink size={12} />
              </button>
            </div>
            <p className="mt-1.5 text-[9px] leading-relaxed text-[var(--fg-faint)]">
              Opens a task's real shell in its folder. One writer per task — close other terminals
              in that task before typing.
            </p>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[9px] text-[var(--fg-faint)]">
              {expires ? `Expires ${expires}` : "Link ready"}
            </span>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => void newLink()}
                disabled={busy}
                className="flex items-center gap-1 rounded-md border border-[var(--edge)] px-2 py-1 text-[10px] text-[var(--fg-muted)] hover:bg-white/[0.06] disabled:opacity-40"
              >
                <RefreshCw size={10} /> New link
              </button>
              <button
                type="button"
                onClick={() => void disable()}
                disabled={busy}
                className="rounded-md border border-[var(--edge)] px-2 py-1 text-[10px] text-[var(--fg-muted)] hover:bg-white/[0.06] disabled:opacity-40"
              >
                Turn off
              </button>
            </div>
          </div>
          <p className="text-[9px] leading-relaxed text-[var(--fg-faint)]">
            On the phone or second computer, open the copied link with Tailscale connected. If
            nothing loads, check Tailscale first; do not fall back to a plain Wi-Fi address.
          </p>
        </div>
      )}
    </div>
  );
}
