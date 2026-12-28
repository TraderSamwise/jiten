import type { ThemePreference } from "@/stores/settings";

/** Show the app in this theme. Call what it returns before the next one. */
export function applyTheme(theme: ThemePreference): (() => void) | undefined;
