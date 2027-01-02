// The file system here fails as expo-file-system 19.0.21 does. Android writes to the
// target from the first response, so a dropped transfer leaves it truncated; iOS
// replaces it at the end. Both save whatever the server sent, an error page included.
import AsyncStorage from "@react-native-async-storage/async-storage";
import Database from "better-sqlite3";
import * as fs from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { Platform } from "react-native";
import { fileURLToPath, pathToFileURL } from "url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Reply =
  | { kind: "complete"; bytes: Buffer }
  | { kind: "http-error"; status: number; headers?: Record<string, string> }
  | { kind: "dropped"; bytes: Buffer };

const device = vi.hoisted(() => ({
  root: "",
  reply: undefined as unknown,
  whileDownloading: undefined as (() => void) | undefined,
  free: Infinity,
  closeFails: false,
  /** Of iOS, which has deleted the file there by then. */
  withinMove: undefined as ((to: string) => void) | undefined,
  beforeMove: undefined as (() => void | Promise<void>) | undefined,
}));

vi.mock("expo-file-system/legacy", () => {
  const local = (uri: string) => fileURLToPath(uri);

  class DownloadResumable {
    constructor(
      private url: string,
      private fileUri: string,
      private options: object,
      private onData?: (data: {
        totalBytesWritten: number;
        totalBytesExpectedToWrite: number;
      }) => void,
    ) {}

    async downloadAsync() {
      const reply = device.reply as Reply;
      const target = local(this.fileUri);
      const android = Platform.OS === "android";

      if (reply.kind === "dropped") {
        if (android) fs.writeFileSync(target, reply.bytes);
        throw new Error("unexpected end of stream");
      }

      const ok = reply.kind === "complete";
      const body = ok ? reply.bytes : Buffer.from("<html>Not Found</html>");
      if (android) fs.writeFileSync(target, body.subarray(0, body.length / 2));
      device.whileDownloading?.();
      this.onData?.({ totalBytesWritten: 1, totalBytesExpectedToWrite: 2 });
      if (!android) fs.rmSync(target, { force: true });
      fs.writeFileSync(target, body);
      return ok
        ? { status: 200, headers: {}, uri: this.fileUri }
        : { status: reply.status, headers: reply.headers ?? {}, uri: this.fileUri };
    }
  }

  return {
    EncodingType: { Base64: "base64" },
    getFreeDiskStorageAsync: async () => device.free,
    getInfoAsync: async (uri: string) => {
      const file = fs.statSync(local(uri), { throwIfNoEntry: false });
      return file ? { exists: true, size: file.size } : { exists: false };
    },
    readAsStringAsync: async (uri: string, { position = 0, length = 0 }) =>
      fs
        .readFileSync(local(uri))
        .subarray(position, position + length)
        .toString("base64"),
    get documentDirectory() {
      return `${pathToFileURL(device.root).href}/`;
    },
    makeDirectoryAsync: async (uri: string) => {
      fs.mkdirSync(local(uri), { recursive: true });
    },
    deleteAsync: async (uri: string, { idempotent = false } = {}) => {
      fs.rmSync(local(uri), { force: idempotent });
    },
    moveAsync: async ({ from, to }: { from: string; to: string }) => {
      await device.beforeMove?.();
      if (Platform.OS === "ios") fs.rmSync(local(to), { force: true });
      device.withinMove?.(local(to));
      fs.renameSync(local(from), local(to));
    },
    createDownloadResumable: (
      ...args: ConstructorParameters<typeof DownloadResumable>
    ): DownloadResumable => new DownloadResumable(...args),
  };
});

vi.mock("expo-sqlite", () => ({
  openDatabaseAsync: async (name: string) => {
    const db = new Database(path.join(device.root, "SQLite", name));
    return {
      execAsync: async (sql: string) => void db.exec(sql),
      getFirstAsync: async (sql: string) => db.prepare(sql).get() ?? null,
      closeAsync: async () => {
        db.close();
        if (device.closeFails) throw new Error("unable to close due to unfinalized statements");
      },
    };
  },
}));

import {
  downloadAudio,
  downloadDictionary,
  downloadExtendedDb,
  downloadFullDictionary,
  downloadUpdate,
  downloadStrokesDb,
  getStoredDictVersion,
  isDictFull,
  isDictReady,
  setDictFull,
  setLocalVersion,
  type DictManifest,
} from "./dict-download";
import { DICT_BASE_VERSION, DICT_VERSION } from "./dict-version";

const MANIFEST: DictManifest = {
  version: 23,
  url: "https://example.com/dictionary.db",
  sizeBytes: 1,
  audioUrl: "https://example.com/dictionary-audio.db",
};
const URL = "https://example.com/tier.db";

type OnProgress = (progress: number) => void;
const TIERS: [string, string, (onProgress?: OnProgress) => Promise<void>][] = [
  ["base", "dictionary.db", (onProgress) => downloadDictionary(MANIFEST, onProgress)],
  ["full", "dictionary-full.db", (onProgress) => downloadFullDictionary(MANIFEST, onProgress)],
  ["audio", "dictionary-audio.db", (onProgress) => downloadAudio(MANIFEST, onProgress)],
  ["strokes", "dictionary-strokes.db", (onProgress) => downloadStrokesDb(URL, 1, onProgress)],
  ["extended", "dictionary-extended.db", (onProgress) => downloadExtendedDb(URL, 1, onProgress)],
];

const sqliteDir = () => path.join(device.root, "SQLite");
const installed = (filename: string) => path.join(sqliteDir(), filename);
const setReply = (reply: Reply) => {
  device.reply = reply;
};

/** The bytes of a database in WAL mode, as the published ones are. */
function databaseBytes(label: string, rows = 200): Buffer {
  const file = path.join(device.root, `${label}.build.db`);
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.exec("CREATE TABLE word (id INTEGER PRIMARY KEY, label TEXT); CREATE TABLE entries (id)");
  const insert = db.prepare("INSERT INTO word (label) VALUES (?)");
  db.transaction(() => {
    for (let i = 0; i < rows; i++) insert.run(label);
  })();
  db.close();
  const bytes = fs.readFileSync(file);
  fs.rmSync(file);
  return bytes;
}

function readLabels(db: Database.Database): unknown[] {
  return db.prepare("SELECT DISTINCT label FROM word").pluck().all();
}

const originalOS = Platform.OS;

describe.each(["ios", "android"] as const)("installing a dictionary file on %s", (os) => {
  beforeEach(() => {
    device.root = fs.mkdtempSync(path.join(tmpdir(), "dict-install-"));
    device.whileDownloading = undefined;
    device.beforeMove = undefined;
    device.withinMove = undefined;
    device.free = Infinity;
    device.closeFails = false;
    fs.mkdirSync(sqliteDir());
    (Platform as { OS: string }).OS = os;
    (AsyncStorage as unknown as { _clear: () => void })._clear();
  });

  afterEach(() => {
    (Platform as { OS: string }).OS = originalOS;
    fs.rmSync(device.root, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  describe.each(TIERS)("%s", (_tier, filename, download) => {
    it("takes what arrived whole, also if it does not close after the check", async () => {
      device.closeFails = true;
      setReply({ kind: "complete", bytes: databaseBytes("new") });
      await download();
      expect(readLabels(new Database(installed(filename)))).toEqual(["new"]);
    });

    it.each<[string, () => Reply]>([
      ["the server answers with an error", () => ({ kind: "http-error", status: 404 })],
      [
        "the connection drops part-way",
        () => ({ kind: "dropped", bytes: databaseBytes("new").subarray(0, 5000) }),
      ],
      [
        "an error page comes as a success",
        () => ({ kind: "complete", bytes: Buffer.from("<html>Sign in</html>".repeat(20)) }),
      ],
      [
        "the file was cut off",
        () => ({ kind: "complete", bytes: databaseBytes("new").subarray(0, 5000) }),
      ],
    ])("keeps the working database when %s", async (_case, reply) => {
      const before = databaseBytes("old");
      fs.writeFileSync(installed(filename), before);
      setReply(reply());

      await expect(download()).rejects.toThrow();

      expect(fs.readFileSync(installed(filename)).equals(before)).toBe(true);
      expect(fs.readdirSync(sqliteDir())).toEqual([filename]);
      expect(await AsyncStorage.getItem("dict-db-version")).toBeNull();
      expect(await AsyncStorage.getItem("audio-db-version")).toBeNull();
    });

    it("leaves nothing that passes for an install when a first download fails", async () => {
      setReply({ kind: "http-error", status: 404 });
      await expect(download()).rejects.toThrow("status 404");
      expect(fs.readdirSync(sqliteDir())).toEqual([]);
    });

    describe("from a server that refuses", () => {
      const REFUSED: Reply = { kind: "http-error", status: 429, headers: { "Retry-After": "40" } };
      let asked: number[];

      beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const start = Date.now();
        asked = [];
        device.whileDownloading = () => void asked.push(Math.floor((Date.now() - start) / 1000));
      });
      afterEach(() => void vi.useRealTimers());

      it("asks again when it is told to, and installs what comes", async () => {
        const bytes = databaseBytes("new");
        setReply(REFUSED);
        const done = download();
        await vi.waitFor(() => expect(asked).toHaveLength(1));
        expect(fs.readdirSync(sqliteDir())).toEqual([]);
        setReply({ kind: "complete", bytes });
        await vi.advanceTimersByTimeAsync(40_000);
        await done;
        expect(asked).toEqual([0, 40]);
        expect(fs.readFileSync(installed(filename)).equals(bytes)).toBe(true);
      });

      it("gives up after the third time, says why and leaves nothing", async () => {
        setReply({ kind: "http-error", status: 503 });
        const done = expect(download()).rejects.toThrow(/too much to do/);
        await vi.advanceTimersByTimeAsync(60_000);
        await done;
        expect(asked).toEqual([0, 3, 11]);
        expect(fs.readdirSync(sqliteDir())).toEqual([]);
      });
    });

    it("replaces the database only once the new one has fully arrived", async () => {
      const before = databaseBytes("old");
      const after = databaseBytes("new");
      fs.writeFileSync(installed(filename), before);
      setReply({ kind: "complete", bytes: after });
      const seen: boolean[] = [];
      device.whileDownloading = () =>
        seen.push(fs.readFileSync(installed(filename)).equals(before));
      const onProgress = vi.fn();

      await download(onProgress);

      expect(seen).toEqual([true]);
      expect(onProgress).toHaveBeenCalledWith(0.5);
      expect(fs.readFileSync(installed(filename)).equals(after)).toBe(true);
      expect(fs.readdirSync(sqliteDir())).toEqual([filename]);
    });
  });

  it("brings a full dictionary up to date, as the mini one was", async () => {
    const file = path.join(device.root, "published.db");
    const published = new Database(file);
    published.exec(`
      CREATE TABLE dict_meta (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO dict_meta VALUES ('version', '${DICT_BASE_VERSION}');
      CREATE TABLE kanji_characters (literal TEXT, heisig_lesson INTEGER, heisig_index INTEGER, stroke_count INTEGER, jlpt_level INTEGER);
      CREATE TABLE entries (id INTEGER PRIMARY KEY, jlpt_level INTEGER);
    `);
    published.close();
    setReply({ kind: "complete", bytes: fs.readFileSync(file) });
    await downloadFullDictionary(MANIFEST);

    const full = new Database(installed("dictionary-full.db"));
    expect(full.prepare("SELECT value FROM dict_meta").pluck().get()).toBe(String(DICT_VERSION));
    full.close();
    expect(fs.readdirSync(sqliteDir())).toEqual(["dictionary-full.db"]);
  });

  it("keeps an installed dictionary of any version until there is another", async () => {
    const stored = async (version: number) => {
      await setLocalVersion(version);
      await setDictFull();
      fs.writeFileSync(installed("dictionary-full.db"), "a database");
      const ready = await isDictReady();
      const full = (await isDictFull()) && fs.existsSync(installed("dictionary-full.db"));
      return { ready, version: await getStoredDictVersion(), full };
    };
    const [base, now] = [DICT_BASE_VERSION, DICT_VERSION];
    expect(await stored(base)).toEqual({ ready: false, version: base, full: true });
    // A newer app was rolled back.
    expect(await stored(now + 1)).toEqual({ ready: true, version: now + 1, full: true });
    expect(await stored(now)).toEqual({ ready: true, version: now, full: true });
    expect(await stored(base - 1)).toEqual({ ready: false, version: base - 1, full: true });
  });

  it("does not count a full dictionary as installed before it is brought up to date", async () => {
    // The mark of one that was lost: an app killed before the migrations would go by it.
    await setDictFull();
    setReply({ kind: "complete", bytes: databaseBytes("new") });
    let wasFull = true;
    device.beforeMove = async () => {
      // Of the first move. The second one puts it in its place, and the question waits for that.
      device.beforeMove = undefined;
      wasFull = await isDictFull();
    };
    await downloadFullDictionary(MANIFEST);
    expect(wasFull).toBe(false);
    expect(fs.readdirSync(sqliteDir())).toEqual(["dictionary-full.db"]);
    expect(await isDictFull()).toBe(true);
  });

  it("does not keep the old full dictionary beside a new mini one", async () => {
    await setDictFull();
    fs.writeFileSync(installed("dictionary-full.db"), "old");
    setReply({ kind: "complete", bytes: databaseBytes("new") });
    await downloadDictionary({ ...MANIFEST, version: DICT_VERSION + 1 });
    expect(await isDictFull()).toBe(false);
    expect(fs.readdirSync(sqliteDir())).toEqual(["dictionary.db"]);
  });

  it("does not mistake what a killed app left behind for a download", async () => {
    const filename = "dictionary-extended.db";
    fs.writeFileSync(installed(`${filename}.download`), "half a database");
    setReply({ kind: "dropped", bytes: Buffer.from("again") });
    await expect(downloadExtendedDb(URL, 1)).rejects.toThrow("The download broke off");
    expect(fs.readdirSync(sqliteDir())).toEqual([]);

    fs.writeFileSync(installed(`${filename}.download`), "half a database");
    const after = databaseBytes("new");
    setReply({ kind: "complete", bytes: after });
    await downloadExtendedDb(URL, 1);
    expect(fs.readFileSync(installed(filename)).equals(after)).toBe(true);
    expect(fs.readdirSync(sqliteDir())).toEqual([filename]);
  });

  describe("a full dictionary in the place of an installed one", () => {
    /** As an app leaves it that was killed during the migrations: with a journal beside it. */
    const leaveCheckCutOff = () => {
      const live = path.join(device.root, "live.db");
      fs.writeFileSync(live, databaseBytes("bad"));
      const db = new Database(live);
      db.exec("UPDATE word SET label = 'half migrated'");
      for (const suffix of ["", "-wal", "-shm"])
        fs.copyFileSync(live + suffix, installed(`dictionary-full.db.download${suffix}`));
      db.close();
    };

    it("is removed if it does not open, and the next try fetches a new one", async () => {
      const before = databaseBytes("old");
      const after = databaseBytes("new");
      fs.writeFileSync(installed("dictionary-full.db"), before);
      let fetched = 0;
      device.whileDownloading = () => void fetched++;
      setReply({ kind: "complete", bytes: Buffer.from(after).fill(0xff, 4096) });
      await expect(downloadFullDictionary(MANIFEST)).rejects.toThrow(/arrived damaged/);
      expect(fs.readdirSync(sqliteDir())).toEqual(["dictionary-full.db"]);
      expect(fs.readFileSync(installed("dictionary-full.db")).equals(before)).toBe(true);

      setReply({ kind: "complete", bytes: after });
      await downloadFullDictionary(MANIFEST);
      expect(fetched).toBe(2);
      expect(fs.readFileSync(installed("dictionary-full.db")).equals(after)).toBe(true);
    });

    it("is put in its place at the next start if that was cut off", async () => {
      const after = databaseBytes("new");
      await setDictFull();
      fs.writeFileSync(installed("dictionary-full.db"), databaseBytes("old"));
      setReply({ kind: "complete", bytes: after });
      device.withinMove = (to) => {
        if (to.endsWith("dictionary-full.db")) throw new Error("killed");
      };
      await expect(downloadUpdate(MANIFEST)).rejects.toThrow("killed");
      expect(fs.readdirSync(sqliteDir())).toContain("dictionary-full.db.ready");
      device.withinMove = undefined;

      expect(await isDictFull()).toBe(true);
      expect(fs.readdirSync(sqliteDir())).toEqual(["dictionary-full.db"]);
      expect(fs.readFileSync(installed("dictionary-full.db")).equals(after)).toBe(true);
    });

    it("is fetched once if it is asked for again meanwhile, as by a page that was drawn anew", async () => {
      fs.writeFileSync(installed("dictionary-full.db"), databaseBytes("old"));
      const after = databaseBytes("new");
      setReply({ kind: "complete", bytes: after });
      let fetched = 0;
      let second: Promise<void> | undefined;
      device.whileDownloading = () => {
        fetched++;
        second ??= downloadUpdate(MANIFEST);
      };
      await downloadUpdate(MANIFEST);
      await second;
      expect([fetched, fs.readdirSync(sqliteDir())]).toEqual([1, ["dictionary-full.db"]]);
      expect(fs.readFileSync(installed("dictionary-full.db")).equals(after)).toBe(true);
      expect(await isDictFull()).toBe(true);
    });

    it("needs room beside the installed one, and is not fetched without", async () => {
      fs.writeFileSync(installed("dictionary-full.db"), databaseBytes("old"));
      let fetched = 0;
      device.whileDownloading = () => void fetched++;
      // What is free with the old one there. That it goes later does not count.
      device.free = 999;
      const full = { ...MANIFEST, sizeBytes: 1000 };
      await expect(downloadFullDictionary(full)).rejects.toThrow(/not enough room/);
      expect([fetched, fs.readdirSync(sqliteDir())]).toEqual([0, ["dictionary-full.db"]]);
    });

    it("lets no journal of a check that was cut off into the next one", async () => {
      leaveCheckCutOff();
      const seen: string[][] = [];
      device.whileDownloading = () => void seen.push(fs.readdirSync(sqliteDir()));
      setReply({ kind: "complete", bytes: databaseBytes("new") });
      await downloadFullDictionary(MANIFEST);
      expect(seen.flat().filter((file) => /-(wal|shm)$/.test(file))).toEqual([]);
      const db = new Database(installed("dictionary-full.db"));
      expect(readLabels(db)).toEqual(["new"]);
      db.close();
    });
  });

  /** SQLite replays a -wal it finds beside a database, whichever file wrote it. */
  it("does not let the replaced database's journal into the new one", async () => {
    const file = installed("dictionary.db");
    const live = path.join(device.root, "live.db");
    fs.writeFileSync(live, databaseBytes("old"));
    const migrated = new Database(live);
    migrated.exec("UPDATE word SET label = 'migrated'");
    // As a killed app leaves them: the change is in the -wal and nowhere else.
    for (const suffix of ["", "-wal", "-shm"]) fs.copyFileSync(live + suffix, file + suffix);
    migrated.close();
    expect(fs.statSync(`${file}-wal`).size).toBeGreaterThan(0);
    setReply({ kind: "complete", bytes: databaseBytes("new", 5000) });
    // An app killed after the move must not have left the journal for next time.
    let besideTheMove: string[] = [];
    device.beforeMove = () => {
      besideTheMove = fs.readdirSync(sqliteDir()).sort();
    };

    await downloadDictionary(MANIFEST);
    expect(besideTheMove).toEqual(["dictionary.db", "dictionary.db.ready"]);

    const db = new Database(file);
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(readLabels(db)).toEqual(["new"]);
    db.close();
  });

  it("leaves a connection that is still open reading the database it opened", async () => {
    const file = installed("dictionary-strokes.db");
    fs.writeFileSync(file, databaseBytes("old", 5000));
    const open = new Database(file);
    expect(readLabels(open)).toEqual(["old"]);
    setReply({ kind: "complete", bytes: databaseBytes("new", 5000) });

    await downloadStrokesDb(URL, 1);

    const fresh = new Database(file);
    expect(readLabels(fresh)).toEqual(["new"]);
    expect(readLabels(open)).toEqual(["old"]);
    expect(open.pragma("integrity_check", { simple: true })).toBe("ok");
    open.close();
    expect(readLabels(fresh)).toEqual(["new"]);
    fresh.close();
  });
});
