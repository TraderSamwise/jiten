import { colorScheme } from "nativewind";
import type { ThemePreference } from "@/stores/settings";

/**
 * Light or dark is forced on the whole app, and React Native then says that the phone has it.
 * So for the phone's own, never set what it has now: a later change would not be heard of.
 */
export function applyTheme(theme: ThemePreference): undefined {
  colorScheme.set(theme);
}
