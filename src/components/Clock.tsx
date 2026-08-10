import { useEffect, useState } from "react";

/** Ticking wall clock — hours:minutes:seconds in the frameless title strip. */
export function Clock() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <span className="select-none font-mono text-[11px] tabular-nums text-[var(--fg-muted)]">
      {now.toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })}
    </span>
  );
}
