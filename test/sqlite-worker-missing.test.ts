// @vitest-environment jsdom

/** The page's side of the patched expo-sqlite, with a worker that is not there. */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo", () => ({
  NativeModule: class {},
  registerWebModule: (Module: new () => object) => new Module(),
}));

import { classifyOpenError } from "@/db/db-errors";

class FakeWorker extends EventTarget {
  static all: FakeWorker[] = [];
  sent: { id: number; type: string }[] = [];
  terminate = vi.fn();
  constructor() {
    super();
    FakeWorker.all.push(this);
  }
  postMessage(message: { id: number; type: string }) {
    this.sent.push(message);
  }
  answer() {
    const { id } = this.sent.at(-1)!;
    this.dispatchEvent(new MessageEvent("message", { data: { id, result: {} } }));
  }
}

const MODULE = "../node_modules/expo-sqlite/web/SQLiteModule";
let openDatabase: () => Promise<void>;

beforeEach(async () => {
  FakeWorker.all = [];
  vi.stubGlobal("Worker", FakeWorker);
  vi.resetModules();
  const { default: sqlite } = await import(MODULE);
  openDatabase = () => new sqlite.NativeDatabase("user.db", {}).initAsync();
});

describe("the worker of SQLite", () => {
  it("fails everything that was asked of it if its script does not arrive", async () => {
    const asked = [openDatabase(), openDatabase()].map((open) => open.catch((err) => err));
    FakeWorker.all[0].dispatchEvent(new Event("error"));
    for (const failure of await Promise.all(asked))
      expect(classifyOpenError(failure)).toBe("not-loaded");
    expect(FakeWorker.all[0].terminate).toHaveBeenCalledOnce();
  });

  it("is started anew by the next open", async () => {
    const first = openDatabase().catch(() => {});
    FakeWorker.all[0].dispatchEvent(new Event("error"));
    await first;
    const second = openDatabase();
    expect(FakeWorker.all).toHaveLength(2);
    // Too late to matter.
    FakeWorker.all[0].dispatchEvent(new Event("error"));
    FakeWorker.all[1].answer();
    await second;
  });

  it("stays, with what it was asked, after an error once it has answered", async () => {
    const first = openDatabase();
    FakeWorker.all[0].answer();
    await first;
    const second = openDatabase();
    FakeWorker.all[0].dispatchEvent(new ErrorEvent("error", { message: "a slip" }));
    FakeWorker.all[0].answer();
    await second;
    expect(FakeWorker.all).toHaveLength(1);
  });
});
