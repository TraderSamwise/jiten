import { afterEach, describe, expect, it } from "vitest";
import { WebApp } from "./web-app";

let app: WebApp;
afterEach(() => app.close());
const withoutSearch = (address: string) => address.replace(/\?q=.*/, "");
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

  it("goes back to the page as it was left after the browser's went back and forward", async () => {
    app = await WebApp.open("/lists");
    await app.follow((router) => router.push("/lists/L1"));
    await app.follow((router) => router.push(STUDY));
    await app.press("Tap");
    await app.follow((router) => router.pushWord(1));
    await app.browserGoes(-1);
    expect([app.address, app.page]).toEqual([STUDY, "/lists/study 1"]);
    await app.browserGoes(1);
    expect([app.address, app.page]).toEqual(["/lists/word/1", "/lists/word/1 0"]);
    await app.press("back");
    expect([app.address, app.page]).toEqual([STUDY, "/lists/study 1"]);
    await app.press("Leave");
    expect([app.address, app.page]).toEqual(["/lists/L1", "/lists/L1 0"]);
  });

  it("does not leave the app after the browser's own came to its first page", async () => {
    app = await WebApp.open("/lists/word/1", "/elsewhere");
    await app.follow((router) => router.pushKanji("水"));
    await app.browserGoes(-1);
    await app.browserGoes(-1);
    expect([app.address, app.page]).toEqual(["/lists/word/1", "/lists/word/1 0"]);
    await app.press("back");
    expect([app.address, app.page]).toEqual(["/lists", "/lists 0"]);
    await app.follow((router) => router.push("/lists/L1"));
    await app.press("back");
    expect([app.address, app.page]).toEqual(["/lists", "/lists 0"]);
  });

  it("does not leave the app by the tab either", async () => {
    app = await WebApp.open("/lists", "/elsewhere");
    await app.follow((router) => router.push("/lists/L1"));
    await app.follow((router) => router.pushWord(1));
    await app.follow((router) => router.pushKanji("水"));
    await app.browserGoes(-1);
    await app.browserGoes(-1);
    await app.press("Lists");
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

describe("a sign-in", () => {
  const NOTICE = "You are signed out. Your lists and progress are kept on this device. Sign in";
  const openExpired = (address: string) =>
    WebApp.open(address, undefined, undefined, undefined, true);

  /** The pages are built anew, so they do not say any more where they are. */
  const isLeft = () =>
    app.shows("Tap") && !app.shows("The sign-in") && !app.shows("Already have an account? Sign In");

  it("that has expired is renewed from the notice, and ends where it began", async () => {
    app = await openExpired("/reader");
    await app.press("Tap");
    await app.press(NOTICE);
    expect([app.address, app.shows(NOTICE)]).toEqual(["/sign-in", false]);
    await app.press("Leave");
    expect([app.address, app.page, app.shows(NOTICE)]).toEqual(["/reader", "/reader 1", true]);
    await app.press(NOTICE);
    expect(app.shows("The sign-in")).toBe(true);
    await app.signIn();
    expect([app.address, isLeft(), app.shows(NOTICE)]).toEqual(["/reader", true, false]);
    await app.follow((router) => router.push("/reader/b"));
    await app.press("Leave");
    expect(app.address).toBe("/reader");
  });

  /** As a phone does from its icon. expo-router then has a second set of tabs below. */
  it.each(["Dictionary", "Lists", "Settings"])(
    "ends where it began if the app was opened at its root (%s)",
    async (tab) => {
      app = await openExpired("/");
      await app.press(tab);
      const { address } = app;
      expect(address).toBe(`/${tab.toLowerCase()}`);
      await app.press(NOTICE);
      await app.signIn();
      expect([app.address, isLeft(), app.openTab]).toEqual([address, true, tab]);
    },
  );

  it("is offered once, also if the app was opened at its root", async () => {
    app = await openExpired("/");
    expect(app.count(NOTICE)).toBe(1);
  });

  it("stays closed in the tabs below too, after a start at the root", async () => {
    app = await openExpired("/");
    await app.press("Close");
    await app.follow((router) => router.dismissAll());
    await app.press("Lists");
    expect([app.openTab, app.shows(NOTICE)]).toEqual(["Lists", false]);
  });

  it("does not show the notice beside a book", async () => {
    app = await openExpired("/reader");
    await app.follow((router) => router.push("/reader/b"));
    expect(app.shows(NOTICE)).toBe(false);
    await app.press("Leave");
    expect(app.shows(NOTICE)).toBe(true);
    await app.press("Close");
    expect(app.shows(NOTICE)).toBe(false);
    await app.press("Lists");
    expect([app.address, app.shows(NOTICE)]).toEqual(["/lists", false]);
  });

  it.each(["/settings", "/lists/L1"])("by way of the sign-up ends on %s too", async (address) => {
    app = await WebApp.open(address);
    await app.follow((router) => router.push("/sign-in"));
    await app.follow((router) => router.push("/sign-up"));
    await app.signIn();
    expect([app.address, isLeft()]).toEqual([address, true]);
  });

  it.each(["/sign-in", "/sign-up"])(
    "opened by its address ends on the start page (%s)",
    async (address) => {
      app = await WebApp.open(address);
      await app.signIn();
      expect([app.address, isLeft()]).toEqual(["/dictionary", true]);
    },
  );
});

it("leads from sign-up, opened by its address, to the start page", async () => {
  app = await WebApp.open("/sign-up");
  await app.press("Back");
  expect(app.address).toBe("/dictionary");
  expect(app.shows("Tap")).toBe(true);
});

it("leads from sign-up back to the page as it was left", async () => {
  app = await WebApp.open("/lists");
  await app.follow((router) => router.push("/lists/L1"));
  await app.press("Tap");
  await app.follow((router) => router.push("/sign-up"));
  await app.press("Back");
  expect([app.address, app.page]).toEqual(["/lists/L1", "/lists/L1 1"]);
});

describe("what is searched for", () => {
  const search = `/dictionary?q=${encodeURIComponent("食べる")}`;

  it("stays out of the address of other pages", async () => {
    app = await WebApp.open("/dictionary");
    await app.search("食べる");
    expect(app.address).toBe(search);
    await app.follow((router) => router.pushKanji("食"));
    await app.type("猫");
    expect(app.address).toBe("/dictionary/kanji/食");
    await app.press("Learn");
    expect(app.address).toBe("/learn");
    await app.press("Dictionary");
    expect(app.address).toBe("/dictionary/kanji/食");
  });

  it("is in the address of its page again, which is as it was left", async () => {
    app = await WebApp.open("/dictionary");
    await app.search("食べる");
    await app.press("Tap");
    await app.follow((router) => router.pushKanji("食"));
    await app.type("cat");
    await app.browserGoes(-1);
    expect([app.address, app.page]).toEqual(["/dictionary?q=cat", "/dictionary 1"]);
    await app.browserGoes(1);
    await app.press("back");
    expect([app.address, app.page]).toEqual(["/dictionary?q=cat", "/dictionary 1"]);
  });
});

describe("a link with words to search for, while the app is open", () => {
  it.each([
    ["the search of before", async () => {}],
    ["a word's page", () => app.follow((router) => router.pushWord(1))],
    ["another tab", () => app.press("Lists")],
    ["a search for kanji", () => app.setSearchMode("kanji")],
  ])("is searched for over %s", async (_, go) => {
    app = await WebApp.open("/dictionary");
    await app.search("cat");
    await go();
    await app.openLink("/dictionary?q=dog");
    expect([app.address, app.searched]).toEqual(["/dictionary?q=dog", "normal: dog"]);
  });

  it("leaves the search alone if it has none", async () => {
    app = await WebApp.open("/dictionary");
    await app.search("cat");
    await app.press("Lists");
    await app.openLink("/dictionary");
    expect([app.address, app.searched]).toEqual(["/dictionary?q=cat", "normal: cat"]);
  });
});

it("a search for kanji stays as the pages are made anew for an account", async () => {
  app = await WebApp.open("/dictionary");
  await app.search("cat");
  await app.follow((router) => router.pushKanji("水"));
  await app.follow((router) => router.push("/dictionary"));
  await app.type("dog");
  await app.setSearchMode("kanji");
  await app.type("sun");
  await app.signIn();
  expect([app.address, app.searched]).toEqual(["/dictionary?q=dog", "kanji: sun"]);
});

it("a search that is typed makes no entry in the browser's history, and is not written over", async () => {
  app = await WebApp.open("/dictionary?q=dog");
  const { entries } = app;
  for (const text of ["c", "ca", "cat", "", "ca"]) {
    await app.type(text);
    expect(app.searched).toBe(`normal: ${text}`);
  }
  expect([app.address, app.entries]).toEqual(["/dictionary?q=ca", entries]);
});

describe("the browser's back and forward buttons", () => {
  it("come to the search of each entry", async () => {
    app = await WebApp.open("/dictionary");
    await app.search("cat");
    await app.press("Lists");
    await app.follow((router) => router.push("/lists/L1"));
    await app.press("Dictionary");
    await app.type("dog");
    const seen = [];
    for (const steps of [-1, -1, 1, 1]) {
      await app.browserGoes(steps);
      seen.push([app.address, app.searched]);
    }
    expect(seen).toEqual([
      ["/lists", "normal: dog"],
      ["/dictionary?q=cat", "normal: cat"],
      ["/lists", "normal: cat"],
      ["/dictionary?q=dog", "normal: dog"],
    ]);
  });

  it("leave a search for kanji alone, whose page has the words of before in its address", async () => {
    app = await WebApp.open("/dictionary");
    await app.search("cat");
    await app.setSearchMode("kanji");
    await app.type("sun");
    await app.press("Lists");
    await app.browserGoes(-1);
    expect([app.address, app.searched]).toEqual(["/dictionary?q=cat", "kanji: sun"]);
    await app.leaveToAnotherWindow();
    expect([app.address, app.searched]).toEqual(["/dictionary?q=cat", "kanji: sun"]);
  });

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

  it("return to a search as it was left, and from one by component to the kanji", async () => {
    app = await WebApp.open("/dictionary");
    await app.search("cat");
    await app.press("Tap");
    await app.follow((router) => router.pushKanji("水"));
    await app.follow((router) => router.push("/dictionary"));
    await app.press("Tap");
    await app.follow((router) => router.pushWord(1));
    await app.browserGoes(-1);
    expect([app.address, app.page]).toEqual(["/dictionary?q=cat", "/dictionary 1"]);
    await app.press("back");
    expect([app.address, app.page]).toEqual(["/dictionary/kanji/水", "/dictionary/kanji/水 0"]);
    await app.browserGoes(-1);
    expect([app.address, app.page]).toEqual(["/dictionary?q=cat", "/dictionary 1"]);
  });

  it.each([
    ["", false],
    [", also once the component was mounted again", true],
  ])("bring back what is below, and mount nothing anew%s", async (_, again) => {
    app = await WebApp.open("/dictionary");
    await app.search("食べる");
    await app.press("Tap");
    await app.follow((router) => router.pushWord(1));
    await app.press("Tap");
    await app.follow((router) => router.pushKanji("食"));
    const { entries } = app;
    if (again) await app.mountHistoryAgain();
    const pages = [];
    for (const step of [-1, 1, "back", "back"] as const) {
      await (step === "back" ? app.press("back") : app.browserGoes(step));
      pages.push(app.page);
    }
    expect(pages).toEqual([
      "/dictionary/word/1 1",
      "/dictionary/kanji/食 0",
      "/dictionary/word/1 1",
      "/dictionary 1",
    ]);
    expect(app.entries).toBe(entries);
  });

  it.each([
    ["/lists/L1", "Lists", "Learn"],
    ["/settings", "Settings", "Learn"],
  ])("leave %s at once after another tab was opened from it", async (page, tab, other) => {
    app = await WebApp.open("/lists");
    await app.follow((router) => router.push(page));
    await app.press(other);
    await app.press(tab);
    expect(app.page).toBe(`${page} 0`);
    await app.browserGoes(-1);
    expect([app.address, app.page]).toEqual(["/lists", "/lists 0"]);
    await app.browserGoes(1);
    expect([app.address, app.page]).toEqual([page, `${page} 0`]);
  });

  it("do not leave the app where the first page was opened again", async () => {
    app = await WebApp.open("/lists/L1", "/elsewhere");
    await app.press("Tap");
    await app.press("Learn");
    await app.press("Lists");
    for (let i = 0; i < 2; i++) {
      await app.browserGoes(-1);
      expect([app.address, app.page]).toEqual(["/lists/L1", "/lists/L1 1"]);
    }
  });

  it("do not leave the app at the first step too many after a jump to before a reload", async () => {
    // The first is the guard of that time.
    app = await WebApp.open("/lists/L1", "/elsewhere", ["/lists", "/lists", "/lists/L1"]);
    for (const id of [1, 2, 3]) await app.follow((router) => router.pushWord(id));
    await app.browserGoes(-5);
    expect([app.address, app.page]).toEqual(["/lists", "/lists 0"]);
    await app.browserGoes(-1);
    expect([app.address, app.page]).toEqual(["/lists", "/lists 0"]);
  });

  it("go forward to the sign-up and leave the sign-in below it", async () => {
    app = await WebApp.open("/lists");
    await app.follow((router) => router.push("/sign-in"));
    await app.press("Tap");
    await app.follow((router) => router.push("/sign-up"));
    await app.browserGoes(-1);
    await app.browserGoes(1);
    expect(app.address).toBe("/sign-up");
    await app.press("Back");
    expect([app.address, app.page]).toEqual(["/sign-in", "/sign-in 1"]);
    await app.press("Leave");
    expect([app.address, app.page]).toEqual(["/lists", "/lists 0"]);
  });

  it.each(["/lists/L1", "/sign-in"])(
    "lead from sign-up, begun on %s, to the sign-in as it was left",
    async (from) => {
      app = await WebApp.open(from);
      if (from !== "/sign-in") await app.follow((router) => router.push("/sign-in"));
      await app.press("Tap");
      await app.follow((router) => router.push("/sign-up"));
      await app.browserGoes(-1);
      expect([app.address, app.page]).toEqual(["/sign-in", "/sign-in 1"]);
      await app.press("Leave");
      expect(app.address).toBe(from === "/sign-in" ? "/lists" : from);
    },
  );

  it("do not leave the app at the first step too many", async () => {
    app = await WebApp.open("/lists/L1", "/elsewhere");
    await app.browserGoes(-1);
    expect([app.address, app.page]).toEqual(["/lists/L1", "/lists/L1 0"]);
  });
});

it.each([
  ["word/1", "the back arrow", () => app.press("back")],
  ["word/1", "a search", () => app.search("cat")],
  ["word/1", "the tab", () => app.press("Dictionary")],
  ["kanji/水", "the back arrow", () => app.press("back")],
  ["counter/1", "a search", () => app.search("cat")],
  ["name/5543705", "the back arrow", () => app.press("back")],
  ["primitive/7", "the tab", () => app.press("Dictionary")],
])("the dictionary's %s, opened by a link, leads to the start page by %s", async (...test) => {
  const [page, , leave] = test;
  app = await WebApp.open(`/dictionary/${encodeURI(page)}`);
  expect(app.address).toBe(`/dictionary/${page}`);
  await leave();
  expect([withoutSearch(app.address), app.page]).toEqual(["/dictionary", "/dictionary 0"]);
  expect(app.shows("back")).toBe(false);
});

describe("once another window has had the databases", () => {
  it.each([STUDY, "/lists/L1", "/reader/b", "/dictionary/word/1", "/settings", "/lists"])(
    "the page that was open is there again: %s",
    async (address) => {
      app = await WebApp.open("/lists");
      await app.follow((router) => router.push(address));
      for (let time = 0; time < 2; time++) {
        await app.leaveToAnotherWindow();
        expect([app.address, app.page]).toEqual([address, `${address.split("?")[0]} 0`]);
      }
    },
  );

  it("a tab that was opened behind it goes back to where it was last, not to its first page", async () => {
    app = await WebApp.open("/lists/L1", undefined, undefined, ["rtk"], false, true);
    expect(app.shows("Tap")).toBe(false);
    await app.setElsewhere(false);
    expect([app.address, app.page]).toEqual(["/lists/L1", "/lists/L1 0"]);
    await app.follow((router) => router.push("/"));
    expect(app.address).toBe("/dictionary");
    await app.follow((router) => router.push("/reader/b"));
    await app.leaveToAnotherWindow();
    expect([app.address, app.page]).toEqual(["/reader/b", "/reader/b 0"]);
  });

  it("its way up leads to the page above it, and the browser's back is not to it again", async () => {
    app = await WebApp.open("/lists");
    await app.follow((router) => router.push("/lists/L1"));
    await app.leaveToAnotherWindow();
    await app.press("back");
    expect([app.address, app.page]).toEqual(["/lists", "/lists 0"]);
  });
});
