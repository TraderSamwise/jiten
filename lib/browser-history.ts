import type { NavigationState, PartialState } from "@react-navigation/native";

/** What a step of the browser's back and forward buttons does in the app. */
export interface Answers {
  state: () => NavigationState;
  /** Goes back to a page that is still in `stack`, below so many others. */
  pop: (stack: string, above: number) => void;
  push: (address: string) => void;
  replace: (address: string) => void;
}

let answers: Answers | undefined;
let hasGuard = false;

/** From when the pages are there. See "Web navigation" in ARCHITECTURE.md. */
export function answerBrowser(given: Answers): () => void {
  answers = given;
  let cancelled = false;
  // expo-router sets the `id`. The copy of the first entry is what the browser's back button
  // comes to before it leaves the app.
  const addGuard = () => {
    if (cancelled || hasGuard) return;
    if (!window.history.state?.id) return void requestAnimationFrame(addGuard);
    hasGuard = true;
    window.history.pushState(window.history.state, "", window.location.href);
  };
  requestAnimationFrame(addGuard);
  return () => {
    cancelled = true;
    if (answers === given) answers = undefined;
  };
}

// As this module loads, because browsers call the listeners of `window` in the order they were
// added: Chrome ignores `capture` there. expo-router adds its own in an effect.
if (typeof document !== "undefined") listenToBrowser();

function listenToBrowser() {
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
  /** During the event that tells expo-router that the browser is where it should go. */
  let isArrived = false;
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

  window.addEventListener("popstate", (e) => {
    if (isArrived) return;
    // A link within the page, whose entry expo-router has not made.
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
    if (isOwn || !answers) return;

    const target = window.location.pathname + window.location.search;
    const open = pagesAbove(target, answers.state());
    if (open?.above === 0) {
      // A switch between tabs can leave two entries of one page next to each other. One step
      // goes on past the second, but not onto the guard. Where that is, is not known among
      // the entries from before a reload.
      if (e.state.load === load && Math.abs(steps) === 1 && to > 1) browser.go(steps);
      return;
    }
    answering = setTimeout(isAnswer, 1000);
    if (open?.above && steps < 0) answers.pop(open.stack, open.above);
    else if (open && steps > 0) answers.push(target);
    else answers.replace(target);
  });
}

/** The address of a page in the stack of `tab`, such as "/lists". */
function pageAddress(route: { name: string; params?: object }, tab: string): string {
  const params: Record<string, unknown> = { ...route.params };
  const path = route.name.replace(/\[(\w+)\]/g, (_, key) => {
    const value = params[key];
    delete params[key];
    return encodeURIComponent(String(value ?? ""));
  });
  const query = Object.entries(params)
    .filter(([key, value]) => value != null && !["screen", "initial", "params"].includes(key))
    .map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`)
    .join("&");
  return `${path === "index" ? tab : `${tab}/${path}`}${query && `?${query}`}`;
}

/** Whether they lead to the same page: expo-router does not encode all the addresses it gives. */
function isSameAddress(a: string, b: string): boolean {
  const spelled = (address: string) => {
    const [, path, query] = /^([^?]*)\??(.*)$/.exec(address)!;
    const params = [...new URLSearchParams(query)].map((param) => param.join("=")).sort();
    return [safeDecodeURIComponent(path), ...params].join("\n");
  };
  return spelled(a) === spelled(b);
}

function safeDecodeURIComponent(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * Looks for the page of `address` in the stack of the open tab, from the top: how many pages are
 * above it, if it is there. Above the tabs, as in the sign-in, it looks in the stack around them.
 * Undefined for an address that is elsewhere.
 */
function pagesAbove(address: string, root: NavigationState) {
  type State = NavigationState | PartialState<NavigationState>;
  let around: State = root;
  let tabs: State | undefined = root;
  while (tabs && tabs.type !== "tab") {
    around = tabs;
    tabs = tabs.routes[tabs.index ?? 0].state;
  }
  const tab = tabs?.routes[tabs.index ?? 0];
  // The settings are a tab of one page.
  if (tab && !tab.state && isSameAddress(address, `/${tab.name}`)) return { stack: "", above: 0 };
  const stack = tab ? tab.state : around;
  if (!stack || stack.stale !== false) return undefined;
  const { index, key, routeNames, routes } = stack as NavigationState;
  const name = address.split(/[/?]/)[1];
  if (tab ? name !== tab.name : !routeNames.includes(name)) return undefined;
  const pages = routes.slice(0, index + 1).reverse();
  const above = pages.findIndex((page) =>
    isSameAddress(pageAddress(page, tab ? `/${tab.name}` : ""), address),
  );
  return { stack: key, above: above === -1 ? undefined : above };
}
