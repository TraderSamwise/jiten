/**
 * The patched expo-sqlite worker over a recorded OPFS, to cut a write off at any
 * point: every change to a file is logged, and the files as they were after any
 * number of changes can be built again.
 */
import path from "path";
import fs from "fs";
import { build } from "esbuild";
import type { WrappedUserDb } from "@/db/user-db";

const WORKER = path.resolve(__dirname, "../node_modules/expo-sqlite/web/worker.ts");

const bytesOf = (view: ArrayBufferView) =>
  new Uint8Array(view.buffer, view.byteOffset, view.byteLength);

export type Op =
  | { t: "write"; f: string; at: number; data: Uint8Array }
  | { t: "truncate"; f: string; size: number }
  | { t: "flush"; f: string }
  | { t: "create"; f: string };

export class Bytes {
  size = 0;
  private buf = new Uint8Array(8192);
  private grow(size: number) {
    if (size <= this.buf.length) return;
    const next = new Uint8Array(Math.max(size, this.buf.length * 2));
    next.set(this.buf.subarray(0, this.size));
    this.buf = next;
  }
  write(data: Uint8Array, at: number) {
    this.grow(at + data.length);
    if (at > this.size) this.buf.fill(0, this.size, at);
    this.buf.set(data, at);
    this.size = Math.max(this.size, at + data.length);
  }
  truncate(size: number) {
    this.grow(size);
    if (size > this.size) this.buf.fill(0, this.size, size);
    this.size = size;
  }
  view() {
    return this.buf.subarray(0, this.size);
  }
  copy() {
    const copy = new Bytes();
    copy.write(this.view(), 0);
    return copy;
  }
}

export type Files = Map<string, Bytes>;
export const copyFiles = (files: Files): Files =>
  new Map([...files].map(([name, bytes]) => [name, bytes.copy()]));

export function apply(files: Files, op: Op, part = Infinity) {
  let file = files.get(op.f);
  if (!file) files.set(op.f, (file = new Bytes()));
  if (op.t === "write") file.write(op.data.subarray(0, part), op.at);
  else if (op.t === "truncate") file.truncate(op.size);
}

const none = () => ({ write: 0, truncate: 0, flush: 0, create: 0, bytes: 0 });

/** What one file is kept in: memory, or a real file with a real flush. */
interface Kept {
  read(into: Uint8Array, at: number): number;
  write(data: Uint8Array, at: number): void;
  truncate(size: number): void;
  size(): number;
  flush(): void;
  close(): void;
}

export interface OnDisk {
  path: string;
  flush: (fd: number) => void;
}

export class Storage {
  ops: Op[] = [];
  recording = false;
  counts = none();
  onWrite: (() => void) | null = null;
  onChange: (() => void) | null = null;
  private openIn = new Map<string, object>();

  constructor(
    readonly files: Files = new Map(),
    private disk?: OnDisk,
  ) {}

  resetCounts() {
    this.counts = none();
  }

  handles() {
    return this.openIn.size;
  }

  private log(op: Op) {
    this.counts[op.t] += 1;
    this.onChange?.();
    if (op.t === "write") this.counts.bytes += op.data.length;
    if (op.t === "write") this.onWrite?.();
    if (this.recording) this.ops.push(op.t === "write" ? { ...op, data: op.data.slice() } : op);
  }

  private keep(name: string): Kept {
    if (!this.disk) {
      const bytes = this.files.get(name)!;
      return {
        read(into, at) {
          const part = bytes.view().subarray(at, at + into.length);
          into.set(part);
          return part.length;
        },
        write: (data, at) => bytes.write(data, at),
        truncate: (size) => bytes.truncate(size),
        size: () => bytes.size,
        flush() {},
        close() {},
      };
    }
    const { flush } = this.disk;
    const flags = fs.constants.O_RDWR | fs.constants.O_CREAT;
    const fd = fs.openSync(path.join(this.disk.path, name), flags);
    return {
      read: (into, at) => fs.readSync(fd, into, 0, into.length, at),
      write: (data, at) => void fs.writeSync(fd, data, 0, data.length, at),
      truncate: (size) => fs.ftruncateSync(fd, size),
      size: () => fs.fstatSync(fd).size,
      flush: () => flush(fd),
      close: () => fs.closeSync(fd),
    };
  }

  forWorker(worker: object) {
    const { files, openIn } = this;
    const file = (f: string) => ({
      kind: "file",
      createSyncAccessHandle: async () => {
        if (openIn.has(f)) throw new Error("NoModificationAllowedError: Access Handles");
        openIn.set(f, worker);
        const kept = this.keep(f);
        return {
          read: (into: ArrayBufferView, { at = 0 } = {}) => kept.read(bytesOf(into), at),
          write: (from: ArrayBufferView, { at = 0 } = {}) => {
            const data = bytesOf(from);
            this.log({ t: "write", f, at, data });
            kept.write(data, at);
            return data.length;
          },
          truncate: (size: number) => {
            this.log({ t: "truncate", f, size });
            kept.truncate(size);
          },
          getSize: () => kept.size(),
          flush: () => {
            this.log({ t: "flush", f });
            kept.flush();
          },
          close: () => {
            if (openIn.get(f) !== worker) return;
            openIn.delete(f);
            kept.close();
          },
        };
      },
    });
    const directory = {
      getDirectoryHandle: async () => directory,
      getFileHandle: async (f: string) => {
        if (!files.has(f)) {
          this.log({ t: "create", f });
          files.set(f, new Bytes());
        }
        return file(f);
      },
      async *[Symbol.asyncIterator]() {
        for (const f of [...files.keys()]) yield [f, file(f)];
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

/** The app's pragmas on opening. `journal` is a mode, with any of +EXCLUSIVE and +NORMAL. */
export const pragmas = (journal: string) => {
  const [mode, ...more] = journal.split("+");
  return [
    ...(more.includes("EXCLUSIVE") ? ["PRAGMA locking_mode = EXCLUSIVE"] : []),
    `PRAGMA journal_mode = ${mode}`,
    ...(more.includes("NORMAL") ? ["PRAGMA synchronous = NORMAL"] : []),
    "PRAGMA temp_store = MEMORY",
    "PRAGMA foreign_keys = ON",
  ];
};

export async function startWorker(storage: Storage) {
  const source = await compile();
  const waiting = new Map<number, { resolve: (value: any) => void; reject: (e: Error) => void }>();
  let nextId = 1;
  const self: any = {
    location: { href: "https://jiten.test/" },
    postMessage({ id, result, error }: any) {
      const { resolve, reject } = waiting.get(id)!;
      waiting.delete(id);
      if (error) reject(error);
      else resolve(result);
    },
  };
  const quiet = { warn() {}, error() {}, log() {} };
  new Function("self", "navigator", "importScripts", "process", "console", source)(
    self,
    { storage: storage.forWorker(self) },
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

  let nextStatement = 1;
  let inTransaction = false;
  let onCommit: (() => void) | null = null;
  /** The messages that expo-sqlite's client sends for one statement. */
  const statement = async (sql: string, params: any[], rows: boolean) => {
    const ids = { nativeDatabaseId: 1, nativeStatementId: nextStatement++ };
    await send("prepare", { ...ids, source: sql });
    try {
      const { firstRowValues, ...result } = await send("run", {
        ...ids,
        bindParams: Object.fromEntries(params.map((value, i) => [i, value])),
        bindBlobParams: {},
        shouldPassAsArray: true,
      });
      if (!rows) return result;
      if (firstRowValues.length === 0) return [];
      const names: string[] = await send("getColumnNames", ids);
      const all = [firstRowValues, ...(await send("getAll", ids))];
      return all.map((row: any[]) => Object.fromEntries(names.map((name, i) => [name, row[i]])));
    } finally {
      await send("finalize", ids).catch(() => {});
      if (/^\s*BEGIN/i.test(sql)) inTransaction = true;
      if (/^\s*(COMMIT|ROLLBACK)/i.test(sql)) inTransaction = false;
      if (!inTransaction) onCommit?.();
    }
  };
  const db: WrappedUserDb = {
    getAllAsync: <T>(sql: string, params: any[] = []) =>
      statement(sql, params, true) as Promise<T[]>,
    getFirstAsync: async <T>(sql: string, params: any[] = []) =>
      ((await statement(sql, params, true)) as T[])[0] ?? null,
    runAsync: (sql: string, params: any[] = []) => statement(sql, params, false),
    sync: () => {},
  };
  const exec = (source: string) => send("exec", { nativeDatabaseId: 1, source });
  return {
    db,
    send,
    exec,
    open: async (journal: string) => {
      await send("open", { nativeDatabaseId: 1, databasePath: "user.db", options: {} });
      for (const pragma of pragmas(journal)) await exec(pragma);
    },
    closeVfs: () => send("closeVFS"),
    /** Called after each statement that leaves no transaction open. */
    onCommit: (callback: () => void) => void (onCommit = callback),
  };
}
