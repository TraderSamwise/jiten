import { afterEach, describe, expect, it } from "vitest";
import { WebApp } from "./web-app";

let app: WebApp;
afterEach(() => app.close());
const STUDY = "/lists/study?listId=L1";

describe("the web app's own back button", () => {
  it.each([
    ["back", STUDY],
    ["Leave", STUDY],
    ["back", "/lists/context-game?listId=L1"],
  ])("goes back to the page as it was left (%s, %s)", async (button, address) => {
    app = await WebApp.open("/lists");
    await app.follow((router) => router.push(address));
    await app.press("Tap");
    await app.follow((router) => router.pushWord(1));
    expect(app.page).toBe("/lists/word/1 0");
    await app.press(button);
    expect([app.address, app.page]).toEqual([address, `${address.split("?")[0]} 1`]);
    await app.press("Leave");
    expect([app.address, app.page]).toEqual(["/lists", "/lists 0"]);
  });

  it.each(["水", "%", "a b", "a/b"])("does so on the page of %s", async (literal) => {
    app = await WebApp.open("/lists");
    await app.follow((router) => router.pushKanji(literal));
    await app.press("Tap");
    await app.follow((router) => router.pushWord(1));
    await app.press("back");
    expect(app.page).toMatch(/^\/lists\/kanji\/.* 1$/);
  });

  it("stays in its tab", async () => {
    app = await WebApp.open("/lists");
    await app.follow((router) => router.push("/lists/L1"));
    await app.press("Dictionary");
    await app.press("Lists");
    expect(app.page).toBe("/lists/L1 0");
    await app.press("back");
    expect([app.address, app.page]).toEqual(["/lists", "/lists 0"]);
  });

  it.each([
    ["one step", 1],
    ["two steps", 2],
  ])("is there after the browser's own went %s, and leads up", async (_, steps) => {
    app = await WebApp.open("/lists");
    await app.follow((router) => router.push("/lists/L1"));
    await app.press("Tap");
    await app.follow((router) => router.pushWord(1));
    if (steps === 2) await app.follow((router) => router.pushKanji("水"));
    await app.browserGoes(-steps);
    expect([app.address, app.page]).toEqual(["/lists/L1", "/lists/L1 1"]);
    await app.press("back");
    expect([app.address, app.page]).toEqual(["/lists", "/lists 0"]);
  });
});

it("leads from the search by component back to the kanji", async () => {
  app = await WebApp.open("/dictionary");
  await app.follow((router) => router.pushKanji("水"));
  await app.press("Tap");
  // As a component on the page does.
  await app.follow((router) => router.push("/dictionary"));
  expect(app.page).toBe("/dictionary 0");
  await app.press("back");
  expect(app.page).toBe("/dictionary/kanji/水 1");
  await app.press("back");
  expect(app.page).toBe("/dictionary 0");
  expect(app.shows("back")).toBe(false);
});

it.each(["/lists", "/sign-in"])("leads from sign-up, opened on %s, to sign-in", async (from) => {
  app = await WebApp.open("/lists");
  if (from !== "/lists") await app.follow((router) => router.push(from));
  await app.follow((router) => router.push("/sign-up"));
  await app.press("Already have an account? Sign In");
  expect([app.address, app.page]).toEqual(["/sign-in", "/sign-in 0"]);
});

describe("the browser's back and forward buttons", () => {
  it("go through the pages, across tabs", async () => {
    app = await WebApp.open("/lists");
    await app.follow((router) => router.push("/lists/L1"));
    await app.press("Dictionary");
    await app.follow((router) => router.pushWord(1));
    for (const [steps, page] of [
      [-1, "/dictionary"],
      [-1, "/lists/L1"],
      [-1, "/lists"],
      [1, "/lists/L1"],
      [1, "/dictionary"],
    ] as const) {
      await app.browserGoes(steps);
      expect([app.address, app.page.split(" ")[0]]).toEqual([page, page]);
    }
  });

  it("do not leave the app", async () => {
    app = await WebApp.open("/lists/L1");
    for (let i = 0; i < 3; i++) await app.browserGoes(-1);
    expect([app.address, app.page]).toEqual(["/lists/L1", "/lists/L1 0"]);
  });
});

describe.each(["word/1", "kanji/水", "counter/1", "primitive/7"])(
  "the dictionary's %s, opened by a link",
  (page) => {
    it.each([
      ["the back arrow", () => app.press("back")],
      ["a search", () => app.search("cat")],
      ["the tab", () => app.press("Dictionary")],
    ])("leads to the start page by %s", async (_, leave) => {
      app = await WebApp.open(`/dictionary/${encodeURI(page)}`);
      expect(app.address).toBe(`/dictionary/${page}`);
      await leave();
      expect([app.address, app.page]).toEqual(["/dictionary", "/dictionary 0"]);
      expect(app.shows("back")).toBe(false);
    });
  },
);
