/** The files that the user gets, as both platforms write them. */
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@/test/test-db";
import { saveBackupFile } from "./backup-file";
import { attemptBackup, importBackup } from "./data-backup";
import { saveAndShareFile as saveOnPhone } from "./file-transfer.native";
import { saveAndShareFile as saveInBrowser } from "./file-transfer.web";
import { jsonPieces, PIECE_LENGTH } from "./json-pieces";

const phone = vi.hoisted(() => ({
  cache: "",
  free: Infinity,
  os: "ios",
  action: "sharedAction",
  shareError: null as object | null,
  isReadOnly: false,
  shared: [] as string[],
  share: (_uri: string) => {},
}));

vi.mock("expo-file-system", async () => {
  const [files, paths, urls] = [
    await import("node:fs"),
    await import("node:path"),
    await import("node:url"),
  ];
  class File {
    at: string;
    constructor(directory: string, name: string) {
      this.at = paths.join(directory, name);
    }
    get uri() {
      return urls.pathToFileURL(this.at).href;
    }
    get exists() {
      return files.existsSync(this.at);
    }
    get size() {
      return files.statSync(this.at).size;
    }
    create({ overwrite }: { overwrite: boolean }) {
      // As on iOS, which does not say so.
      if (phone.isReadOnly) return;
      files.writeFileSync(this.at, "", { flag: overwrite ? "w" : "wx" });
    }
    open() {
      const handle = files.openSync(this.at, "r+");
      return {
        writeBytes: (bytes: Uint8Array) => {
          phone.free -= bytes.length;
          if (phone.free < 0) throw new Error("No space left on device");
          files.writeSync(handle, bytes);
        },
        close: () => files.closeSync(handle),
      };
    }
    delete() {
      files.rmSync(this.at);
    }
    move(to: File) {
      if (to.exists) throw new Error("The destination exists");
      files.renameSync(this.at, to.at);
      this.at = to.at;
    }
  }
  return {
    File,
    Paths: {
      get cache() {
        return phone.cache;
      },
    },
  };
});
vi.mock("expo-sharing", () => ({ shareAsync: async (uri: string) => phone.share(uri) }));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return phone.os;
    },
  },
  Share: {
    dismissedAction: "dismissedAction",
    share: async ({ url }: { url: string }) => {
      if (phone.shareError) throw phone.shareError;
      phone.share(url);
      return { action: phone.action };
    },
  },
}));

beforeEach(() => {
  phone.cache = fs.mkdtempSync(path.join(tmpdir(), "jiten-cache-"));
  Object.assign(phone, { free: Infinity, os: "ios", action: "sharedAction", shared: [] });
  Object.assign(phone, { shareError: null, isReadOnly: false });
  phone.share = (uri) => void phone.shared.push(fs.readFileSync(fileURLToPath(uri), "utf8"));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fs.rmSync(phone.cache, { recursive: true });
});

/** A browser in which a click on a link downloads it. */
function browser() {
  const downloads: { name: string; blob: Blob }[] = [];
  let blob: Blob;
  const link = {
    download: "",
    click: () => void downloads.push({ name: link.download, blob }),
  };
  vi.stubGlobal("document", {
    createElement: () => link,
    body: { appendChild() {}, removeChild() {} },
  });
  vi.spyOn(URL, "createObjectURL").mockImplementation((of) => ((blob = of as Blob), "blob:"));
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  return downloads;
}

describe("JSON in pieces", () => {
  it.each([
    [{}],
    [{ a: [], b: {}, c: null, d: '"漢字\n\ud800' }],
    [
      {
        skipped: undefined,
        tables: { lists: [{ id: 1, x: undefined }, null, undefined, [1, [2]]] },
      },
    ],
    [{ list: { faces: ["kanji"] }, history: { cards: [{ logs: [{ n: 1 }, { n: 2 }] }] }, last: 0 }],
  ])("is what JSON.stringify makes (%#)", (value) => {
    expect([...jsonPieces(value)].join("")).toBe(JSON.stringify(value));
  });

  it("never holds much more than one piece and one item", () => {
    const item = "x".repeat(1000);
    const value = { tables: { rows: Array.from({ length: 5000 }, () => item) } };
    const pieces = [...jsonPieces(value)];
    expect(Math.max(...pieces.map((piece) => piece.length))).toBeLessThan(PIECE_LENGTH + 2000);
    expect(pieces.join("")).toBe(JSON.stringify(value));
  });
});

describe("a backup file", () => {
  it("holds everything, and restores as the indented ones of older versions do", async () => {
    const [old, fromNew, fromOld] = [createTestDb(), createTestDb(), createTestDb()];
    await old.runAsync(
      `INSERT INTO books (id, title, raw_content, created_at, updated_at)
       VALUES ('b', '本', '一行目\n「二行目」', '2026-01-01', '2026-01-01')`,
    );
    const backup = await attemptBackup(old);
    const downloads = browser();
    await saveBackupFile(backup);
    expect(downloads).toHaveLength(1);
    expect(downloads[0].name).toMatch(/^jiten-backup-\d{4}-\d\d-\d\d\.json$/);
    const file = await downloads[0].blob.text();
    const { exportedAt, ...rest } = JSON.parse(file);
    expect(Date.parse(exportedAt)).not.toBeNaN();
    expect(rest).toEqual({ version: 1, ...backup });

    await importBackup(fromNew, file);
    await importBackup(fromOld, JSON.stringify({ version: 1, exportedAt, ...backup }, null, 2));
    const { tables } = await attemptBackup(fromNew);
    expect(tables).toEqual(backup.tables);
    expect((await attemptBackup(fromOld)).tables).toEqual(tables);
    for (const db of [old, fromNew, fromOld]) db.close();
  });
});

const failing = function* () {
  yield "[1,";
  throw new Error("out of memory");
};

describe("in a browser", () => {
  it("downloads nothing if a piece could not be made", async () => {
    const downloads = browser();
    await expect(saveInBrowser("a.json", failing(), "application/json")).rejects.toThrow("memory");
    expect(downloads).toEqual([]);
  });

  it("downloads nothing if the browser has no room for the pieces", async () => {
    const downloads = browser();
    vi.spyOn(Blob.prototype, "arrayBuffer").mockRejectedValue(new Error("could not be read"));
    await expect(saveInBrowser("a.json", ["[1]"], "application/json")).rejects.toThrow("read");
    expect(downloads).toEqual([]);
  });
});

describe("on a phone", () => {
  const inCache = () => fs.readdirSync(phone.cache);

  it.each(["ios", "android"])("shares the whole file, also a second time (%s)", async (os) => {
    phone.os = os;
    await saveOnPhone("a.json", ["[1,", "2]"], "application/json");
    await saveOnPhone("a.json", ['["漢', '字"]'], "application/json");
    expect(phone.shared).toEqual(["[1,2]", '["漢字"]']);
    expect(inCache()).toEqual(["a.json"]);
  });

  it("leaves nothing behind when the phone is full, and shares nothing", async () => {
    await saveOnPhone("a.json", ["[1]"], "application/json");
    phone.free = 5;
    const saving = saveOnPhone("a.json", ["[1,", "2,3,4,5]"], "application/json");
    await expect(saving).rejects.toThrow("No space");
    expect(phone.shared).toEqual(["[1]"]);
    expect(inCache()).toEqual([]);
  });

  it("leaves nothing behind when a piece could not be made", async () => {
    await expect(saveOnPhone("a.json", failing(), "application/json")).rejects.toThrow("memory");
    expect(inCache()).toEqual([]);
  });

  it("gives a file its name only when it is complete", async () => {
    const seen: string[][] = [];
    const pieces = function* () {
      yield "[";
      seen.push(inCache());
      yield "]";
    };
    await saveOnPhone("a.json", pieces(), "application/json");
    expect(seen).toEqual([["unfinished-export"]]);
  });

  it("says why, if the file cannot be made or shared", async () => {
    phone.isReadOnly = true;
    const saving = () => saveOnPhone("a.json", ["[]"], "application/json");
    await expect(saving()).rejects.toThrow("no such file or directory, open");
    phone.isReadOnly = false;
    // React Native rejects with the native error as a plain object.
    phone.shareError = { code: "ECOCOA", message: "The app could not take the file." };
    const err = await saving().catch((reason: unknown) => reason);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("The app could not take the file.");
  });

  it("says so when the user closes the share sheet", async () => {
    phone.action = "dismissedAction";
    await expect(saveOnPhone("a.json", ["[]"], "application/json")).rejects.toThrow("cancelled");
  });
});
