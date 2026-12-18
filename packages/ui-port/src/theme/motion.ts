/**
 * Shared Material Design 3 motion tokens for Web and Mobile.
 * Uses Emphasized curves for overlays, Standard curves for utilitarian motion,
 * and asymmetric enter > exit durations.
 */

export type CubicBezierTuple = readonly [number, number, number, number];

export const MOTION_EASING = {
  /** M3 Standard: on-screen state changes (tab/segment indicators, control state, chevrons). */
  standard: [0.2, 0, 0, 1] as const satisfies CubicBezierTuple,
  /** M3 Standard Decelerate: utilitarian entrances (scrims, popovers, menus, toasts). */
  standardDecelerate: [0, 0, 0, 1] as const satisfies CubicBezierTuple,
  /** M3 Standard Accelerate: utilitarian exits (scrims, popovers, menus, toasts). */
  standardAccelerate: [0.3, 0, 1, 1] as const satisfies CubicBezierTuple,
  /** M3 Emphasized Decelerate: prominent surfaces entering (bottom sheets, dialogs, palette). */
  emphasizedDecelerate: [0.05, 0.7, 0.1, 1] as const satisfies CubicBezierTuple,
  /** M3 Emphasized Accelerate: prominent surfaces exiting (bottom sheets, dialogs, palette). */
  emphasizedAccelerate: [0.3, 0, 0.8, 0.15] as const satisfies CubicBezierTuple,
} as const;

export type MotionEasingName = keyof typeof MOTION_EASING;

export const cubicBezierCss = ([x1, y1, x2, y2]: CubicBezierTuple): string =>
  `cubic-bezier(${x1}, ${y1}, ${x2}, ${y2})`;

export const MOTION_EASING_CSS: Readonly<Record<MotionEasingName, string>> = {
  standard: cubicBezierCss(MOTION_EASING.standard),
  standardDecelerate: cubicBezierCss(MOTION_EASING.standardDecelerate),
  standardAccelerate: cubicBezierCss(MOTION_EASING.standardAccelerate),
  emphasizedDecelerate: cubicBezierCss(MOTION_EASING.emphasizedDecelerate),
  emphasizedAccelerate: cubicBezierCss(MOTION_EASING.emphasizedAccelerate),
};

/** Duration ladder in milliseconds, aligned to Material 3 50ms steps. */
export const MOTION_DURATION_MS = {
  /** Quick exits (popovers, menus, infotips, palette exit, reduced-motion exit). */
  exitQuick: 100,
  /** Micro-interactions (button/input/chip states, checkbox, chevron, popover enter, reduced-motion enter). */
  micro: 150,
  /** High-frequency command palette enter. */
  paletteEnter: 150,
  /** Dialog, toast, and dialog scrim exit. */
  exit: 150,
  /** On-screen indicators (tabs, segmented control, progress bar). */
  indicator: 200,
  /** Transient toast / snackbar enter. */
  toastEnter: 200,
  /** Bottom sheet and sheet scrim exit. */
  sheetExit: 200,
  /** Modal dialog enter and scrim fade-in. */
  dialogEnter: 250,
  /** Bottom sheet / drawer enter (larger vertical travel distance). */
  sheetEnter: 350,
  /** Continuous loops (DESIGN.md). */
  spinner: 750,
  shimmer: 1150,
  indeterminate: 1400,
  reducedPulse: 2200,
} as const;

export type MotionDurationName = keyof typeof MOTION_DURATION_MS;

export interface MotionPhase {
  readonly durationMs: number;
  readonly easing: MotionEasingName;
}

export interface OverlayMotionSpec {
  readonly enter: MotionPhase;
  readonly exit: MotionPhase;
  readonly reducedEnter: MotionPhase;
  readonly reducedExit: MotionPhase;
}

/** Semantic motion specs for overlay and surface families. */
export const MOTION_SPEC = {
  /** Bottom sheet / drawer panel: translates vertically without fading itself (M3 spec). */
  sheet: {
    enter: { durationMs: MOTION_DURATION_MS.sheetEnter, easing: "emphasizedDecelerate" },
    exit: { durationMs: MOTION_DURATION_MS.sheetExit, easing: "emphasizedAccelerate" },
    reducedEnter: { durationMs: MOTION_DURATION_MS.micro, easing: "standardDecelerate" },
    reducedExit: { durationMs: MOTION_DURATION_MS.exitQuick, easing: "standardAccelerate" },
  },
  /** Bottom sheet scrim: fades independently of sheet translation, never slides. */
  sheetScrim: {
    enter: { durationMs: MOTION_DURATION_MS.dialogEnter, easing: "standardDecelerate" },
    exit: { durationMs: MOTION_DURATION_MS.sheetExit, easing: "standardAccelerate" },
    reducedEnter: { durationMs: MOTION_DURATION_MS.micro, easing: "standardDecelerate" },
    reducedExit: { durationMs: MOTION_DURATION_MS.exitQuick, easing: "standardAccelerate" },
  },
  /** Centered modal dialog panel. */
  dialog: {
    enter: { durationMs: MOTION_DURATION_MS.dialogEnter, easing: "emphasizedDecelerate" },
    exit: { durationMs: MOTION_DURATION_MS.exit, easing: "emphasizedAccelerate" },
    reducedEnter: { durationMs: MOTION_DURATION_MS.micro, easing: "standardDecelerate" },
    reducedExit: { durationMs: MOTION_DURATION_MS.exitQuick, easing: "standardAccelerate" },
  },
  /** Centered modal dialog scrim. */
  dialogScrim: {
    enter: { durationMs: MOTION_DURATION_MS.dialogEnter, easing: "standardDecelerate" },
    exit: { durationMs: MOTION_DURATION_MS.exit, easing: "standardAccelerate" },
    reducedEnter: { durationMs: MOTION_DURATION_MS.micro, easing: "standardDecelerate" },
    reducedExit: { durationMs: MOTION_DURATION_MS.exitQuick, easing: "standardAccelerate" },
  },
  /** Command palette: high-frequency shortcut overlay. */
  palette: {
    enter: { durationMs: MOTION_DURATION_MS.paletteEnter, easing: "emphasizedDecelerate" },
    exit: { durationMs: MOTION_DURATION_MS.exitQuick, easing: "emphasizedAccelerate" },
    reducedEnter: { durationMs: MOTION_DURATION_MS.micro, easing: "standardDecelerate" },
    reducedExit: { durationMs: MOTION_DURATION_MS.exitQuick, easing: "standardAccelerate" },
  },
  /** Menus, select dropdowns, and info popovers. */
  popover: {
    enter: { durationMs: MOTION_DURATION_MS.micro, easing: "standardDecelerate" },
    exit: { durationMs: MOTION_DURATION_MS.exitQuick, easing: "standardAccelerate" },
    reducedEnter: { durationMs: MOTION_DURATION_MS.micro, easing: "standardDecelerate" },
    reducedExit: { durationMs: MOTION_DURATION_MS.exitQuick, easing: "standardAccelerate" },
  },
  /** Transient snackbar / toast notifications. */
  toast: {
    enter: { durationMs: MOTION_DURATION_MS.toastEnter, easing: "standardDecelerate" },
    exit: { durationMs: MOTION_DURATION_MS.exit, easing: "standardAccelerate" },
    reducedEnter: { durationMs: MOTION_DURATION_MS.micro, easing: "standardDecelerate" },
    reducedExit: { durationMs: MOTION_DURATION_MS.exitQuick, easing: "standardAccelerate" },
  },
} as const satisfies Record<string, OverlayMotionSpec>;

/** CSS custom properties matching the web stylesheet (`apps/web/src/styles/index.css`). */
export const MOTION_CSS_VARIABLES: Readonly<Record<`--kb-motion-${string}`, string>> = {
  "--kb-motion-duration-exit-quick": `${MOTION_SPEC.popover.exit.durationMs}ms`,
  "--kb-motion-duration-micro": `${MOTION_SPEC.popover.enter.durationMs}ms`,
  "--kb-motion-duration-palette-enter": `${MOTION_SPEC.palette.enter.durationMs}ms`,
  "--kb-motion-duration-exit": `${MOTION_SPEC.dialog.exit.durationMs}ms`,
  "--kb-motion-duration-indicator": `${MOTION_DURATION_MS.indicator}ms`,
  "--kb-motion-duration-toast-enter": `${MOTION_SPEC.toast.enter.durationMs}ms`,
  "--kb-motion-duration-sheet-exit": `${MOTION_SPEC.sheet.exit.durationMs}ms`,
  "--kb-motion-duration-dialog-enter": `${MOTION_SPEC.dialog.enter.durationMs}ms`,
  "--kb-motion-duration-sheet-enter": `${MOTION_SPEC.sheet.enter.durationMs}ms`,
  "--kb-motion-duration-spinner": `${MOTION_DURATION_MS.spinner}ms`,
  "--kb-motion-ease-standard": MOTION_EASING_CSS.standard,
  "--kb-motion-ease-standard-decelerate": MOTION_EASING_CSS[MOTION_SPEC.popover.enter.easing],
  "--kb-motion-ease-standard-accelerate": MOTION_EASING_CSS[MOTION_SPEC.popover.exit.easing],
  "--kb-motion-ease-emphasized-decelerate": MOTION_EASING_CSS[MOTION_SPEC.palette.enter.easing],
  "--kb-motion-ease-emphasized-accelerate": MOTION_EASING_CSS[MOTION_SPEC.palette.exit.easing],
};
