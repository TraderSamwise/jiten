/** The pages of a part of the app that is off, by a link, by the browser's own buttons and once it is turned on. */
import { afterEach, expect, it } from "vitest";
import type { Flag } from "@/lib/flags";
import { WebApp } from "./web-app";

let app: WebApp;
afterEach(() => app.close());
const open = async (address: string, flags: Flag[] = []) =>
  (app = await WebApp.open(address, undefined, undefined, flags));

const PAGES = ["/reader/browse-syosetu?q=a", "/reader/novel-syosetu?ncode=n1&title=t&writer=w"];

it.each(PAGES)("opens the library in the place of %s", async (address) => {
  await open(address);
  expect([app.address, app.page]).toEqual(["/reader", "/reader 0"]);
  await app.follow((router) => router.pushWord(1));
  expect([app.address, app.page]).toEqual(["/reader/word/1", "/reader/word/1 0"]);
  await app.browserGoes(-1);
  expect(app.page).toBe("/reader 0");
  await app.follow((router) => router.push(address));
  expect(app.page).toBe("/reader 0");
});

it.each(PAGES)("opens %s with the flag", async (address) => {
  await open(address, ["syosetu"]);
  expect([app.address, app.page]).toEqual([address, `${address.split("?")[0]} 0`]);
});

it("leaves the page when the flag goes, and opens it once it is back", async () => {
  await open("/reader", ["syosetu"]);
  await app.follow((router) => router.push(PAGES[0]));
  expect(app.page).toBe("/reader/browse-syosetu 0");
  await app.setFlags([]);
  expect([app.address, app.page]).toEqual(["/reader", "/reader 0"]);
  await app.browserGoes(-1);
  expect(app.page).toBe("/reader 0");
  await app.setFlags(["syosetu"]);
  await app.follow((router) => router.push(PAGES[0]));
  expect(app.page).toBe("/reader/browse-syosetu 0");
});

it("has no page that lists every page", async () => {
  await open("/_sitemap");
  expect(app.shows("(tabs)/_layout.tsx")).toBe(false);
});

it.each([
  ["/learn", "/dictionary"],
  ["/learn/study?listId=default-rtk-review", "/dictionary"],
  ["/learn/kanji/水", "/dictionary"],
  ["/dictionary/primitive/7", "/dictionary"],
  ["/lists/primitive/7", "/lists"],
  ["/reader/primitive/7", "/reader"],
])("has no course without its flag: %s opens %s", async (address, home) => {
  await open(address);
  expect([app.address, app.page]).toEqual([home, `${home} 0`]);
  expect(app.shows("Learn")).toBe(false);
  await app.follow((router) => router.pushWord(1));
  await app.browserGoes(-1);
  expect([app.address, app.page]).toEqual([home, `${home} 0`]);
});

it("brings the tab with the flag, and leaves it when the flag goes", async () => {
  await open("/lists");
  await app.setFlags(["rtk"]);
  await app.press("Learn");
  expect([app.address, app.page]).toEqual(["/learn", "/learn 0"]);
  await app.setFlags([]);
  expect(app.shows("Learn")).toBe(false);
  expect([app.address, app.page]).toEqual(["/dictionary", "/dictionary 0"]);
  await app.press("Lists");
  expect(app.page).toBe("/lists 0");
});
