/**
 * Several browser windows on one origin, each running the shipping database
 * providers in its own jsdom. The page, its timers and its modules are real and
 * separate; the SQLite worker, OPFS and IndexedDB are modelled below. Given an `Opfs`,
 * the user database runs in the patched worker itself instead, a window at a time.
 */
import path from "path";
import { Script } from "vm";
import Database from "better-sqlite3";
import { build, type Plugin } from "esbuild";
import { JSDOM, VirtualConsole } from "jsdom";
import { DICT_VERSION } from "@/db/dict-version";
import type { WrappedUserDb } from "@/db/user-db";
import { startWorker, type Opfs, type SqliteWorker } from "./sqlite-worker";

const ROOT = path.resolve(__dirname, "..");
const LOCKED =
  "NoModificationAllowedError: Access Handles cannot be created if there is another open Access Handle";
/** One message to the SQLite worker and back. */
const MESSAGE_MS = 1;
const INDEXED_DB_MS = 40;
/** What the modelled file of the dictionary is filled with. */
const DICTIONARY = 100;

const ENTRY = `
import React, { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { DatabaseProvider } from "@/db/provider";
import { DictDownloadGate } from "@/components/DictDownloadGate";
import { DictUpdateOffer } from "@/components/DictUpdateOffer";
import { GlobalErrorHandler } from "@/components/GlobalErrorHandler";
import { setRecoverySignedIn } from "@/components/DbRecoveryScreen";
import { UserDatabaseProvider, useUserDb } from "@/db/user-provider";
import { noteUserDbError } from "@/db/db-errors";
import { getUserDrizzle } from "@/db/drizzle";
import { deleteList } from "@/lib/delete-list";
import { createJitenReaderBookSource } from "@/app/(tabs)/reader/book-source";
import { markForReview } from "@/lib/review-marks";

window.app.setSignedIn = setRecoverySignedIn;
window.app.failUserDb = (message) => {
  const reason = new Error(message);
  noteUserDbError(reason);
  window.onunhandledrejection({ reason });
};
window.app.deleteList = (db) => deleteList(db, "x");
window.app.chooseLetterSize = (db) =>
  createJitenReaderBookSource(db, () => {}).savePreferences({ bookId: "x", fontSize: 30 });
window.app.markForReview = (db) => markForReview(getUserDrizzle(db), 1, null, null, 4);

function App() {
  const userDb = useUserDb();
  useEffect(() => {
    window.app.userDb = userDb;
    return () => {
      window.app.userDb = null;
      if (userDb) window.app.onLeave?.(userDb);
    };
  }, [userDb]);
  return <div>App<DictUpdateOffer /></div>;
}

createRoot(document.getElementById("root")).render(
  <GlobalErrorHandler>
    <DatabaseProvider>
      <DictDownloadGate>
        <UserDatabaseProvider userId="local"><App /></UserDatabaseProvider>
      </DictDownloadGate>
    </DatabaseProvider>
  </GlobalErrorHandler>,
);
`;

const STUBS: Record<string, string> = {
  "expo-sqlite": `
    export const openDatabaseAsync = (name) => window.host.sqlite.open(name);
    export const deleteDatabaseAsync = (name) => window.host.sqlite.delete(name);
    export const deserializeDatabaseAsync = (bytes) => window.host.sqlite.open(":memory:", bytes);
    globalThis.__expoSqliteCloseVFS = () => window.host.sqlite.closeVfs();`,
  "react-native": `
    import React from "react";
    const box = ({ children }) => <div>{children}</div>;
    export const View = box, ScrollView = box, Text = box;
    export const Pressable = ({ children, onPress }) => <button onClick={onPress}>{children}</button>;
    export const ActivityIndicator = () => null;
    export const StyleSheet = { create: (styles) => styles };
    export const Platform = { OS: "web" };
    export const AppState = { currentState: "active", addEventListener: () => ({ remove() {} }) };`,
  "@react-native-async-storage/async-storage": `
    const { stored } = window.host;
    export default {
      getItem: async (key) => stored.get(key) ?? null,
      setItem: async (key, value) => void stored.set(key, value),
      removeItem: async (key) => void stored.delete(key),
    };`,
  "@/lib/env": `export const env = { DICT_MANIFEST_URL: "https://example.com/dict-manifest.json" };`,
  "@/stores/settings": `
    import { atom } from "jotai";
    export const dismissedDictUpdateAtom = atom(null);`,
  "@/lib/announce": `export const announce = () => {};`,
  "@/lib/version": `export const getVersionString = () => ""; export const getVersionCode = () => 0;`,
  "@/lib/file-transfer": `
    export const makeFile = async (name, pieces) => {
      let text = "";
      for await (const piece of pieces) text += piece;
      return { share: async () => void window.host.files.push(text) };
    };`,
};

const stubs: Plugin = {
  name: "stubs",
  setup(builder) {
    const names = Object.keys(STUBS).map((name) => name.replace(/[/@-]/g, "\\$&"));
    builder.onResolve({ filter: new RegExp(`^(${names.join("|")})$`) }, (args) => ({
      path: args.path,
      namespace: "stub",
    }));
    // lib/env is also imported by its relative path.
    builder.onResolve({ filter: /^\.\/env$/ }, () => ({ path: "@/lib/env", namespace: "stub" }));
    builder.onResolve({ filter: /^@\/lib\/confirm$/ }, () => ({
      path: path.join(ROOT, "lib/confirm.web.ts"),
    }));
    builder.onResolve({ filter: /^@\/db\/user-provider$/ }, () => ({
      path: path.join(ROOT, "db/user-provider.web.tsx"),
    }));
    builder.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
      contents: STUBS[args.path],
      loader: "tsx",
      resolveDir: ROOT,
    }));
  },
};

/** Compiled once: there are hundreds of windows, and each runs all of it. */
let bundled: Promise<Script> | null = null;

export function bundleApp(): Promise<Script> {
  bundled ??= build({
    stdin: { contents: ENTRY, loader: "tsx", resolveDir: ROOT },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    jsx: "automatic",
    tsconfig: path.join(ROOT, "tsconfig.json"),
    logLevel: "error",
    plugins: [stubs],
    external: ["expo-*"],
    define: {
      "process.env.NODE_ENV": '"production"',
      __DEV__: "false",
      global: "window",
    },
    // Whatever stays external is never reached in these tests.
    banner: { js: "var require = () => ({});" },
  }).then((result) => new Script(result.outputFiles[0].text));
  return bundled;
}

/** What the windows of one browser share. */
export class Origin {
  readonly userFile = new Database(":memory:");
  readonly stored = new Map([
    ["dict-db-version", String(DICT_VERSION)],
    ["dict-db-format", String(DICT_VERSION)],
    ["strokes-db-version", "1"],
    ["ext-db-version", "1"],
  ]);
  readonly localStorage = new Map<string, string>();
  readonly windows: BrowserWindow[] = [];
  fetch: (url: string) => Promise<unknown> = async () => {
    throw new Error("offline");
  };
  /** The window whose worker has the OPFS access handles. */
  holder: BrowserWindow | null = null;
  /** Every time the handles went from one window to another. */
  moves = 0;
  private lastHolder: BrowserWindow | null = null;

  constructor(readonly opfs: Opfs | null = null) {}

  acquire(by: BrowserWindow) {
    if (this.holder && this.holder !== by) throw new Error(LOCKED);
    this.holder = by;
    if (this.lastHolder && this.lastHolder !== by) this.moves++;
    this.lastHolder = by;
  }

  async open(name: string, { visible = true } = {}): Promise<BrowserWindow> {
    const opened = new BrowserWindow(this, name, visible);
    this.windows.push(opened);
    opened.boot(await bundleApp());
    return opened;
  }

  dispose() {
    for (const each of [...this.windows]) each.crash();
    this.userFile.close();
  }
}

/** The patched worker: one message at a time, one pool of handles for every database. */
class ModelWorker {
  private queue: Promise<unknown> = Promise.resolve();
  private databases = new Map<number, string>();
  private nextId = 1;

  constructor(private readonly page: BrowserWindow) {}

  private post<T>(work: () => T): Promise<T> {
    const done = this.queue.then(async () => {
      await new Promise<void>((resolve) => this.page.later(resolve, MESSAGE_MS));
      return work();
    });
    this.queue = done.catch(() => {});
    return done;
  }

  /** Only an open takes the handles; see db/sqlite-worker.test.ts. */
  private statement<T>(id: number, work: (file: string) => T): Promise<T> {
    return this.post(() => {
      const file = this.databases.get(id);
      if (!file) throw new Error(`Database not found - nativeDatabaseId[${id}]`);
      return work(file);
    });
  }

  /** Copies of the dictionary itself in memory. */
  dictionaries = new Set<number>();

  /** A file opened twice shares one connection. Each in-memory database has its own. */
  get connections() {
    const files = [...this.databases.values()];
    const inMemory = files.filter((file) => file === ":memory:").length;
    return inMemory + new Set(files.filter((file) => file !== ":memory:")).size;
  }

  closing = false;

  closeVfs() {
    this.closing = true;
    return this.post(() => {
      this.closing = false;
      this.databases.clear();
      this.dictionaries.clear();
      this.letGo();
    });
  }

  letGo() {
    const { origin } = this.page;
    if (origin.holder !== this.page) return;
    if (origin.userFile.inTransaction) origin.userFile.exec("ROLLBACK");
    origin.holder = null;
  }

  async open(file: string, bytes?: Uint8Array) {
    const id = this.nextId++;
    await this.post(() => {
      this.page.origin.acquire(this.page);
      this.databases.set(id, file);
      if (bytes?.[0] === DICTIONARY) this.dictionaries.add(id);
    });
    const sql = this.page.origin.userFile;
    // Prepare, step and finalize are a message each, as in expo-sqlite.
    const run = async <T,>(work: () => T, inMemory: T): Promise<T> => {
      await this.statement(id, () => {});
      try {
        return await this.statement(id, (name) => (name === ":memory:" ? inMemory : work()));
      } finally {
        await this.statement(id, () => {});
      }
    };
    return {
      closeAsync: () =>
        this.post(() => {
          this.databases.delete(id);
          this.dictionaries.delete(id);
        }),
      execAsync: (source: string) =>
        this.statement(id, (name) => void (name === ":memory:" || sql.exec(source))),
      getAllAsync: (source: string, params: unknown[] = []) =>
        run<unknown[]>(() => sql.prepare(source).all(...params), []),
      getFirstAsync: (source: string, params: unknown[] = []) =>
        run<unknown>(() => sql.prepare(source).get(...params) ?? null, { cnt: 1 }),
      runAsync: (source: string, params: unknown[] = []) =>
        run(
          () => {
            const { changes, lastInsertRowid } = sql.prepare(source).run(...params);
            return { changes, lastInsertRowId: Number(lastInsertRowid) };
          },
          { changes: 0, lastInsertRowId: 0 },
        ),
    };
  }
}

/** The patched worker itself, for user.db. The dictionaries have no rows. */
class RealWorker {
  readonly connections = 1;
  readonly closing = false;
  private started: Promise<SqliteWorker> | null = null;

  constructor(private readonly opfs: Opfs) {}

  async open(file: string) {
    if (file === ":memory:")
      return {
        execAsync: async () => {},
        getAllAsync: async () => [],
        getFirstAsync: async () => ({ cnt: 1 }),
      };
    const worker = await (this.started ??= startWorker(this.opfs));
    await worker.open();
    return worker;
  }

  async delete(file: string) {
    await (await this.started)?.send("deleteDatabase", { databasePath: file });
  }

  async closeVfs() {
    await (await this.started)?.closeVfs();
  }

  letGo() {
    this.opfs.openIn.clear();
  }
}

/** Only the reads `loadDbBytes` makes. */
function fakeIndexedDb(page: BrowserWindow) {
  const request = (result: unknown, ms: number) => {
    const req: { result: unknown; onsuccess?: () => void } = { result };
    page.later(() => req.onsuccess?.(), ms);
    return req;
  };
  const installed = ["dictionary", "dictionary-strokes", "dictionary-extended"];
  const bytes = (key: string) => new Uint8Array(32).fill(installed.indexOf(key) + DICTIONARY);
  const get = (key: string) =>
    request(installed.includes(key) ? bytes(key) : undefined, INDEXED_DB_MS);
  const db = { transaction: () => ({ objectStore: () => ({ get }) }), close() {} };
  return { open: () => request(db, 0) };
}

export class BrowserWindow {
  readonly alerts: string[] = [];
  readonly questions: string[] = [];
  /** To every question. */
  answer = true;
  /** What the console shows in red. */
  readonly errors: string[] = [];
  /** The text of each file the user was given to keep. */
  readonly files: string[] = [];
  /** Reloads the page asked for. The page stays as it is: jsdom cannot navigate. */
  reloads = 0;
  readonly worker: ModelWorker | RealWorker;
  private readonly dom: JSDOM;
  private readonly channels = new Set<{ onmessage: ((e: { data: unknown }) => void) | null }>();
  private alive = true;
  private frozen = false;
  private heldBack: (() => void)[] = [];

  constructor(
    readonly origin: Origin,
    readonly name: string,
    private visible: boolean,
  ) {
    this.worker = origin.opfs ? new RealWorker(origin.opfs) : new ModelWorker(this);
    const virtualConsole = new VirtualConsole();
    virtualConsole.on("jsdomError", (err) => {
      if (String(err).includes("navigation")) this.reloads++;
      else throw err;
    });
    this.dom = new JSDOM(`<div id="root"></div>`, {
      url: "https://jiten.test/",
      runScripts: "outside-only",
      virtualConsole,
    });
  }

  /** A timer or event of this page: lost when it is gone, kept back while frozen. */
  later(fn: () => void, ms: number) {
    return setTimeout(() => this.deliver(fn), ms);
  }

  private deliver(fn: () => void) {
    if (!this.alive) return;
    if (this.frozen) this.heldBack.push(fn);
    else fn();
  }

  boot(script: Script) {
    const page = this.dom.window as any;
    const { origin, channels } = this;
    const send = (data: unknown) => {
      if (!this.alive) return;
      const copy = structuredClone(data);
      for (const peer of origin.windows) {
        if (peer === this) continue;
        peer.later(() => peer.channels.forEach((each) => each.onmessage?.({ data: copy })), 1);
      }
    };
    class Channel {
      onmessage = null;
      postMessage = send;
      constructor() {
        channels.add(this);
      }
    }
    const { localStorage: shared } = origin;
    Object.defineProperties(page, {
      localStorage: {
        value: {
          getItem: (key: string) => shared.get(key) ?? null,
          setItem: (key: string, value: string) => shared.set(key, value),
          removeItem: (key: string) => shared.delete(key),
        },
      },
      indexedDB: { value: fakeIndexedDb(this) },
      performance: { value: { now: () => Date.now() } },
    });
    Object.defineProperty(page.document, "visibilityState", {
      get: () => (this.visible ? "visible" : "hidden"),
    });
    Object.assign(page, {
      app: { userDb: null },
      host: { sqlite: this.worker, stored: origin.stored, files: this.files },
      BroadcastChannel: Channel,
      MessageChannel: undefined,
      ErrorUtils: { setGlobalHandler() {} },
      Date,
      setTimeout: (fn: () => void, ms = 0) => this.later(fn, ms),
      clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
      requestAnimationFrame: (fn: () => void) => this.later(fn, 16),
      cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
      fetch: (url: string) => origin.fetch(url),
      alert: (message: string) => this.alerts.push(message),
      confirm: (question: string) => {
        this.questions.push(question);
        return this.answer;
      },
      console: {
        log() {},
        warn() {},
        error: (...line: unknown[]) => this.errors.push(line.join(" ")),
      },
    });
    script.runInContext(this.dom.getInternalVMContext());
  }

  get text(): string {
    return this.dom.window.document.body.textContent ?? "";
  }

  get openDatabases(): number {
    return this.worker.connections;
  }

  get isClosing(): boolean {
    return this.worker.closing;
  }

  get dictionaries(): number {
    if (this.worker instanceof RealWorker) throw new Error("Only ModelWorker counts these");
    return this.worker.dictionaries.size;
  }

  get userDb(): WrappedUserDb | null {
    return (this.dom.window as any).app.userDb;
  }

  /** What the app knows of the account once it has loaded. */
  setSignedIn(signedIn: boolean) {
    (this.dom.window as any).app.setSignedIn(signedIn);
  }

  /** What a screen does as it unmounts, such as the reader saving the position. */
  onLeave(save: (db: WrappedUserDb) => void) {
    (this.dom.window as any).app.onLeave = save;
  }

  /** An edit through Drizzle, which reads before it writes. */
  markForReview(db: WrappedUserDb): Promise<string | null> {
    return (this.dom.window as any).app.markForReview(db);
  }

  /** Also in a transaction. */
  chooseLetterSize(db: WrappedUserDb): Promise<void> {
    return (this.dom.window as any).app.chooseLetterSize(db);
  }

  /** An edit in a transaction. */
  deleteList(db: WrappedUserDb): Promise<void> {
    return (this.dom.window as any).app.deleteList(db);
  }

  /** The button with this label, or whose label starts with it. */
  press(label: string) {
    const button = [...this.dom.window.document.querySelectorAll("button")].find((each) =>
      each.textContent?.startsWith(label),
    );
    if (!button) throw new Error(`No "${label}" in ${this.name}: ${this.text}`);
    button.click();
  }

  private setVisible(visible: boolean) {
    this.visible = visible;
    const { document, Event } = this.dom.window;
    document.dispatchEvent(new Event("visibilitychange"));
  }

  show() {
    this.setVisible(true);
  }

  hide() {
    this.setVisible(false);
  }

  /** What the browser does with a rejection nobody handled. */
  reportUnhandled(reason: unknown) {
    (this.dom.window as any).onunhandledrejection?.({ reason });
  }

  /** The same for an error that the user's database gave. */
  reportUserDbError(message: string) {
    (this.dom.window as any).app.failUserDb(message);
  }

  freeze() {
    this.frozen = true;
  }

  thaw() {
    this.frozen = false;
    for (const fn of this.heldBack.splice(0)) this.deliver(fn);
  }

  /** Another site is opened in this tab, and the page is kept for the back button. */
  leave() {
    const event = new this.dom.window.Event("pagehide");
    this.dom.window.dispatchEvent(Object.defineProperty(event, "persisted", { value: true }));
    this.hide();
    // What the page already sent to its worker still arrives.
    setTimeout(() => this.freeze(), 5);
  }

  /** The back button. */
  comeBack() {
    this.thaw();
    this.show();
  }

  close() {
    this.hide();
    this.dom.window.dispatchEvent(new this.dom.window.Event("pagehide"));
    this.crash();
  }

  crash() {
    this.worker.letGo();
    this.alive = false;
    const at = this.origin.windows.indexOf(this);
    if (at >= 0) this.origin.windows.splice(at, 1);
  }
}
