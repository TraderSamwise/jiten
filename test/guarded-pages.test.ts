/** The pages of a part of the app that is off, by a link, by the browser's own buttons and once it is turned on. */
import { afterEach, expect, it } from "vitest";
import { WebApp } from "./web-app";

let app: WebApp;
afterEach(() => app.close());

const PAGES = ["/reader/browse-syosetu?q=a", "/reader/novel-syosetu?ncode=n1&title=t&writer=w"];

it.each(PAGES)("opens the library in the place of %s", async (address) => {
  app = await WebApp.open(address);
  expect([app.address, app.page]).toEqual(["/reader", "/reader 0"]);
  await app.follow((router) => router.pushWord(1));
  expect([app.address, app.page]).toEqual(["/reader/word/1", "/reader/word/1 0"]);
  await app.browserGoes(-1);
  expect(app.page).toBe("/reader 0");
  await app.follow((router) => router.push(address));
  expect(app.page).toBe("/reader 0");
});

it.each(PAGES)("opens %s with the flag", async (address) => {
  app = await WebApp.open(address, undefined, undefined, ["syosetu"]);
  expect([app.address, app.page]).toEqual([address, `${address.split("?")[0]} 0`]);
});

it("leaves the page when the flag goes, and opens it once it is back", async () => {
  app = await WebApp.open("/reader", undefined, undefined, ["syosetu"]);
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
  app = await WebApp.open("/_sitemap");
  expect(app.shows("(tabs)/_layout.tsx")).toBe(false);
});
