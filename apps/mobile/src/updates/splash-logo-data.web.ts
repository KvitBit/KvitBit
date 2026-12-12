import type { MarkMaster } from "@kvitbit/brand";

// Web never reloads through expo-updates, so it skips the inlined splash logos.
export const SPLASH_LOGO_DATA_URI: Readonly<Record<MarkMaster, string>> = { light: "", dark: "" };
