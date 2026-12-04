import { useWorkspaceStore, siphonMembers, liveSiphonId } from "@/stores/workspace-store";
import { RadarDot } from "@/components/RadarDot";

interface SiphonTabStripProps {
  /** Panel that owns this strip (any Quartet member). */
  panelId: string;
}

/**
 * Four ticks on the **live** Quartet title bar only. Click siphons live focus to that slot.
 * Subscribes to a string signature so non-siphon geometry writes don't re-render the strip.
 */
export function SiphonTabStrip({ panelId }: SiphonTabStripProps) {
  const siphonTo = useWorkspaceStore((s) => s.siphonTo);
  const sig = useWorkspaceStore((s) => {
    const members = siphonMembers(s.panels);
    if (members.length === 0) return "";
    if (!members.some((m) => m.id === panelId)) return "";
    const live = liveSiphonId(s.panels, s.activePanelId) ?? "";
    return `${live}\n${members.map((m) => `${m.id}\t${m.title}`).join("\n")}`;
  });
  if (!sig) return null;

  const [liveId, ...rows] = sig.split("\n");
  const members = rows.map((row) => {
    const tab = row.indexOf("\t");
    return { id: row.slice(0, tab), title: row.slice(tab + 1) };
  });

  return (
    <div
      className="flex items-center gap-0.5"
      role="tablist"
      aria-label="Siphon Quartet"
      onMouseDown={(e) => e.stopPropagation()}
    >
      {members.map((m, i) => {
        const selected = liveId === m.id;
        return (
          <button
            key={m.id}
            type="button"
            role="tab"
            tabIndex={-1}
            aria-selected={selected}
            title={m.title || `Slot ${i + 1}`}
            onClick={(e) => {
              e.stopPropagation();
              siphonTo(m.id);
            }}
            className={
              selected
                ? "flex h-5 min-w-5 items-center justify-center rounded px-1.5 text-[10px] font-medium text-[var(--fg)] bg-peach-500/35"
                : "flex h-5 min-w-5 items-center justify-center rounded px-1.5 text-[10px] font-medium text-[#5a5864] transition-colors hover:text-[#9a98a0] hover:bg-white/5"
            }
          >
            {i + 1}
            <RadarDot panelId={m.id} className="ml-1" />
          </button>
        );
      })}
    </div>
  );
}
