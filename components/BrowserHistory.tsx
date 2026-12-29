import { useEffect } from "react";
import { Platform } from "react-native";
import { router, useNavigationContainerRef } from "expo-router";
import { returnTo } from "@/lib/navigation";

/** What the browser's back and forward buttons do. See "Web navigation" in ARCHITECTURE.md. */
export function BrowserHistory() {
  const container = useNavigationContainerRef();

  useEffect(() => {
    if (Platform.OS !== "web") return;

    // Wait for expo-router to initialize (sets `id` in history state),
    // then push a guard entry so browser back can't exit the SPA.
    let cancelled = false;
    const check = () => {
      if (cancelled) return;
      if (window.history.state?.id) {
        window.history.pushState(window.history.state, "", window.location.href);
      } else {
        requestAnimationFrame(check);
      }
    };
    requestAnimationFrame(check);

    // The app has gone back by itself then, and expo-router moves the browser after it.
    const go = window.history.go;
    let ownSteps: ReturnType<typeof setTimeout> | undefined;
    window.history.go = (steps) => {
      clearTimeout(ownSteps);
      // A step that cannot be taken fires no event.
      ownSteps = setTimeout(() => (ownSteps = undefined), 1000);
      go.call(window.history, steps);
    };

    const handler = (e: PopStateEvent) => {
      // No expo-router state → SPA exit guard: re-push to prevent leaving
      if (!e.state?.id) {
        window.history.pushState(window.history.state, "", window.location.href);
        return;
      }

      // Before expo-router restores the state it had at that entry, which may be out of date.
      e.stopImmediatePropagation();

      if (ownSteps) {
        clearTimeout(ownSteps);
        ownSteps = undefined;
        return;
      }

      const target = window.location.pathname + window.location.search;
      const back = returnTo(target, container.getRootState());
      if (back) container.dispatch(back);
      // Not a push, as the browser has already moved to this entry.
      else router.replace(target as any);
    };
    // Capture phase fires before expo-router's bubble-phase listener
    window.addEventListener("popstate", handler, { capture: true });
    return () => {
      cancelled = true;
      clearTimeout(ownSteps);
      window.history.go = go;
      window.removeEventListener("popstate", handler, { capture: true });
    };
  }, [container]);

  return null;
}
