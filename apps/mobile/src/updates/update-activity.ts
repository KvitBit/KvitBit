export type UpdateActivity =
  | { readonly kind: "idle" | "working" | "permission" | "error" }
  | { readonly kind: "downloading"; readonly fraction: number };
