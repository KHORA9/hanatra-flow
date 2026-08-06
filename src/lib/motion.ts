import type { Transition } from "framer-motion";

export type MotionPreset = {
  initial: Record<string, number>;
  animate: Record<string, number>;
  exit: Record<string, number>;
  transition: Transition;
};

const INSTANT = 0.01;

function preset(
  initial: Record<string, number>,
  animate: Record<string, number>,
  exit: Record<string, number>,
  duration: number
): MotionPreset {
  return { initial, animate, exit, transition: { duration, ease: "easeOut" } };
}

export const motionPresets = {
  summon: preset(
    { opacity: 0, scale: 0.96 },
    { opacity: 1, scale: 1 },
    { opacity: 0, scale: 0.96 },
    0.15
  ),
  dismiss: preset({ opacity: 1 }, { opacity: 0 }, { opacity: 0 }, 0.12),
  pill: preset({ opacity: 0, y: 10 }, { opacity: 1, y: 0 }, { opacity: 0, y: 8 }, 0.14),
  chrome: preset({ opacity: 0 }, { opacity: 1 }, { opacity: 0 }, 0.18),
  glance: preset({ opacity: 0 }, { opacity: 1 }, { opacity: 0 }, 0.15),
  /** Ambient theater dim / undim (opacity only). */
  theater: preset({ opacity: 0.42 }, { opacity: 1 }, { opacity: 0.42 }, 0.16),
  /** Stage Mode island scale + dim (paired with FloatingPanel). */
  stage: preset(
    { opacity: 0.42, scale: 0.72 },
    { opacity: 1, scale: 1 },
    { opacity: 0.42, scale: 0.72 },
    0.18
  ),
} as const;

export function getMotionPresets(reduced: boolean): typeof motionPresets {
  if (!reduced) return motionPresets;
  const near = (p: MotionPreset): MotionPreset => ({
    ...p,
    initial: { ...p.animate },
    exit: { ...p.animate },
    transition: { ...p.transition, duration: INSTANT },
  });
  return {
    summon: near(motionPresets.summon),
    dismiss: near(motionPresets.dismiss),
    pill: near(motionPresets.pill),
    chrome: near(motionPresets.chrome),
    glance: near(motionPresets.glance),
    theater: near(motionPresets.theater),
    stage: near(motionPresets.stage),
  };
}

/** Browser helper — false in SSR / vitest without matchMedia. */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Snappy settle when a panel commits into an edge-snap zone. */
export function snapSettleTransition(reduced: boolean): Transition {
  if (reduced) return { duration: INSTANT };
  return { type: "spring", stiffness: 420, damping: 34, mass: 0.85 };
}

/**
 * Safety timeout if FloatingPanel onAnimationComplete never fires.
 * Prefer clearing settle via onAnimationComplete; these are ceilings only.
 * 450ms covers the 420/34/0.85 settle spring (~350-500ms worst case) with a
 * genuine bound — the old 800ms held native webviews frozen far past the
 * spring's real end.
 */
export const SNAP_SETTLE_SAFETY_MS = {
  reduced: 80,
  normal: 450,
} as const;

/** Sticky preview ghost morph between zones (slightly snappier than settle). */
export function snapPreviewTransition(reduced: boolean): Transition {
  if (reduced) return { duration: INSTANT };
  return { type: "spring", stiffness: 520, damping: 38, mass: 0.7 };
}
