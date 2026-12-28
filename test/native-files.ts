/**
 * expo-file-system and expo-sqlite as they are on a phone, on real files in `device.root`.
 */
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import Database from "better-sqlite3";

export const device = {
  root: "",
  onWifi: true,
  /** What the server has, by the name of the file. */
  served: {} as Record<string, Buffer>,
  downloads: [] as string[],
  whileDownloading: async () => {},
  undeletable: "",
  open: [] as { name: string; options: string; db: unknown; raw: { close(): void } }[],
  alerts: [] as string[],
  reloads: 0,
};

const local = (uri: string) => fileURLToPath(uri);
export const fileSystem = {
  get documentDirectory() {
    return `${pathToFileURL(device.root).href}/`;
  },
  makeDirectoryAsync: async (uri: string) => void fs.mkdirSync(local(uri), { recursive: true }),
  getInfoAsync: async (uri: string) => ({ exists: fs.existsSync(local(uri)) }),
  // Unlinks, as both platforms do, so a file that is open goes too.
  deleteAsync: async (uri: string, { idempotent = false } = {}) => {
    if (device.undeletable && uri.endsWith(device.undeletable)) throw new Error("not deletable");
    fs.rmSync(local(uri), { force: idempotent });
  },
  moveAsync: async ({ from, to }: { from: string; to: string }) =>
    fs.renameSync(local(from), local(to)),
  createDownloadResumable: (url: string, uri: string) => ({
    async downloadAsync() {
      device.downloads.push(path.basename(url));
      await device.whileDownloading();
      fs.writeFileSync(local(uri), device.served[path.basename(url)]);
      return { status: 200 };
    },
  }),
};

const wrap = (raw: Database.Database) => ({
  execAsync: async (sql: string) => void raw.exec(sql),
  getFirstAsync: async (sql: string) => raw.prepare(sql).get() ?? null,
  closeAsync: async () => {
    device.open = device.open.filter((each) => each.raw !== raw);
    raw.close();
  },
});
/** As the native module: one connection for a path and its options, unless asked for another. */
export const sqlite = {
  openDatabaseAsync: async (name: string, options: { useNewConnection?: boolean } = {}) => {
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
