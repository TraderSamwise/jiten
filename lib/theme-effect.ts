import { useEffect } from "react";
import { useAtomValue } from "jotai";
import { applyTheme } from "@/lib/apply-theme";
import { themeAtom } from "@/stores/settings";

export function useThemeEffect() {
  const theme = useAtomValue(themeAtom);
  useEffect(() => applyTheme(theme), [theme]);
}
