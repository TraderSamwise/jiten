/**
 * expo-file-system and expo-sqlite as they are on a phone, on real files in `device.root`.
 * `__mocks__/` at the root has them for `vi.mock()`.
 */
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import Database from "better-sqlite3";

let root = "";
/** Of the file system. An import of it sees each new value. */
export let documentDirectory = "";

export const device = {
  get root() {
    return root;
  },
  set root(folder) {
    root = folder;
    documentDirectory = `${pathToFileURL(folder).href}/`;
  },
  onWifi: true,
  /** Until then nobody can say whether it is. */
  askedForNetwork: Promise.resolve(),
  /** The bytes that still fit on it. */
  free: Infinity,
  /** What the server has, by the name of the file. */
  served: {} as Record<string, Buffer>,
  downloads: [] as string[],
  /** The status of its next answers, before it gives what it has. */
  refusals: [] as number[],
  whileDownloading: async () => {},
  undeletable: "",
  open: [] as { name: string; options: string; db: unknown; raw: { close(): void } }[],
  alerts: [] as string[],
  reloads: 0,
};

const local = (uri: string) => fileURLToPath(uri);
export const fileSystem = {
  EncodingType: { Base64: "base64" },
  makeDirectoryAsync: async (uri: string) => void fs.mkdirSync(local(uri), { recursive: true }),
  getInfoAsync: async (uri: string) => {
    const file = fs.statSync(local(uri), { throwIfNoEntry: false });
    return file ? { exists: true, size: file.size } : { exists: false };
  },
  readAsStringAsync: async (uri: string, { position = 0, length = 0 }) =>
    fs
      .readFileSync(local(uri))
      .subarray(position, position + length)
      .toString("base64"),
  getFreeDiskStorageAsync: async () => device.free,
  // Unlinks, as both platforms do, so a file that is open goes too.
  deleteAsync: async (uri: string, { idempotent = false } = {}) => {
    if (device.undeletable && uri.endsWith(device.undeletable)) throw new Error("not deletable");
    fs.rmSync(local(uri), { force: idempotent });
  },
  moveAsync: async ({ from, to }: { from: string; to: string }) =>
    fs.renameSync(local(from), local(to)),
  createDownloadResumable: (url: string, uri: string) => {
    let pause = () => {};
    const paused = new Promise<null>((resolve) => (pause = () => resolve(null)));
    const download = async () => {
      const bytes = device.served[path.basename(url)];
      device.downloads.push(path.basename(url));
      await device.whileDownloading();
      const status = device.refusals.shift();
      if (status) {
        fs.writeFileSync(local(uri), "<html>Too many requests</html>");
        return { status, headers: { "Retry-After": "300" } };
      }
      if (bytes.length > device.free) throw new Error("write failed: ENOSPC");
      fs.writeFileSync(local(uri), bytes);
      return { status: 200 };
    };
    return {
      downloadAsync: () => Promise.race([paused, download()]),
      savable: () => ({ url, fileUri: uri, options: {} }),
      pauseAsync: async () => pause(),
    };
  },
};

const wrap = (raw: Database.Database) => ({
  execAsync: async (sql: string) => void raw.exec(sql),
  getFirstAsync: async (sql: string, params: unknown[] = []) =>
    raw.prepare(sql).get(...params) ?? null,
  getAllAsync: async (sql: string) => raw.prepare(sql).all(),
  closeAsync: async () => {
    device.open = device.open.filter((each) => each.raw !== raw);
    raw.close();
  },
});
interface OpenOptions {
  useNewConnection?: boolean;
  finalizeUnusedStatementsBeforeClosing?: boolean;
}
/** As the native module: one connection for a path and its options, unless asked for another. */
export const sqlite = {
  openDatabaseAsync: async (name: string, options: OpenOptions = {}) => {
    // With full-text search in it, the native module would crash the app at the close.
    if (name.startsWith("dictionary") && options.finalizeUnusedStatementsBeforeClosing !== false)
      throw new Error(`${name} is opened in a way that crashes as it closes`);
    const key = JSON.stringify(options);
    const same = device.open.find((each) => each.name === name && each.options === key);
    if (same && !options.useNewConnection) return same.db;
    const raw = new Database(path.join(device.root, "SQLite", name));
    const db = wrap(raw);
    device.open.push({ name, options: key, db, raw });
    return db;
  },
  deleteDatabaseAsync: async (name: string) => {
    if (device.open.some((each) => each.name === name))
      throw new Error(`Unable to delete database '${name}' that is currently open`);
    fs.rmSync(path.join(device.root, "SQLite", name));
  },
  deserializeDatabaseAsync: async (bytes: Uint8Array) => wrap(new Database(Buffer.from(bytes))),
};
