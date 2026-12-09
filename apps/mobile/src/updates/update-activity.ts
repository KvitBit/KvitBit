export type UpdateActivity =
  | { readonly kind: "idle" | "working" | "permission" | "error" }
  | { readonly kind: "downloading"; readonly fraction: number };

export const clampProgressPercent = (fraction: number): number =>
  Number.isFinite(fraction) ? Math.round(Math.min(1, Math.max(0, fraction)) * 100) : 0;
