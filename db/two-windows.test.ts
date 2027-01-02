import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DICT_VERSION } from "@/db/dict-version";
import { Origin, bundleApp, type BrowserWindow } from "@/test/browser-windows";

const ELSEWHERE = "Jiten is open in another window.";
const NOT_SAVED = "may not have been saved";
const INSERT = "INSERT INTO app_flags (key, value) VALUES (?, '1')";
const SAVE_POSITION = "UPDATE books SET char_offset = COALESCE(?, char_offset) WHERE id = 'read'";

let origin: Origin;

beforeEach(async () => {
  await bundleApp();
  vi.useFakeTimers();
  origin = new Origin();
});

afterEach(() => {
  origin.dispose();
  vi.useRealTimers();
});

/** For a test that goes through dozens of windows, on a slow machine. */
const SWEEP = { timeout: 30_000 };
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const wait50 = () => new Promise<void>((resolve) => setTimeout(resolve, 50));

async function openWindow(name: string, options?: { visible: boolean }) {
  const opened = await origin.open(name, options);
  await wait(2000);
  return opened;
}

function saved(prefix: string): number {
  const row = origin.userFile
    .prepare("SELECT count(*) AS n FROM app_flags WHERE key LIKE ?")
    .get(`${prefix}%`) as { n: number };
  return row.n;
}

function expectInUse(page: BrowserWindow) {
  expect(page.text, page.name).toBe("App");
  expect(page.userDb, page.name).not.toBeNull();
  expect(origin.holder?.name).toBe(page.name);
}

function expectElsewhere(page: BrowserWindow) {
  expect(page.text, page.name).toContain(ELSEWHERE);
  expect(page.userDb, page.name).toBeNull();
}

/** What a sync or an import does: many statements with nothing in between. */
async function writeBatch(page: BrowserWindow, prefix: string, rows: number) {
  const db = page.userDb!;
  await db.runAsync("BEGIN");
  for (let i = 0; i < rows; i++) await db.runAsync(INSERT, [`${prefix}${i}`]);
  await db.runAsync("COMMIT");
}

it("can still back up the data when an error screen takes the app's place", async () => {
  const page = await openWindow("A");
  origin.userFile.exec(
    "INSERT INTO sync_meta (key, value) VALUES ('data_owner', 'ann@'), ('last_sync_completed_at', '2026-01-01')",
  );
  // As the page's own handle gives it, which tells nobody of it: see `alone`.
  const read = page.userDb!.alone((own) => own.getAllAsync("SELECT * FROM missing"));
  const failed = read.catch((err) => err);
  await wait(100);
  page.reportUnhandled(await failed);
  await wait(1000);
  expect(page.text).toContain("This device last synced");
  page.press("Back Up Data");
  await wait(1000);
  expect(page.text).toMatch(/Backed up 14 tables(?! \()/);
  page.press("Dismiss");
  await wait(2000);
  expectInUse(page);
});

it("notes that a library is gone only if there was one and its file is made anew", async () => {
  const { localStorage } = origin;
  const a = await openWindow("A");
  expect(localStorage.has("library-lost")).toBe(false);
  // As the page notes once the user has a list.
  localStorage.set("library-begun", "1");
  a.close();
  const b = await openWindow("B");
  expect([...localStorage.keys()]).toEqual(["library-begun"]);
  b.close();

  const emptied = new Origin();
  emptied.localStorage.set("library-begun", "1");
  await emptied.open("C");
  await wait(5000);
  expect([...emptied.localStorage.keys()]).toEqual(["library-lost"]);
  emptied.dispose();
});

describe("two windows in view", () => {
  it("leaves the databases with the one opened last, and the other says so", async () => {
    const a = await openWindow("A");
    const b = await openWindow("B");
    origin.moves = 0;

    for (let i = 0; i < 12; i++) {
      const edit = b.userDb!.runAsync(INSERT, [`edit-${i}`]);
      await wait(5000);
      await edit;
    }

    expect(origin.moves).toBe(0);
    expect(saved("edit-")).toBe(12);
    expectInUse(b);
    expectElsewhere(a);
  });

  it("moves them when the user asks, each way", async () => {
    const a = await openWindow("A");
    const b = await openWindow("B");
    for (const [to, from] of [
      [a, b],
      [b, a],
      [a, b],
    ]) {
      origin.moves = 0;
      to.press("Use Jiten here");
      await wait(20_000);
      expectInUse(to);
      expectElsewhere(from);
      expect(origin.moves).toBe(1);
    }
  });

  it("settles on one when both open at once, however they interleave", SWEEP, async () => {
    for (let gap = 0; gap <= 700; gap += 35) {
      const a = await origin.open(`A${gap}`);
      await wait(gap);
      const b = await origin.open(`B${gap}`);
      await wait(6000);
      origin.moves = 0;
      await wait(10_000);
      expect(origin.moves, `${gap} ms apart`).toBe(0);
      // In the same millisecond either may win.
      const [winner, other] = gap === 0 && a.userDb ? [a, b] : [b, a];
      expectInUse(winner);
      expectElsewhere(other);
      b.crash();
      a.crash();
    }
  });

  it("gives them to the one left in view when the other is hidden or closed", async () => {
    const a = await openWindow("A");
    const b = await openWindow("B");
    b.hide();
    await wait(3000);
    expectInUse(a);

    b.show();
    await wait(3000);
    expectInUse(b);
    expectElsewhere(a);

    b.close();
    await wait(3000);
    expectInUse(a);
  });

  it("can still be moved after the window that had them crashed", async () => {
    const a = await openWindow("A");
    const b = await openWindow("B");
    b.crash();
    await wait(3000);
    expectElsewhere(a);
    a.press("Use Jiten here");
    await wait(3000);
    expectInUse(a);
  });

  it("does not take them from a tab the user just switched to", async () => {
    const c = await openWindow("C");
    const b = await openWindow("B", { visible: false });
    const a = await openWindow("A");
    a.hide();
    b.show();
    await wait(5000);
    expectInUse(b);
    expectElsewhere(c);
  });
});

describe("a third window", () => {
  it("does not keep the one in view from taking over when it opens in the background", async () => {
    for (const wasOpenFor of [100, 3000]) {
      const b = await openWindow("B");
      const a = await openWindow("A");
      const c = await openWindow("C", { visible: false });
      await wait(wasOpenFor);
      expectInUse(a);
      a.close();
      await wait(3000);
      expectInUse(b);
      b.crash();
      c.crash();
    }
  });

  it("gives way when it opened in the background just after the databases were left", async () => {
    const b = await openWindow("B");
    const a = await openWindow("A");
    a.close();
    await wait(300);
    const c = await openWindow("C", { visible: false });
    await wait(3000);
    expectInUse(b);
    expect(c.userDb).toBeNull();
  });
});

describe("a dictionary update", () => {
  it("still says that it failed after the databases went away and came back", async () => {
    const downloads: (() => void)[] = [];
    // Without the full one, that would be downloaded and bring the update by itself.
    origin.stored.set("dict-db-full", "true");
    const a = await openWindow("A");
    a.hide();
    const b = await openWindow("B");
    origin.fetch = async (url) => {
      const manifest = { version: 1000, sizeBytes: 100, miniSizeBytes: 100 };
      if (url.endsWith(".json")) return { ok: true, json: async () => ({ ...manifest }) };
      return new Promise((_, reject) => downloads.push(() => reject(new Error("no network"))));
    };
    b.hide();
    a.show();
    await wait(2000);
    expect(a.userDb).not.toBeNull();
    a.press("Update (");
    await wait(100);
    expect(downloads).toHaveLength(1);

    b.show();
    a.hide();
    await wait(2000);
    b.hide();
    a.show();
    await wait(2000);
    downloads[0]();
    await wait(1000);
    expect(a.text).toContain("App");
    expect(a.text).toContain("The dictionary was not updated.");
    expect(a.text).toContain("Try again");
  });
});

describe("one window in view", () => {
  it("hands over by itself on every switch", async () => {
    const a = await openWindow("A");
    a.hide();
    const b = await openWindow("B");
    for (let i = 0; i < 4; i++) {
      const [to, from] = i % 2 ? [b, a] : [a, b];
      from.hide();
      to.show();
      await wait(3000);
      expectInUse(to);
      expect(from.userDb).toBeNull();
    }
    origin.moves = 0;
    await wait(60_000);
    expect(origin.moves).toBe(0);
  });

  it("ends with the one in view after quick switching", SWEEP, async () => {
    for (let gap = 0; gap <= 600; gap += 60) {
      const a = await openWindow("A");
      a.hide();
      const b = await openWindow("B");
      b.hide();
      a.show();
      await wait(gap);
      a.hide();
      b.show();
      await wait(gap);
      b.hide();
      a.show();
      await wait(6000);
      expectInUse(a);
      a.crash();
      b.crash();
    }
  });

  it("is not disturbed by a tab opened in the background", async () => {
    const a = await openWindow("A");
    origin.moves = 0;
    const b = await openWindow("B", { visible: false });
    await wait(20_000);
    expect(origin.moves).toBe(0);
    expectInUse(a);

    a.hide();
    b.show();
    await wait(3000);
    expectInUse(b);
  });

  it("says the database is locked while a frozen tab keeps it, and gets it on retry", async () => {
    const a = await openWindow("A");
    a.hide();
    a.freeze();
    const b = await openWindow("B");
    await wait(15_000);
    expect(b.text).toContain("The database is locked by another tab.");
    b.press("Retry");
    expect(b.reloads).toBe(1);
    b.crash();

    a.thaw();
    const reloaded = await openWindow("B");
    expectInUse(reloaded);
    expectElsewhere(a);
  });

  it("leaves nothing locked by a page kept for the back button", async () => {
    const a = await openWindow("A");
    a.leave();
    await wait(100);
    expect(origin.holder).toBeNull();
    const b = await openWindow("B");
    expectInUse(b);

    b.hide();
    a.comeBack();
    await wait(5000);
    expectInUse(a);
  });

  it("gives them to a frozen tab that comes back into view", async () => {
    const a = await openWindow("A");
    a.hide();
    a.freeze();
    const b = await openWindow("B");
    b.hide();
    a.show();
    a.thaw();
    await wait(5000);
    expectInUse(a);
    expect(b.userDb).toBeNull();
  });
});

describe("work under way at a hand-over", () => {
  it("includes what a screen saves as it goes away", async () => {
    const a = await openWindow("A");
    origin.userFile.exec(
      "INSERT INTO books (id, title, created_at, updated_at) VALUES ('read', 'A book', '', '')",
    );
    a.onLeave((db) => void db.runAsync(SAVE_POSITION, [321]).catch(() => {}));
    a.hide();
    const b = await openWindow("B");
    expectInUse(b);
    const book = origin.userFile.prepare("SELECT char_offset FROM books WHERE id = 'read'");
    expect(book.get()).toEqual({ char_offset: 321 });

    b.hide();
    a.show();
    await wait(3000);
    expectInUse(a);
    expect(a.alerts).toEqual([]);
  });

  it("is finished first", async () => {
    const a = await openWindow("A");
    const batch = writeBatch(a, "row-", 400);
    await wait(50);
    const b = await openWindow("B");
    await batch;
    expect(saved("row-")).toBe(400);
    await wait(5000);
    expectInUse(b);
    expect(a.text).not.toContain(NOT_SAVED);
    expect(a.reloads).toBe(0);
  });

  it("is not cut off where a transaction pauses", async () => {
    const a = await openWindow("A");
    const db = a.userDb!;
    const batch = (async () => {
      await db.runAsync("BEGIN");
      await db.runAsync(INSERT, ["row-1"]);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await db.runAsync(INSERT, ["row-2"]);
      await db.runAsync("COMMIT");
    })();
    await wait(50);
    const b = await openWindow("B");
    await wait(5000);
    await batch;
    expect(saved("row-")).toBe(2);
    expectInUse(b);
    expect(a.text).not.toContain(NOT_SAVED);
  });

  it("is waited for by the window that asked, also with a third one open", async () => {
    for (const others of [0, 1]) {
      for (const pause of [300, 700, 1500, 4000]) {
        const waiting = others ? await openWindow("C") : null;
        const a = await openWindow("A");
        const b = await openWindow("B");
        const db = b.userDb!;
        const key = `row-${others}-${pause}-`;
        const batch = (async () => {
          await db.runAsync("BEGIN");
          await db.runAsync(INSERT, [`${key}1`]);
          await new Promise((resolve) => setTimeout(resolve, pause));
          await db.runAsync("COMMIT");
        })();
        await wait(50);
        a.press("Use Jiten here");
        await wait(pause + 2500);
        await batch;
        expect(saved(key), key).toBe(1);
        expectInUse(a);
        expectElsewhere(b);
        for (const page of [a, b, waiting]) page?.crash();
      }
    }
  });

  it("is told of when what is cut off had been reported as saved", async () => {
    const a = await openWindow("A");
    const db = a.userDb!;
    const batch = (async () => {
      await db.runAsync("BEGIN");
      await db.runAsync(INSERT, ["row-1"]);
      await new Promise((resolve) => setTimeout(resolve, 8000));
      await db.getAllAsync("SELECT 1");
    })().catch((err: Error) => err);
    await wait(50);
    const b = await openWindow("B");
    await wait(10_000);
    expect(await batch).toMatchObject({ name: "DatabaseElsewhereError" });
    expect(saved("row-")).toBe(0);
    expect(a.text).toContain(NOT_SAVED);
    expectInUse(b);
  });

  it("does not keep the databases in a page kept for the back button", async () => {
    const a = await openWindow("A");
    const batch = writeBatch(a, "row-", 400).catch((err: Error) => err);
    await wait(100);
    a.leave();
    await wait(100);
    expect(origin.holder).toBeNull();
    const b = await openWindow("B");
    expectInUse(b);

    b.hide();
    a.comeBack();
    await wait(3000);
    expect(await batch).toMatchObject({ name: "DatabaseElsewhereError" });
    expectInUse(a);
    expect(a.alerts).toHaveLength(1);
  });

  it("holds up no later hand-over once a transaction was given up", async () => {
    const a = await openWindow("A");
    const begun = a.userDb!.runAsync("BEGIN");
    await wait(50);
    await begun;
    const b = await openWindow("B");
    await wait(10_000);
    a.press("Use Jiten here");
    await wait(5000);
    expectInUse(a);
    b.press("Use Jiten here");
    await wait(1500);
    expectInUse(b);
  });

  it("is finished before the same window opens them again", async () => {
    const a = await openWindow("A");
    const batch = writeBatch(a, "row-", 400);
    await wait(50);
    a.hide();
    const b = await origin.open("B");
    await wait(400);
    b.hide();
    a.show();
    await wait(6000);
    await batch;
    expect(saved("row-")).toBe(400);
    expectInUse(a);
  });

  it("is given up whole when it takes too long, and the user is told", async () => {
    const a = await openWindow("A");
    const batch = writeBatch(a, "row-", 5000).catch((err: Error) => err);
    await wait(50);
    const b = await openWindow("B");
    await wait(10_000);
    const error = await batch;
    expect(error).toMatchObject({ name: "DatabaseElsewhereError" });
    expect(saved("row-")).toBe(0);
    expectInUse(b);

    expect(a.text).toContain(NOT_SAVED);
    a.reportUnhandled(error);
    await wait(100);
    expectElsewhere(a);
    expect(a.reloads).toBe(0);

    a.press("Use Jiten here");
    await wait(3000);
    expectInUse(a);
    expect(a.alerts).toEqual([]);
  });

  it("tells of an edit refused out of view when the user comes back", async () => {
    const a = await openWindow("A");
    const db = a.userDb!;
    a.hide();
    const b = await openWindow("B");
    await expect(db.runAsync(INSERT, ["late"])).rejects.toThrow("open in another window");
    expect(origin.holder?.name).toBe("B");

    b.hide();
    a.show();
    await wait(3000);
    expectInUse(a);
    expect(a.alerts).toHaveLength(1);
    expect(a.alerts[0]).toContain(NOT_SAVED);

    // The handle of before the hand-over stays closed, and says so there and then.
    await expect(db.runAsync(INSERT, ["later"])).rejects.toThrow("open in another window");
    expect(a.alerts).toHaveLength(2);
    expectInUse(a);
  });

  it("tells once of a batch that goes on after the databases were closed", async () => {
    const a = await openWindow("A");
    const db = a.userDb!;
    const batch = (async () => {
      for (let i = 0; i < 6000; i++) await db.runAsync(INSERT, [`row-${i}`]).catch(() => {});
    })();
    await wait(50);
    a.hide();
    const b = await origin.open("B");
    await wait(1000);
    b.hide();
    a.show();
    await wait(20_000);
    await batch;
    expect(saved("row-")).toBeLessThan(6000);
    expectInUse(a);
    expect(a.alerts).toHaveLength(1);
  });

  it("closes a page kept for the back button only once", async () => {
    const a = await openWindow("A");
    a.hide();
    const b = await origin.open("B");
    // While A is closing its databases, with nothing left to wait for.
    while (!a.isClosing) await wait(1);
    a.leave();
    await wait(2000);
    b.hide();
    a.comeBack();
    await wait(3000);
    expectInUse(a);

    const batch = writeBatch(a, "row-", 400);
    await wait(50);
    a.hide();
    b.show();
    await wait(6000);
    await batch;
    expect(saved("row-")).toBe(400);
    expectInUse(b);
  });

  it("tells again of a later edit, but not twice of a batch that outlasts the switch", async () => {
    const a = await openWindow("A");
    const db = a.userDb!;
    let goOn = true;
    const batch = (async () => {
      while (goOn) await db.runAsync(INSERT, [`row-${Math.random()}`]).catch(() => wait50());
    })();
    a.hide();
    const b = await openWindow("B");
    await wait(8000);
    b.hide();
    a.show();
    await wait(5000);
    goOn = false;
    await wait(100);
    await batch;
    expect(a.alerts).toHaveLength(1);

    await wait(2000);
    await expect(db.runAsync(INSERT, ["later"])).rejects.toThrow("open in another window");
    expect(a.alerts).toHaveLength(2);
  });

  it("tells of an edit that was refused at the read it starts with", async () => {
    const a = await openWindow("A");
    const db = a.userDb!;
    await openWindow("B");
    // What a screen reads for itself is not an edit.
    await expect(db.getAllAsync("SELECT 1")).rejects.toThrow("open in another window");
    await wait(100);
    expect(a.text).not.toContain(NOT_SAVED);

    const error = await a.markForReview(db).catch((err: Error) => err);
    await wait(100);
    expect(a.text).toContain(NOT_SAVED);

    // Drizzle wraps the error. Unhandled, it must still not cover the app.
    expect(error).toMatchObject({ cause: { name: "DatabaseElsewhereError" } });
    a.press("Use Jiten here");
    await wait(3000);
    a.reportUnhandled(error);
    await wait(100);
    expectInUse(a);
  });

  it("tells of a list that was not deleted, though its transaction never began", async () => {
    const a = await openWindow("A");
    const db = a.userDb!;
    await openWindow("B");
    await expect(a.deleteList(db)).rejects.toThrow("open in another window");
    await wait(100);
    expect(a.text).toContain(NOT_SAVED);
  });

  it("tells of a letter size of a book that was not saved", async () => {
    const a = await openWindow("A");
    const db = a.userDb!;
    await openWindow("B");
    await expect(a.chooseLetterSize(db)).rejects.toThrow("open in another window");
    await wait(100);
    expect(a.text).toContain(NOT_SAVED);
  });

  it("does not report the sync's own writes, or a position, as an edit", async () => {
    const a = await openWindow("A");
    const db = a.userDb!;
    await openWindow("B");
    const note = db.runAsync("DELETE FROM sync_meta WHERE key = ?", ["x"]);
    await expect(note).rejects.toThrow();
    await expect(db.runAsync("BEGIN")).rejects.toThrow();
    const text = db.runAsync(
      "UPDATE books SET raw_content = ? WHERE raw_content IS NULL AND id = ?",
      ["text", "x"],
    );
    await expect(text).rejects.toThrow();
    await expect(db.runAsync(SAVE_POSITION, [1])).rejects.toThrow();
    await wait(100);
    expect(a.text).not.toContain(NOT_SAVED);
  });
});

/** The dictionary tiers open one after another, for a second after the app is usable. */
it(
  "opens nothing for a window that lost the databases while it was opening them",
  SWEEP,
  async () => {
    for (let after = 0; after <= 2000; after += 50) {
      const a = await origin.open("A");
      await wait(after);
      const b = await origin.open("B");
      await wait(400);
      b.hide();
      a.show();
      await wait(6000);
      expectInUse(a);
      expect(a.openDatabases, `${after} ms`).toBe(4);
      b.show();
      a.hide();
      await wait(6000);
      expectInUse(b);
      a.crash();
      b.crash();
    }
  },
);

it(
  "keeps one copy of the dictionary when a tab is left and shown while it opens",
  SWEEP,
  async () => {
    for (let after = 0; after <= 1200; after += 50) {
      const a = await origin.open("A");
      await wait(after);
      a.hide();
      a.show();
      await wait(6000);
      expectInUse(a);
      expect(a.openDatabases, `${after} ms`).toBe(4);
      a.crash();
    }
  },
);

/** Each init waits for the manifest before it opens anything, so several can be waiting at once. */
describe("a manifest that is slow to come", () => {
  const EXTENDED = "https://example.com/extended.db";
  const manifest = {
    version: DICT_VERSION,
    sizeBytes: 100,
    miniSizeBytes: 100,
    extended: { version: 2, sizeBytes: 100, url: EXTENDED },
  };

  /** A, with one request unanswered from before the databases went to B and one from after. */
  async function leaveAndReturn() {
    const answers: ((ok: boolean) => void)[] = [];
    let downloads = 0;
    origin.fetch = async (url) => {
      if (url === EXTENDED) downloads++;
      if (!url.endsWith(".json")) throw new Error("no network");
      return new Promise((resolve, reject) =>
        answers.push((ok) =>
          ok ? resolve({ ok, json: async () => ({ ...manifest }) }) : reject(new Error("offline")),
        ),
      );
    };
    const a = await openWindow("A");
    a.hide();
    const b = await openWindow("B");
    expect(answers).toHaveLength(2);
    answers[1](false);
    await wait(2000);
    expectInUse(b);
    answers.splice(1, 1);
    return {
      a,
      b,
      answers,
      downloads: () => downloads,
      async back() {
        b.hide();
        a.show();
        await wait(2000);
      },
    };
  }

  async function expectOneOfEach(a: BrowserWindow, downloads: () => number) {
    await wait(10_000);
    expectInUse(a);
    expect(a.dictionaries).toBe(1);
    expect(downloads()).toBe(1);
    expect(a.alerts).toEqual([]);
    expect(a.reloads).toBe(0);
  }

  it.each([
    ["the later one first", [1, 0], [true, true]],
    ["the earlier one first", [0, 1], [true, true]],
    ["the later one first, in vain", [1, 0], [true, false]],
    ["the earlier one first, in vain", [0, 1], [false, true]],
  ])("opens and downloads once, with two answered: %s", async (_name, order, ok) => {
    for (const gap of [0, 20, 60, 150, 400, 3000]) {
      const { a, b, answers, downloads, back } = await leaveAndReturn();
      await back();
      expect(answers).toHaveLength(2);
      answers[order[0]](ok[order[0]]);
      await wait(gap);
      answers[order[1]](ok[order[1]]);
      await expectOneOfEach(a, downloads);
      a.crash();
      b.crash();
    }
  });

  it("opens nothing when it comes while another window has the databases", async () => {
    const { a, b, answers, downloads, back } = await leaveAndReturn();
    answers[0](true);
    await wait(3000);
    expectInUse(b);
    expect(a.openDatabases).toBe(0);
    expect(downloads()).toBe(0);

    await back();
    answers[1](true);
    await expectOneOfEach(a, downloads);
  });

  it("opens and downloads once when the databases go and come back during the open", async () => {
    for (let after = 0; after <= 400; after += 25) {
      const { a, b, answers, downloads, back } = await leaveAndReturn();
      await back();
      answers[0](true);
      await wait(after);
      a.hide();
      b.show();
      await wait(100);
      await back();
      for (const answer of answers) answer(true);
      await wait(10_000);
      expectInUse(a);
      expect(a.dictionaries, `${after} ms`).toBe(1);
      expect(downloads(), `${after} ms`).toBeGreaterThan(0);
      a.crash();
      b.crash();
    }
  });
});

/** Whatever the windows go through, one in view has the databases or can be given them. */
it("never leaves every window without the databases", SWEEP, async () => {
  let seed = 7;
  const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 25; round++) {
    const steps: string[] = [];
    let opened = 0;
    for (let step = 0; step < 14; step++) {
      const { windows } = origin;
      const page = windows[pick(windows.length || 1)];
      const action = page ? pick(8) : 0;
      steps.push(`${page?.name ?? "-"}:${action}`);
      if (action === 0 && windows.length < 4) {
        await origin.open(`W${opened++}`, { visible: pick(4) > 0 });
      } else if (action === 1) page.close();
      else if (action === 2) page.crash();
      else if (action === 3 || action === 4) page.hide();
      else if (action === 5 || action === 6) page.show();
      else if (page.text.includes(ELSEWHERE)) page.press("Use Jiten here");
      await wait(pick(3) ? pick(700) : pick(5000));
    }
    const last = origin.windows[0] ?? (await origin.open("last"));
    if (!origin.windows.some((page) => page.userDb)) last.show();
    await wait(15_000);

    const story = `round ${round}: ${steps.join(" ")}`;
    const inUse = origin.windows.filter((page) => page.userDb);
    if (inUse.length === 0) {
      const offers = origin.windows.filter((page) => page.text.includes(ELSEWHERE));
      expect(offers.length, story).toBeGreaterThan(0);
      offers[0].press("Use Jiten here");
      await wait(15_000);
      expectInUse(offers[0]);
    } else {
      expect(inUse, story).toHaveLength(1);
    }
    origin.moves = 0;
    await wait(10_000);
    expect(origin.moves, story).toBe(0);
    for (const page of [...origin.windows]) {
      expect(page.reloads, story).toBe(0);
      page.crash();
    }
  }
});
