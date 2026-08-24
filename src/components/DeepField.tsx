import { useEffect, useRef } from "react";

/**
 * Deep field — three slow color worlds behind everything (v5 anchor).
 * Pure CSS blobs + rAF-lerp parallax ≤16px. No decoder cost; hidden entirely
 * when atmosphere video paints (video wins the backdrop).
 */
export function DeepField() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    let tx = 0, ty = 0, cx = 0, cy = 0, raf = 0;
    const onMove = (e: MouseEvent) => {
      tx = e.clientX / window.innerWidth - 0.5;
      ty = e.clientY / window.innerHeight - 0.5;
    };
    const loop = () => {
      cx += (tx - cx) * 0.035;
      cy += (ty - cy) * 0.035;
      if (ref.current) {
        ref.current.style.transform = `translate(${(cx * -16).toFixed(2)}px, ${(cy * -12).toFixed(2)}px)`;
      }
      raf = requestAnimationFrame(loop);
    };
    document.addEventListener("mousemove", onMove);
    raf = requestAnimationFrame(loop);
    return () => {
      document.removeEventListener("mousemove", onMove);
      cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <div ref={ref} className="deep-field" aria-hidden>
      <i className="d1" />
      <i className="d2" />
      <i className="d3" />
    </div>
  );
}
