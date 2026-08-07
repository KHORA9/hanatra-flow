import { useState, useEffect } from "react";
import { Search, Plus, Globe, Trash2, Loader2 } from "lucide-react";
import { api } from "@/lib/api";
import { useWorkspaceStore } from "@/stores/workspace-store";

interface Bookmark {
  title: string;
  url: string;
  tag: string;
}

const SETTING_KEY = "research-bookmarks";

const DEFAULT_BOOKMARKS: Bookmark[] = [
  { title: "Tauri v2 Docs", url: "https://v2.tauri.app", tag: "dev" },
  { title: "DeepSeek Platform", url: "https://platform.deepseek.com", tag: "ai" },
  { title: "Rust Axum Guide", url: "https://docs.rs/axum", tag: "dev" },
];

export function ResearchPanelContent() {
  const openPanel = useWorkspaceStore((s) => s.openPanel);
  const [query, setQuery] = useState("");
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<Bookmark>({ title: "", url: "", tag: "" });

  // Load persisted bookmarks on mount (seed defaults on first run).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { value } = await api.getSetting(SETTING_KEY);
        const parsed: Bookmark[] = value ? JSON.parse(value) : DEFAULT_BOOKMARKS;
        if (!cancelled) setBookmarks(parsed);
      } catch {
        if (!cancelled) setBookmarks(DEFAULT_BOOKMARKS);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const persist = (next: Bookmark[]) => {
    setBookmarks(next);
    api.saveSetting(SETTING_KEY, JSON.stringify(next)).catch(() => {});
  };

  const addBookmark = () => {
    const title = draft.title.trim();
    let url = draft.url.trim();
    if (!title || !url) return;
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
    persist([...bookmarks, { title, url, tag: draft.tag.trim() || "link" }]);
    setDraft({ title: "", url: "", tag: "" });
    setAdding(false);
  };

  const removeBookmark = (url: string) => persist(bookmarks.filter((b) => b.url !== url));

  const open = (url: string) => openPanel("webview", { url });

  const filtered = bookmarks.filter(
    (b) =>
      b.title.toLowerCase().includes(query.toLowerCase()) ||
      b.tag.toLowerCase().includes(query.toLowerCase()) ||
      b.url.toLowerCase().includes(query.toLowerCase())
  );

  return (
    <div className="flex h-full flex-col p-3">
      {/* Search */}
      <div className="mb-3 flex items-center gap-2 rounded-lg bg-white/[0.06] px-3 py-2">
        <Search size={12} className="text-[var(--fg-faint)]" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search research..."
          className="flex-1 bg-transparent text-[12px] text-[var(--fg)] placeholder:text-[var(--fg-faint)] focus:outline-none"
        />
      </div>

      {/* Bookmarks */}
      <div className="flex-1 space-y-1 overflow-y-auto scrollbar-ghost">
        <p className="mb-2 text-[10px] uppercase tracking-widest text-[var(--fg-faint)]">Bookmarks</p>
        {loading ? (
          <div className="flex items-center gap-2 px-1 text-[11px] text-[var(--fg-faint)]">
            <Loader2 size={11} className="animate-spin" /> loading
          </div>
        ) : filtered.length === 0 ? (
          <p className="px-1 text-[11px] text-[var(--fg-faint)]">No matches</p>
        ) : (
          filtered.map((b) => (
            <div
              key={b.url}
              className="group flex items-center gap-2 rounded-lg px-2.5 py-2 transition-colors hover:bg-white/[0.06]"
            >
              <button onClick={() => open(b.url)} className="flex flex-1 items-center gap-2 text-left">
                <Globe size={11} className="text-[var(--fg-faint)] group-hover:text-indigo-400/70" />
                <span className="flex-1 truncate text-[12px] text-[var(--fg-muted)] group-hover:text-[var(--fg)]">{b.title}</span>
              </button>
              <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[9px] text-[var(--fg-faint)]">{b.tag}</span>
              <button
                onClick={() => removeBookmark(b.url)}
                className="text-[var(--fg-faint)] opacity-0 transition-opacity hover:text-red-400/80 group-hover:opacity-100"
                title="Remove"
              >
                <Trash2 size={11} />
              </button>
            </div>
          ))
        )}
      </div>

      {/* Add bookmark */}
      {adding ? (
        <div className="mt-2 space-y-1.5 rounded-lg bg-white/[0.06] p-2.5">
          <input
            autoFocus
            value={draft.title}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            placeholder="Title"
            className="w-full rounded-md bg-white/[0.06] px-2.5 py-1.5 text-[11px] text-[var(--fg)] placeholder:text-[var(--fg-faint)]/60 focus:outline-none"
          />
          <input
            value={draft.url}
            onChange={(e) => setDraft({ ...draft, url: e.target.value })}
            onKeyDown={(e) => { if (e.key === "Enter") addBookmark(); }}
            placeholder="URL (e.g. chat.z.ai)"
            className="w-full rounded-md bg-white/[0.06] px-2.5 py-1.5 text-[11px] text-[var(--fg)] placeholder:text-[var(--fg-faint)]/60 focus:outline-none"
          />
          <div className="flex gap-1.5">
            <input
              value={draft.tag}
              onChange={(e) => setDraft({ ...draft, tag: e.target.value })}
              placeholder="tag"
              className="flex-1 rounded-md bg-white/[0.06] px-2.5 py-1.5 text-[11px] text-[var(--fg)] placeholder:text-[var(--fg-faint)]/60 focus:outline-none"
            />
            <button
              onClick={addBookmark}
              disabled={!draft.title.trim() || !draft.url.trim()}
              className="rounded-md bg-indigo-500/10 px-3 py-1.5 text-[11px] text-indigo-400/80 transition-colors hover:bg-indigo-500/20 disabled:opacity-30"
            >
              Add
            </button>
            <button
              onClick={() => { setAdding(false); setDraft({ title: "", url: "", tag: "" }); }}
              className="rounded-md px-2 py-1.5 text-[11px] text-[var(--fg-faint)] hover:text-[var(--fg-muted)]"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button
          onClick={() => setAdding(true)}
          className="mt-2 flex items-center justify-center gap-1.5 rounded-lg py-2 text-[11px] text-[var(--fg-faint)] transition-colors hover:bg-white/[0.06] hover:text-[var(--fg-muted)]"
        >
          <Plus size={11} /> Add bookmark
        </button>
      )}
    </div>
  );
}
