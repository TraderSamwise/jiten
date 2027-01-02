/**
 * The patched expo-sqlite worker itself, over an OPFS kept in memory. Every change to a
 * file can be recorded, to build the files again as a page that died there left them.
 */
import path from "path";
import { build } from "esbuild";

const WORKER = path.resolve(__dirname, "../node_modules/expo-sqlite/web/worker.ts");

const bytesOf = (view: ArrayBufferView) =>
  new Uint8Array(view.buffer, view.byteOffset, view.byteLength);

type Change =
  | { type: "write"; file: string; at: number; data: Uint8Array }
  | { type: "truncate"; file: string; size: number }
  | { type: "flush"; file: string };

function resized(bytes: Uint8Array, size: number) {
  const copy = new Uint8Array(size);
  copy.set(bytes.subarray(0, size));
  return copy;
}

/** One directory of files, each open in one place at a time. */
export class Opfs {
  readonly openIn = new Map<string, object>();
  /** What the browser lets all the files take together. */
  quota = Infinity;
  /** While set, every change is added to it. */
  changes: Change[] | null = null;
  onChange: (() => void) | null = null;
  onRead: (() => void) | null = null;

  constructor(readonly files = new Map<string, Uint8Array>()) {}

  copy() {
    return new Opfs(new Map([...this.files].map(([name, bytes]) => [name, bytes.slice()])));
  }

  used() {
    return [...this.files.values()].reduce((sum, bytes) => sum + bytes.length, 0);
  }

  /** The databases and journals in the files, by the name that expo-sqlite puts in each. */
  names() {
    const heads = [...this.files.values()].map((bytes) => bytes.subarray(0, 512));
    return heads.map((head) => new TextDecoder().decode(head).split("\0")[0]).filter(Boolean);
  }

  apply(change: Change) {
    const bytes = this.files.get(change.file)!;
    if (change.type === "truncate") this.files.set(change.file, resized(bytes, change.size));
    if (change.type !== "write") return;
    const end = change.at + change.data.length;
    const file = end > bytes.length ? resized(bytes, end) : bytes;
    file.set(change.data, change.at);
    this.files.set(change.file, file);
  }

  private change(change: Change) {
    const bytes = this.files.get(change.file)!;
    if (change.type === "write") {
      const grows = Math.max(0, change.at + change.data.length - bytes.length);
      if (grows > 0 && this.used() + grows > this.quota)
        throw new DOMException("No space available for this operation", "QuotaExceededError");
    }
    this.apply(change);
    this.onChange?.();
    this.changes?.push(change.type === "write" ? { ...change, data: change.data.slice() } : change);
  }

  storageFor(worker: object) {
    const { files, openIn } = this;
    const handle = (file: string) => ({
      kind: "file",
      createSyncAccessHandle: async () => {
        if (openIn.has(file))
          throw new Error("NoModificationAllowedError: Access Handles cannot be created");
        openIn.set(file, worker);
        return {
          read: (into: ArrayBufferView, { at = 0 } = {}) => {
            this.onRead?.();
            const part = files.get(file)!.subarray(at, at + into.byteLength);
            bytesOf(into).set(part);
            return part.length;
          },
          write: (from: ArrayBufferView, { at = 0 } = {}) => {
            this.change({ type: "write", file, at, data: bytesOf(from) });
            return from.byteLength;
          },
          truncate: (size: number) => this.change({ type: "truncate", file, size }),
          getSize: () => files.get(file)!.length,
          flush: () => this.change({ type: "flush", file }),
          close() {
            if (openIn.get(file) === worker) openIn.delete(file);
          },
        };
      },
    });
    const directory = {
      getDirectoryHandle: async () => directory,
      getFileHandle: async (name: string) => {
        if (!files.has(name)) files.set(name, new Uint8Array(0));
        return handle(name);
      },
      removeEntry: async (name: string) => void files.delete(name),
      async *[Symbol.asyncIterator]() {
        for (const name of [...files.keys()]) yield [name, handle(name)];
      },
    };
    return { getDirectory: async () => directory };
  }
}

let script: Promise<string> | null = null;

const compile = () =>
  (script ??= build({
    entryPoints: [WORKER],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    loader: { ".wasm": "dataurl" },
    define: { "import.meta.url": '"https://jiten.test/worker.js"' },
    logLevel: "error",
  }).then((result) => result.outputFiles[0].text));

export async function startWorker(opfs: Opfs) {
  const waiting = new Map<number, { resolve: (value: any) => void; reject: (e: Error) => void }>();
  let nextId = 1;
  const self: any = {
    location: { href: "https://jiten.test/" },
    postMessage({ id, result, error }: { id: number; result: unknown; error?: Error }) {
      const { resolve, reject } = waiting.get(id)!;
      waiting.delete(id);
      if (error) reject(error);
      else resolve(result);
    },
  };
  const quiet = { log() {}, debug() {}, info() {}, warn() {}, error() {} };
  new Function("self", "navigator", "importScripts", "process", "console", await compile())(
    self,
    { storage: opfs.storageFor(self) },
    () => {},
    undefined,
    quiet,
  );
  const send = (type: string, data: object = {}): Promise<any> =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      waiting.set(id, { resolve, reject });
      self.onmessage({ data: { id, type, data, isSync: false } });
    });

  /** The messages that expo-sqlite's client sends for one statement. */
  const statement = async <T>(source: string, params: unknown[], rows: boolean): Promise<T> => {
    const ids = { nativeDatabaseId: 1, nativeStatementId: 900 + nextId };
    await send("prepare", { ...ids, source });
    try {
      const { firstRowValues, ...changed } = await send("run", {
        ...ids,
        bindParams: Object.fromEntries(params.map((value, i) => [i, value])),
        bindBlobParams: {},
        shouldPassAsArray: true,
      });
      if (!rows) return changed;
      if (firstRowValues.length === 0) return [] as T;
      const names: string[] = await send("getColumnNames", ids);
      const all: unknown[][] = [firstRowValues, ...(await send("getAll", ids))];
      return all.map((row) => Object.fromEntries(names.map((name, i) => [name, row[i]]))) as T;
    } finally {
      await send("finalize", ids);
    }
  };
  const getAll = <T>(source: string, params: unknown[] = []) =>
    statement<T[]>(source, params, true);
  return {
    send,
    open: () => send("open", { nativeDatabaseId: 1, databasePath: "user.db", options: {} }),
    closeVfs: () => send("closeVFS"),
    handles: () => [...opfs.openIn.values()].filter((worker) => worker === self).length,
    execAsync: (source: string): Promise<void> => send("exec", { nativeDatabaseId: 1, source }),
    getAllAsync: getAll,
    getFirstAsync: async <T>(source: string, params?: unknown[]) =>
      (await getAll<T>(source, params))[0] ?? null,
    runAsync: (source: string, params: unknown[] = []) =>
      statement<{ changes: number; lastInsertRowId: number }>(source, params, false),
  };
}

export type SqliteWorker = Awaited<ReturnType<typeof startWorker>>;
