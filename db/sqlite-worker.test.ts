/** The patched expo-sqlite worker itself, over an OPFS kept in memory. */
import path from "path";
import { build } from "esbuild";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

const WORKER = path.resolve(__dirname, "../node_modules/expo-sqlite/web/worker.ts");

const bytesOf = (view: ArrayBufferView) =>
  new Uint8Array(view.buffer, view.byteOffset, view.byteLength);

/** One directory of files, each open in one place at a time. */
class Opfs {
  readonly files = new Map<string, { bytes: Uint8Array; openIn: object | null }>();
  storageFor(worker: object) {
    const { files } = this;
    const file = (name: string) => ({
      kind: "file",
      createSyncAccessHandle: async () => {
        const entry = files.get(name)!;
        if (entry.openIn)
          throw new Error("NoModificationAllowedError: Access Handles cannot be created");
        entry.openIn = worker;
        return {
          read(into: ArrayBufferView, { at = 0 } = {}) {
            const part = entry.bytes.subarray(at, at + into.byteLength);
            bytesOf(into).set(part);
            return part.byteLength;
          },
          write(from: ArrayBufferView, { at = 0 } = {}) {
            if (entry.bytes.byteLength < at + from.byteLength) this.truncate(at + from.byteLength);
            entry.bytes.set(bytesOf(from), at);
            return from.byteLength;
          },
          truncate(size: number) {
            const bytes = new Uint8Array(size);
            bytes.set(entry.bytes.subarray(0, size));
            entry.bytes = bytes;
          },
          getSize: () => entry.bytes.byteLength,
          flush() {},
          close() {
            if (entry.openIn === worker) entry.openIn = null;
          },
        };
      },
    });
    const directory = {
      getDirectoryHandle: async () => directory,
      getFileHandle: async (name: string) => {
        if (!files.has(name)) files.set(name, { bytes: new Uint8Array(0), openIn: null });
        return file(name);
      },
      removeEntry: async (name: string) => void files.delete(name),
      async *[Symbol.asyncIterator]() {
        for (const name of [...files.keys()]) yield [name, file(name)];
      },
    };
    return { getDirectory: async () => directory };
  }

  openIn(worker: object): number {
    return [...this.files.values()].filter((entry) => entry.openIn === worker).length;
  }
}

let script: string;
let opfs: Opfs;

function startWorker() {
  const waiting = new Map<number, { resolve: (value: any) => void; reject: (e: Error) => void }>();
  let nextId = 1;
  const self: any = {
    location: { href: "https://jiten.test/" },
    postMessage({ id, result, error }: { id: number; result: unknown; error?: Error }) {
      const { resolve, reject } = waiting.get(id)!;
      if (error) reject(error);
      else resolve(result);
    },
  };
  new Function("self", "navigator", "importScripts", "process", script)(
    self,
    { storage: opfs.storageFor(self) },
    () => {},
    undefined,
  );
  const send = (type: string, data: object = {}): Promise<any> =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      waiting.set(id, { resolve, reject });
      self.onmessage({ data: { id, type, data, isSync: false } });
    });
  return {
    send,
    open: (nativeDatabaseId = 1) =>
      send("open", { nativeDatabaseId, databasePath: "user.db", options: {} }),
    exec: (source: string, nativeDatabaseId = 1) => send("exec", { nativeDatabaseId, source }),
    async count(where = "1") {
      const statement = { nativeDatabaseId: 1, nativeStatementId: 900 + nextId };
      await send("prepare", { ...statement, source: `SELECT count(*) FROM t WHERE ${where}` });
      await send("run", {
        ...statement,
        bindParams: {},
        bindBlobParams: {},
        shouldPassAsArray: true,
      });
      await send("reset", statement);
      const rows = await send("getAll", statement);
      await send("finalize", statement);
      return rows[0][0];
    },
    closeVfs: () => send("closeVFS"),
    handles: () => opfs.openIn(self),
  };
}

beforeAll(async () => {
  const result = await build({
    entryPoints: [WORKER],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    loader: { ".wasm": "dataurl" },
    define: { "import.meta.url": '"https://jiten.test/worker.js"' },
    logLevel: "error",
  });
  script = result.outputFiles[0].text;
});

beforeEach(() => {
  opfs = new Opfs();
});

describe("the patched SQLite worker", () => {
  it("opens once the other window has let go, after an open that failed", async () => {
    const a = startWorker();
    await a.open();
    await a.exec("CREATE TABLE t (x); INSERT INTO t VALUES (1)");
    const b = startWorker();
    await expect(b.open()).rejects.toThrow("Access Handles");
    await expect(b.open()).rejects.toThrow("Access Handles");

    await a.closeVfs();
    await b.open();
    expect(await b.count()).toBe(1);
  });

  it("keeps no handle of an open that failed half way", async () => {
    const a = startWorker();
    await a.open();
    await a.closeVfs();
    const files = [...opfs.files.values()];
    files.at(-1)!.openIn = a;

    const b = startWorker();
    await expect(b.open()).rejects.toThrow("Access Handles");
    expect(b.handles()).toBe(0);

    files.at(-1)!.openIn = null;
    await b.open();
    expect(b.handles()).toBe(files.length);
  });

  it("does not take the handles back for a late statement", async () => {
    const a = startWorker();
    await a.open();
    await a.exec("CREATE TABLE t (x)");
    await a.closeVfs();
    await expect(a.exec("INSERT INTO t VALUES (1)")).rejects.toThrow("Database not found");
    await expect(a.count()).rejects.toThrow("Database not found");
    expect(a.handles()).toBe(0);
    await a.closeVfs();
  });

  it("closes a database that was still opening when the handles were given up", async () => {
    const a = startWorker();
    await a.open();
    await a.exec("CREATE TABLE t (x); INSERT INTO t VALUES (1)");
    const image = await a.send("serialize", { nativeDatabaseId: 1, schemaName: "main" });
    await a.closeVfs();

    // The dictionary's copy in memory and the user's file, neither waited for.
    const copy = { nativeDatabaseId: 2, databasePath: ":memory:", options: {} };
    const opening = [a.send("open", { ...copy, serializedData: image }), a.open(3)];
    await a.closeVfs();
    await Promise.all(opening);
    expect(a.handles()).toBe(0);
    await expect(a.exec("SELECT * FROM t", 2)).rejects.toThrow("Database not found");
    await expect(a.exec("SELECT * FROM t", 3)).rejects.toThrow("Database not found");

    const b = startWorker();
    await b.open();
    expect(await b.count()).toBe(1);
  });

  it("rolls back a transaction that is cut off, even with a statement left open", async () => {
    const a = startWorker();
    await a.open();
    const row = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)";
    await a.exec("PRAGMA journal_mode = MEMORY; CREATE TABLE t (x, y)");
    await a.exec(`INSERT INTO t ${row} SELECT 'old', hex(zeroblob(200)) FROM n`);
    // More than the page cache holds, so part of it is in the file before the commit.
    await a.exec("PRAGMA cache_size = 5; BEGIN; UPDATE t SET x = 'new'");
    // As left by a query that the hand-over cut off between two of its messages.
    const query = { nativeDatabaseId: 1, nativeStatementId: 1 };
    await a.send("prepare", { ...query, source: "SELECT x FROM t" });
    await a.send("step", query);
    await a.closeVfs();

    const b = startWorker();
    await b.open();
    expect(await b.count("x = 'old'")).toBe(2000);
  });
});
