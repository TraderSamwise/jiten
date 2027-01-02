/**
 * The web build's routes in a jsdom window of their own: the real expo-router, tab and stack
 * layouts and back buttons, over pages that only say where they are and count taps, so that
 * one that was mounted anew shows.
 */
import path from "path";
import { Script } from "vm";
import { build, type Plugin } from "esbuild";
import { JSDOM, VirtualConsole } from "jsdom";
import type { Flag } from "@/lib/flags";
import appConfig from "@/app.config";

const ROOT = path.resolve(__dirname, "..");

const SHARED = ["word/[id]", "kanji/[literal]", "counter/[counterId]", "primitive/[id]"];
const PAGES = [
  ...["dictionary", "lists", "learn", "reader"].flatMap((tab) =>
    ["index", ...SHARED].map((page) => `${tab}/${page}`),
  ),
  "lists/[id]",
  "lists/study",
  "lists/context-game",
  "learn/study",
  "dictionary/name/[id]",
  "reader/name/[id]",
  "reader/[bookId]",
  "reader/browse",
  "reader/browse-syosetu",
  "reader/novel-syosetu",
  "settings",
];

const ENTRY = `
import React, { useEffect, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { getActionFromState } from "@react-navigation/native";
import { store } from "expo-router/build/global-state/router-store";
import { ExpoRoot } from "expo-router/build/ExpoRoot";
import { Stack, usePathname } from "expo-router";
import { useSearchStore } from "@/stores/search";
import { useSearchInAddress } from "@/hooks/useSearchInAddress";
import { useTextParams } from "@/hooks/useTextParams";
import { useSafeGoBack, useTabRouter } from "@/lib/navigation";
import { BrowserHistory } from "@/components/BrowserHistory";
import { LeaveAuthScreen } from "@/components/LeaveAuthScreen";
import { isDatabaseElsewhere, subscribeToHandOver } from "@/db/web-lock";
import { useAuth } from "@/lib/auth";
import * as Start from "@/app/index";
import * as SignUp from "@/app/sign-up";
import * as Tabs from "@/app/(tabs)/_layout";
import * as Dictionary from "@/app/(tabs)/dictionary/_layout";
import * as Lists from "@/app/(tabs)/lists/_layout";
import * as Learn from "@/app/(tabs)/learn/_layout";
import * as Reader from "@/app/(tabs)/reader/_layout";
import { useFlagsStore } from "@/stores/flags";

useFlagsStore.setState({ account: window.flags });
window.setFlags = (account) => useFlagsStore.setState({ account });

/** Keeps what is searched for in the address, as the dictionary's start page does. */
function Search() {
  const { q = "" } = useTextParams();
  const { query, searchMode, searchForWords } = useSearchStore();
  useSearchInAddress(searchMode === "normal" ? query : q, searchForWords);
  return <Page />;
}
window.search = useSearchStore;
// What a phone does with a link while the app is open.
window.openLink = (link) => {
  const { linking, navigationRef } = store;
  const state = linking.getStateFromPath(link, linking.config);
  navigationRef.current.dispatch(getActionFromState(state, linking.config));
};
function Page() {
  // As it was at first: a page below the one on the screen would otherwise show that one's.
  const [path] = useState(usePathname());
  const [taps, setTaps] = useState(0);
  window.router = useTabRouter();
  const goBack = useSafeGoBack("/lists");
  return (
    <main>
      {path + " "}
      <button onClick={() => setTaps(taps + 1)}>Tap</button>
      <span>{taps}</span>
      <button onClick={goBack}>Leave</button>
    </main>
  );
}
/** Shows nothing until the fonts are there, as the app's does. */
function Root() {
  const [hasFonts, setHasFonts] = useState(false);
  useEffect(() => setHasFonts(true), []);
  const [mount, setMount] = useState(0);
  window.mountHistoryAgain = () => setMount(mount + 1);
  // As the app does, which builds its pages anew for another account.
  const { userId } = useAuth();
  // Nor has it any while another window has the databases.
  const isElsewhere = useSyncExternalStore(subscribeToHandOver, isDatabaseElsewhere);
  return hasFonts && (
    <>
      <BrowserHistory key={mount} />
      {!isElsewhere && (
        <React.Fragment key={userId}>
          {/* In the order of the app, whose first is where the pages begin again. */}
          <Stack>
            {["index", "(tabs)", "sign-in", "sign-up"].map((name) => (
              <Stack.Screen key={name} name={name} />
            ))}
          </Stack>
          <LeaveAuthScreen />
        </React.Fragment>
      )}
    </>
  );
}
const modules = {
  "./_layout.tsx": { default: Root, unstable_settings: { initialRouteName: "(tabs)" } },
  "./index.tsx": Start,
  "./sign-in.tsx": { default: () => <><h1>The sign-in</h1><Page /></> },
  "./sign-up.tsx": SignUp,
  "./(tabs)/_layout.tsx": Tabs,
  "./(tabs)/dictionary/_layout.tsx": Dictionary,
  "./(tabs)/lists/_layout.tsx": Lists,
  "./(tabs)/learn/_layout.tsx": Learn,
  "./(tabs)/reader/_layout.tsx": Reader,
};
for (const name of ${JSON.stringify(PAGES)}) modules["./(tabs)/" + name + ".tsx"] = { default: Page };
modules["./(tabs)/dictionary/index.tsx"] = { default: Search };
const context = Object.assign((id) => modules[id], {
  keys: () => Object.keys(modules),
  resolve: (id) => id,
  id: "0",
});
createRoot(document.getElementById("root")).render(<ExpoRoot context={context} />);
`;

/** What surrounds the pages in the app. */
export const STUBS: Record<string, string> = {
  "@/db/user-provider": `const db = {}; export const useUserDb = () => db;`,
  "@/db/provider": `export const useDatabase = () => ({ extendedDb: null, backgroundStatus: [] });`,
  /** Nobody is signed in until `signIn()`. */
  "@/lib/auth": `
    import { useSyncExternalStore } from "react";
    const listeners = new Set();
    window.signIn = (user) => { window.user = user; listeners.forEach((tell) => tell()); };
    const subscribe = (tell) => { listeners.add(tell); return () => listeners.delete(tell); };
    export const useAuth = () => {
      const userId = useSyncExternalStore(subscribe, () => window.user ?? null);
      return { isLoaded: true, isSignedIn: !!userId, userId };
    };
    export const useIsSignedOut = () => !useAuth().isSignedIn;
    export const withClerk = (Page) => Page;`,
  "@/db/data-owner": `export const hasHadOwner = async () => !!window.hadOwner;`,
  "@/lib/hydrate-user-stores": `export const hydrateUserStores = async () => {};`,
  "@/lib/sentry": `export const captureException = () => {};`,
  "@/components/LateLibraryNotice": `export const LateLibraryNotice = () => null;`,
  "@/components/LostLibraryNotice": `export const LostLibraryNotice = () => null;`,
  "@/components/FirstSyncNotice": `export const FirstSyncNotice = () => null;`,
  "@/components/BackgroundDownloadBanner": `export const BackgroundDownloadBanner = () => null;`,
  "@/components/SyncButton": `export const SyncButton = () => null;`,
  "@/components/ErrorBoundary": `export const ErrorBoundary = ({ error }) => String(error);`,
  "expo-constants": `
    export default { expoConfig: { extra: ${JSON.stringify(appConfig.expo.extra)} } };`,
  "@clerk/clerk-expo": `export const useSignUp = () => ({ isLoaded: true });`,
  "@/components/auth/ProviderButtons": `export const ProviderButtons = () => null;`,
  "@/components/ui/button": `
    export const Button = ({ label, onPress }) => <button onClick={onPress}>{label}</button>;`,
  "@/components/ui/input": `
    import React from "react";
    export const Input = React.forwardRef(({ onSubmitEditing, onChangeText }, ref) => (
      <input ref={ref} onChange={(e) => onChangeText(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && onSubmitEditing()} />
    ));`,
  "@/components/ui/text": `export const Text = ({ children }) => <span>{children}</span>;`,
  "@/lib/icons": `
    const none = () => null;
    export const ChevronLeft = () => <span>back</span>;
    export { none as Search, none as BookOpen, none as BookText, none as GraduationCap, none as Settings, none as X };`,
  nativewind: `export const useColorScheme = () => ({ colorScheme: "light" });`,
};

const stub = (modules: Record<string, string>): Plugin => ({
  name: "stubs",
  setup(builder) {
    const names = Object.keys(modules).map((name) => name.replace(/[/@-]/g, "\\$&"));
    builder.onResolve({ filter: new RegExp(`^(${names.join("|")})$`) }, (args) => ({
      path: args.path,
      namespace: "stub",
    }));
    builder.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
      contents: modules[args.path],
      loader: "tsx",
      resolveDir: ROOT,
    }));
  },
});

/** What the modules expect of a browser or of the bundler, and jsdom lacks. */
const BROWSER_ONLY = `
  var process = { env: {} };
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });`;

/** The web build of `entry`, with some of its modules replaced. */
export const bundleWeb = (entry: string, stubs: Record<string, string>): Promise<Script> =>
  build({
    stdin: { contents: entry, loader: "tsx", resolveDir: ROOT },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    jsx: "automatic",
    tsconfig: path.join(ROOT, "tsconfig.json"),
    logLevel: "error",
    banner: { js: BROWSER_ONLY },
    plugins: [stub(stubs)],
    alias: { "react-native": "react-native-web" },
    loader: { ".js": "jsx", ".png": "dataurl", ".ttf": "empty" },
    resolveExtensions: [".web.tsx", ".web.ts", ".web.js", ".tsx", ".ts", ".mjs", ".js", ".json"],
    mainFields: ["browser", "module", "main"],
    define: {
      __DEV__: "false",
      "process.env.NODE_ENV": '"production"',
      "process.env.EXPO_OS": '"web"',
      "process.env.EXPO_ROUTER_IMPORT_MODE": '"sync"',
      global: "window",
    },
  }).then((result) => new Script(result.outputFiles[0].text));

let bundled: Promise<Script> | null = null;
/** The databases are here until `setElsewhere()`. */
const OTHER_WINDOW = {
  "@/db/web-lock": `
    const listeners = new Set();
    let elsewhere = false;
    window.setElsewhere = (is) => { elsewhere = is; listeners.forEach((tell) => tell()); };
    export const isDatabaseElsewhere = () => elsewhere;
    export const subscribeToHandOver = (tell) => {
      listeners.add(tell);
      return () => listeners.delete(tell);
    };
    // A tab that is opened behind another window hands them over before it has pages.
    if (window.isBehind) queueMicrotask(() => window.setElsewhere(true));`,
};
const bundle = () => (bundled ??= bundleWeb(ENTRY, { ...STUBS, ...OTHER_WINDOW }));

/**
 * Chrome calls the `popstate` listeners of `window` in the order they were added, whatever
 * `capture` says. jsdom would call those with `capture` first.
 */
function callInChromesOrder(window: Window) {
  for (const name of ["addEventListener", "removeEventListener"] as const) {
    const change = window[name].bind(window) as (...args: unknown[]) => void;
    window[name] = (type: string, listener: unknown, options?: boolean | object) =>
      change(type, listener, type === "popstate" ? false : options);
  }
}

/** A browser tab, opened by a link. */
export class WebApp {
  protected constructor(protected readonly dom: JSDOM) {}

  /**
   * After `before`, another page that was open in the same browser tab. With `reloaded`, the
   * app's entries up to `address` when it was reloaded there. With `flags`, those of the account:
   * by default every tab is there. With `isBehind`, another window has the databases.
   */
  static async open(
    address: string,
    before?: string,
    reloaded?: string[],
    flags: Flag[] = ["rtk"],
    hadOwner = false,
    isBehind = false,
  ): Promise<WebApp> {
    const script = await bundle();
    const virtualConsole = new VirtualConsole();
    virtualConsole.on("jsdomError", (err) => console.error(err));
    virtualConsole.on("error", (...what) => console.error(...what));
    const dom = new JSDOM(`<div id="root"></div>`, {
      url: `https://jiten.test${address}`,
      runScripts: "outside-only",
      pretendToBeVisual: true,
      virtualConsole,
    });
    if (before) {
      const { history } = dom.window;
      history.replaceState(null, "", before);
      if (!reloaded) history.pushState(null, "", address);
      reloaded?.forEach((each, at) => history.pushState({ id: `${at}`, load: 0, at }, "", each));
    }
    callInChromesOrder(dom.window as unknown as Window);
    Object.assign(dom.window, { flags, hadOwner, isBehind });
    script.runInContext(dom.getInternalVMContext());
    const app = new WebApp(dom);
    for (let i = 0; i < 8 && app.visible("main").length === 0; i++) await app.settle();
    return app;
  }

  close() {
    this.dom.window.close();
  }

  /** Until nothing has changed for longer than expo-router waits for the browser to go back. */
  protected async settle() {
    const { document, location, history } = this.dom.window;
    let before = "";
    for (let quiet = 0; quiet < 12; quiet++) {
      const now = location.href + history.length + document.body.innerHTML;
      if (now !== before) quiet = 0;
      before = now;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  /** How long the browser's history is. */
  get entries(): number {
    return this.dom.window.history.length;
  }

  get address(): string {
    const { pathname, search } = this.dom.window.location;
    return decodeURI(pathname) + search;
  }

  protected visible<T extends HTMLElement>(selector: string): T[] {
    const isVisible = (element: HTMLElement | null): boolean =>
      !element ||
      (element.style.display !== "none" &&
        element.getAttribute("aria-hidden") !== "true" &&
        isVisible(element.parentElement));
    return [...this.dom.window.document.querySelectorAll<T>(selector)].filter(isVisible);
  }

  /** By their text or, for the back arrow of a stack, the name that a screen reader says. */
  protected named(name: string): HTMLElement[] {
    const isNamed = (each: HTMLElement) =>
      each.textContent === name || !!each.getAttribute("aria-label")?.endsWith(name);
    return this.visible("*").filter(isNamed);
  }

  /** The address that the page on the screen was opened with, and how often it was tapped. */
  get page(): string {
    const [path, taps] = ["", "span"].map((part) => {
      const page = this.visible("main").at(-1)!;
      return part ? page.querySelector(part)!.textContent : page.firstChild!.textContent!.trim();
    });
    return `${path} ${taps}`;
  }

  shows(name: string): boolean {
    return this.named(name).length > 0;
  }

  /** Everywhere in the page, also where it cannot be seen. */
  count(button: string): number {
    const buttons = [...this.dom.window.document.querySelectorAll("button")];
    return buttons.filter((each) => each.textContent === button).length;
  }

  /** What the bar says of the page that is on the screen, whatever its address. */
  get openTab(): string | null | undefined {
    return this.visible("[aria-selected=true]").at(-1)?.textContent;
  }

  async press(name: string) {
    const button = this.named(name).at(-1);
    if (!button) throw new Error(`No "${name}" on ${this.address}`);
    button.click();
    await this.settle();
  }

  /** Into the search field. */
  async type(text: string) {
    const { HTMLInputElement, Event } = this.dom.window;
    const field = this.visible<HTMLInputElement>("input").at(-1)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await this.settle();
  }

  async search(text: string) {
    await this.type(text);
    const { KeyboardEvent } = this.dom.window;
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true });
    this.visible("input").at(-1)!.dispatchEvent(enter);
    await this.settle();
  }

  /** What is searched for, and as what. */
  get searched(): string {
    const { searchMode, query } = (this.dom.window as any).search.getState();
    return `${searchMode}: ${query}`;
  }

  async setSearchMode(mode: string) {
    (this.dom.window as any).search.getState().setSearchMode(mode);
    await this.settle();
  }

  /** From outside, with the app open. */
  async openLink(link: string) {
    (this.dom.window as any).openLink(link);
    await this.settle();
  }

  /** As a page does that links to another. */
  async follow(link: (router: any) => void) {
    link((this.dom.window as any).router);
    await this.settle();
  }

  async setFlags(flags: Flag[]) {
    (this.dom.window as any).setFlags(flags);
    await this.settle();
  }

  /** Until now the sign-in of this device had expired, if `hadOwner` is given to `open()`. */
  async signIn() {
    (this.dom.window as any).signIn("ann");
    await this.settle();
  }

  async setElsewhere(isElsewhere: boolean) {
    (this.dom.window as any).setElsewhere(isElsewhere);
    await this.settle();
  }

  /** Another window takes the databases, and then this one takes them back. */
  async leaveToAnotherWindow() {
    await this.setElsewhere(true);
    await this.setElsewhere(false);
  }

  async mountHistoryAgain() {
    (this.dom.window as any).mountHistoryAgain();
    await this.settle();
  }

  /** The browser's own buttons, which do not go through the `go` that the page can see. */
  async browserGoes(steps: number) {
    const { History, history } = this.dom.window;
    History.prototype.go.call(history, steps);
    await this.settle();
  }
}
