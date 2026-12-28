import { Appearance } from "react-native";
import { colorScheme } from "nativewind";
import type { ThemePreference } from "@/stores/settings";

export function applyTheme(theme: ThemePreference): (() => void) | undefined {
  if (theme !== "system") {
    colorScheme.set(theme);
    return;
  }
  // Setting "system" would show light on a dark system: it takes away the class for dark.
  colorScheme.set(Appearance.getColorScheme() ?? "light");
  const listener = Appearance.addChangeListener(({ colorScheme: scheme }) => {
    colorScheme.set(scheme ?? "light");
  });
  return () => listener.remove();
}
