import { useEffect } from "react";
import { Platform } from "react-native";
import { router, useNavigationContainerRef } from "expo-router";
import { StackActions } from "@react-navigation/native";
import { pagesAbove } from "@/lib/navigation";

/** What the browser's back and forward buttons do. See "Web navigation" in ARCHITECTURE.md. */
export function BrowserHistory() {
  const container = useNavigationContainerRef();

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const { history } = window;
    const browser = {
      go: history.go.bind(history),
      pushState: history.pushState.bind(history),
      replaceState: history.replaceState.bind(history),
    };
    /** Entries from before a reload are not counted. */
    const load = Math.random();
    /** The entry that the browser is on, counted from the first of this load. */
    let at = 0;
    /** Where a step of the app's own is taking it. */
    let goingTo: number | undefined;
    /** Set until expo-router has answered a step of the user's, after which the browser stays. */
    let answering: ReturnType<typeof setTimeout> | undefined;
    const isAnswer = () => {
      const is = answering !== undefined;
      clearTimeout(answering);
      answering = undefined;
      return is;
    };

    const replaceState: History["replaceState"] = (state, title, url) =>
      browser.replaceState({ ...state, load, at }, title, url);
    history.replaceState = (state, title, url) => {
      isAnswer();
      replaceState(state, title, url);
    };
    history.pushState = (state, title, url) => {
      if (isAnswer()) return replaceState(state, title, url);
      at++;
      browser.pushState({ ...state, load, at }, title, url);
    };
    history.go = (steps = 0) => {
      // Never onto the guard, let alone out of the app.
      const possible = isAnswer() ? 0 : Math.max(steps, Math.min(1 - at, 0));
      if (possible !== 0) {
        goingTo = at + possible;
        return browser.go(possible);
      }
      // expo-router waits for this before it goes on.
      isArrived = true;
      window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
      isArrived = false;
    };
    let isArrived = false;

    // Wait for expo-router to initialize (sets `id` in history state),
    // then push a guard entry so browser back can't exit the SPA.
    let cancelled = false;
    const check = () => {
      if (cancelled) return;
      if (history.state?.id) {
        history.replaceState(history.state, "", window.location.href);
        history.pushState(history.state, "", window.location.href);
      } else {
        requestAnimationFrame(check);
      }
    };
    requestAnimationFrame(check);

    const handler = (e: PopStateEvent) => {
      if (isArrived) return;
      // No expo-router state → SPA exit guard: re-push to prevent leaving
      if (!e.state?.id) {
        history.pushState(history.state, "", window.location.href);
        return;
      }

      // Before expo-router restores the state it had at that entry, which may be out of date.
      e.stopImmediatePropagation();

      // What is ahead is dropped on a reload, so an entry from before it is behind.
      const to: number = e.state.load === load ? e.state.at : at - 1;
      const steps = to - at;
      at = to;
      const isOwn = goingTo === to;
      goingTo = undefined;
      if (isOwn) return;

      const target = window.location.pathname + window.location.search;
      const open = pagesAbove(target, container.getRootState());
      if (open?.above === 0) return;
      answering = setTimeout(isAnswer, 1000);
      if (open?.above && steps < 0)
        container.dispatch({ ...StackActions.pop(open.above), target: open.stack });
      else if (open && steps > 0) router.push(target as any);
      else router.replace(target as any);
    };
    // Capture phase fires before expo-router's bubble-phase listener
    window.addEventListener("popstate", handler, { capture: true });
    return () => {
      cancelled = true;
      clearTimeout(answering);
      Object.assign(history, browser);
      window.removeEventListener("popstate", handler, { capture: true });
    };
  }, [container]);

  return null;
}
