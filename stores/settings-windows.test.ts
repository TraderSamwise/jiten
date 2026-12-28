/**
 * Two windows of one browser, each with its own copy of the settings store. The storage
 * under it, and the event by which one window hears of the other's changes, are jsdom's own.
 */
import path from "path";
import { build } from "esbuild";
import { JSDOM, requestInterceptor } from "jsdom";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { AppSettings } from "./settings";

const ROOT = path.resolve(__dirname, "..");
const ENTRY = `
import { createStore } from "jotai";
import { settingsAtom, themeAtom, dayResetHourAtom, showRomajiAtom } from "@/stores/settings";
const store = createStore();
store.sub(settingsAtom, () => {});
const atoms = { theme: themeAtom, dayResetHour: dayResetHourAtom, showRomaji: showRomajiAtom };
window.settings = {
  get: () => store.get(settingsAtom),
  change: (name, value) => store.set(atoms[name], value),
};`;

interface Page extends Pick<Window, "localStorage" | "dispatchEvent"> {
  settings: {
    get: () => AppSettings;
    change: (name: "theme" | "dayResetHour" | "showRomaji", value: unknown) => void;
  };
  eval: (code: string) => void;
}

const bundled = build({
  stdin: { contents: ENTRY, loader: "ts", resolveDir: ROOT },
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  tsconfig: path.join(ROOT, "tsconfig.json"),
  // The store needs no more of the reader than its defaults.
  alias: {
    "@tradersamwise/jiten-reader-react-native": path.join(
      ROOT,
      "packages/japanese-reader/src/furigana-types.ts",
    ),
  },
  define: { "process.env.NODE_ENV": '"production"' },
}).then((result) => result.outputFiles[0].text);

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

let dom: JSDOM;
let a: Page;
let b: Page;

beforeEach(async () => {
  dom = new JSDOM(`<iframe src="https://jiten.test/b"></iframe>`, {
    url: "https://jiten.test/a",
    runScripts: "dangerously",
    resources: {
      interceptors: [
        requestInterceptor(
          async () => new Response("<html></html>", { headers: { "Content-Type": "text/html" } }),
        ),
      ],
    },
  });
  await new Promise((resolve) => dom.window.addEventListener("load", resolve));
  a = dom.window as unknown as Page;
  b = dom.window.frames[0] as unknown as Page;
  const script = await bundled;
  for (const page of [a, b]) page.eval(script);
  await settle();
});
afterEach(() => dom.window.close());

const stored = () => JSON.parse(dom.window.localStorage.getItem("settings") ?? "{}");

it("shows a change in the other window", async () => {
  a.settings.change("theme", "dark");
  await settle();
  expect(b.settings.get().theme).toBe("dark");
});

it("keeps what the other window changed", async () => {
  a.settings.change("theme", "dark");
  a.settings.change("dayResetHour", 5);
  await settle();
  b.settings.change("showRomaji", true);
  await settle();
  const changed = { theme: "dark", dayResetHour: 5, showRomaji: true };
  expect(stored()).toMatchObject(changed);
  expect(a.settings.get()).toMatchObject(changed);
  expect(b.settings.get()).toMatchObject(changed);
});

it("fills in what an older version of the app in the other window does not save", async () => {
  // As an older version of the app would, in a window that was not reloaded.
  a.localStorage.setItem("settings", JSON.stringify({ theme: "dark" }));
  await settle();
  expect(b.settings.get()).toMatchObject({ theme: "dark", dayResetHour: 3 });
});

it("reads the settings again when the page comes back with the back button", async () => {
  // No window is told of its own writes, just as a page that was away is not told of any.
  b.localStorage.setItem("settings", JSON.stringify({ theme: "dark" }));
  await settle();
  expect(b.settings.get().theme).toBe("system");
  const event = Object.assign(new dom.window.Event("pageshow"), { persisted: true });
  b.dispatchEvent(event);
  await settle();
  expect(b.settings.get().theme).toBe("dark");
});
