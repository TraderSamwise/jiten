/** What an error report has in it: nothing the user wrote, opened, searched for or is called. */
import { readdirSync, readFileSync } from "fs";
import path from "path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({
  SENTRY_DSN: "https://abc123@o1.ingest.sentry.io/42" as string | undefined,
}));
vi.mock("./env", () => ({ env }));
/** Outlives a new start of the app. */
const storage = vi.hoisted(() => {
  const saved = new Map<string, string>();
  return {
    saved,
    getItem: vi.fn(async (key: string) => saved.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => void saved.set(key, value)),
  };
});
vi.mock("@react-native-async-storage/async-storage", () => ({ default: storage }));

import { KNOWN_WORDS, TAGS } from "./sentry";

const DSN = env.SENTRY_DSN;
const BUNDLE =
  "/var/mobile/Containers/Data/Application/0F0E-DEVICE/Library/.expo-internal/a1.bundle";
const ENTRY = `https://jiten.tokyo/_expo/static/js/web/entry-${"0a".repeat(16)}.js`;
const PRIVATE = [
  "秘密",
  "mysecret",
  "someone@example.com",
  "user_2abc",
  "jiten-user-2abc.turso.io",
  "eyJtoken",
  "ncode.syosetu.com",
  "DEVICE",
  "1234",
  "911",
  "451",
];

const post = vi.fn(async (_address: string, _request: RequestInit) => new Response("{}"));
/** The app, started anew. */
async function start(os: "ios" | "web" = "ios") {
  vi.resetModules();
  const { Platform: fresh } = await import("react-native");
  Object.assign(fresh, { OS: os, Version: "26.1" });
  return import("./sentry");
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const sent = () =>
  post.mock.calls.map(([, { body }]) => {
    const [head, item, event] = String(body)
      .split("\n")
      .map((line) => JSON.parse(line));
    return { head, item, event };
  });

function thrown(message: string, more: object = {}, stack?: string) {
  const err = Object.assign(new Error(message), more);
  err.stack = stack ?? `Error: ${message}\n    at save (address at ${BUNDLE}:1:20)`;
  return err;
}

beforeEach(() => {
  env.SENTRY_DSN = DSN;
  post.mockClear();
  vi.stubGlobal("fetch", post);
  vi.stubGlobal("__DEV__", false);
  storage.saved.clear();
  storage.getItem.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("sends exactly this", async () => {
  const { captureException } = await start();
  const cause = thrown("no such column: mysecret", { name: "LibsqlError" });
  captureException(thrown("Failed query: select 1\nparams: 秘密", { cause }), {
    tags: { type: "database", refused: "true" },
  });
  await settle();
  const [{ head, item, event }] = sent();
  expect(post.mock.calls[0][0]).toBe(
    "https://o1.ingest.sentry.io/api/42/envelope/?sentry_key=abc123&sentry_version=7",
  );
  expect(head).toEqual({ event_id: event.event_id });
  expect(item).toEqual({ type: "event" });
  const frames = [{ filename: "app:///main.jsbundle", function: "save", lineno: 1, colno: 20 }];
  expect(event).toEqual({
    event_id: expect.stringMatching(/^[0-9a-f]{32}$/),
    timestamp: expect.any(Number),
    platform: "javascript",
    level: "error",
    release: expect.stringMatching(/^jiten@[\d.]+\+\d+$/),
    dist: expect.stringMatching(/^\d+$/),
    tags: { type: "database", refused: "true", platform: "ios" },
    contexts: { os: { name: "ios", version: "26.1" } },
    exception: {
      values: [
        { type: "LibsqlError", value: "no such column", stacktrace: { frames } },
        { type: "Error", value: "Failed query", stacktrace: { frames } },
      ],
    },
    sdk: { name: "jiten", version: "1", settings: { infer_ip: "never" } },
  });
  expect(post.mock.calls[0][1]).toMatchObject({
    credentials: "omit",
    referrerPolicy: "no-referrer",
    keepalive: true,
  });
});

/** All that a report can have: where in it, and what may stand there. Anything else is a leak. */
const CONTENT: Record<string, (value: string) => boolean> = {
  event_id: (id) => /^[0-9a-f]{32}$/.test(id),
  timestamp: (time) => /^\d{10}$/.test(time),
  platform: (platform) => platform === "javascript",
  level: (level) => level === "error",
  release: (release) => /^jiten@[\d.]+\+\d+$/.test(release),
  dist: (update) => /^\d+$/.test(update),
  "tags.platform": (os) => ["ios", "web"].includes(os),
  ...Object.fromEntries(
    Object.entries(TAGS).map(([tag, values]) => [
      `tags.${tag}`,
      (value: string) => (values as readonly string[]).includes(value),
    ]),
  ),
  "contexts.os.name": (os) => os === "ios",
  "contexts.os.version": (version) => version === "26.1",
  "exception.values.*.type": (name) => /^(?:[A-Z][A-Za-z]+)?Error$/.test(name),
  "exception.values.*.value": (words) =>
    words === "(not sent)" || KNOWN_WORDS.some((known) => known.exec(words)?.[0] === words),
  "exception.values.*.stacktrace.frames.*.filename": (file) =>
    file === "app:///main.jsbundle" || file === `app:///${"0a".repeat(16)}.js`,
  "exception.values.*.stacktrace.frames.*.function": (name) => name === "save",
  "exception.values.*.stacktrace.frames.*.lineno": (line) => /^\d+$/.test(line),
  "exception.values.*.stacktrace.frames.*.colno": (column) => /^\d+$/.test(column),
  "sdk.name": (name) => name === "jiten",
  "sdk.version": (version) => version === "1",
  "sdk.settings.infer_ip": (setting) => setting === "never",
};
function leaks(value: unknown, place = ""): string[] {
  if (typeof value === "object" && value !== null)
    return Object.entries(value).flatMap(([key, one]) =>
      leaks(one, [place, Array.isArray(value) ? "*" : key].filter(Boolean).join(".")),
    );
  return CONTENT[place]?.(String(value)) ? [] : [`${place}: ${String(value)}`];
}

const FAKE = `at mysecret (address at ${BUNDLE}:1234:5678)`;
const FAKE_WEB = `at mysecret (${ENTRY}:1:1)`;
/** An error whose message was changed, so that its stack still has another one. */
const changed = (before: string) =>
  thrown("x", {}, `Error: ${before}\n    at save (${BUNDLE}:1:1)`);
it.each<[string, () => unknown]>([
  ["a parameter of a query", () => thrown("Failed query: insert\nparams: 秘密 mysecret")],
  ["what was searched for", () => thrown("no such column: mysecret")],
  ["the text that is no JSON", () => thrown(`Unexpected token '秘', "秘密" is not valid JSON`)],
  ["an address", () => thrown("404 https://ncode.syosetu.com/n1/?word=秘密")],
  ["a token", () => thrown("jiten-user-2abc.turso.io?authToken=eyJtoken")],
  ["the email address", () => thrown("Couldn't find your account: someone@example.com")],
  ["the name of an error", () => thrown("x", { name: "mysecret" })],
  [
    "what else an error has",
    () => thrown("x", { sql: "mysecret", errors: ["秘密"], code: "eyJtoken" }),
  ],
  ["what caused it", () => thrown("x", { cause: thrown("秘密 mysecret") })],
  ["a cause that is no error", () => thrown("x", { cause: "mysecret" })],
  ["a message like a stack", () => thrown(`x\n    ${FAKE}\n    ${FAKE_WEB}`)],
  ["the same, called by its own name", () => thrown(`${FAKE}`, {}, `Uncaught ${FAKE}\n ${FAKE}`)],
  [
    "a function called by a key",
    () => thrown("x", {}, `Error: x\n    at Object.mysecret (${ENTRY}:1:1)`),
  ],
  [
    "the page of a script in it",
    () => thrown("x", {}, "mysecret@https://jiten.tokyo/reader/user_2abc?q=秘密:1:1"),
  ],
  ["a stack of another message", () => changed("mysecret 10:1234:5678")],
  ["a line of it like a path", () => changed("a\nat mysecret (秘密/x:1234:5678)")],
  [
    "one like the website's",
    () => changed(`a\nmysecret/_expo/static/js/web/mysecret-${"0a".repeat(16)}.js:1:1`),
  ],
  ["a name like a stack", () => thrown("x", { name: "a\nat user_2abc (/x:1234:5678)" })],
  ["numbers in what is no JSON", () => thrown(`"Error code 911 HTTP 451" is not valid JSON`)],
  ["what was thrown together", () => new AggregateError([thrown("mysecret")], "秘密")],
  ["a rejection with a string", () => "秘密 mysecret"],
  [
    "a rejection with an object",
    () => ({ message: "秘密 mysecret", stack: "mysecret", name: "eyJtoken" }),
  ],
  ["a message that is no string", () => ({ message: { toString: () => "mysecret" } })],
])("does not send %s", async (_, make) => {
  for (const os of ["ios", "web"] as const) {
    const { captureException } = await start(os);
    captureException(make(), { tags: { type: "uncaught" } });
    // As a caller could that TypeScript does not see.
    captureException(make(), { tags: { type: "mysecret", 秘密: "x" }, extra: "mysecret" } as never);
    await settle();
  }
  expect(sent().length).toBeGreaterThan(1);
  for (const [address, { body }] of post.mock.calls) {
    // Without the random id and the time, which can have any number in them.
    const text = decodeURI(String(body)).replace(/"event_id":"[0-9a-f]{32}"|"timestamp":\d+/g, "");
    for (const secret of PRIVATE) expect(`${address} ${text}`).not.toContain(secret);
  }
  expect(sent().flatMap(({ event }) => leaks(event))).toEqual([]);
});

const BOOK = "吾輩は猫である。名前はまだ無い。";
const FILE = "/var/mobile/Containers/Data/Application/0F0E/Documents/Inbox/わたしの日記.epub";
const books = sqliteTable("books", { id: integer("id").primaryKey(), content: text("content") });
/** The databases and the system, failing with what a reader has on the phone. */
const failing: Record<string, () => unknown> = {
  "the text of a book that could not be stored": () => {
    const db = drizzle(async (sql) => ({ rows: [new Database(":memory:").prepare(sql).run()] }));
    return db.insert(books).values({ id: 1, content: BOOK });
  },
  "the text of a book in a statement": () => new Database(":memory:").prepare(`SELECT ${BOOK}`),
  "a word that was looked up": () => {
    const db = new Database(":memory:");
    db.exec("CREATE VIRTUAL TABLE words USING fts5(word)");
    return db.prepare("SELECT * FROM words WHERE words MATCH ?").all("猫:である");
  },
  "the name of a file that was opened": () => readFileSync(FILE),
  "the text of a file that is no backup": () => JSON.parse(BOOK),
  "the account": () => {
    throw new Error("The data of user_2abc belongs to someone@example.com");
  },
};
it.each(Object.entries(failing))("sends no word of %s from a phone", async (_, fail) => {
  let err: Error | undefined;
  try {
    await fail();
  } catch (thrownHere) {
    err = thrownHere as Error;
  }
  const said = `${err!.message} ${(err!.cause as Error | undefined)?.message}`;
  expect(said).toMatch(/吾輩|猫|日記|user_2abc/);
  // As Hermes has it: the message, and then where in the bundle.
  err!.stack = `${err!.name}: ${err!.message}\n    at save (address at ${BUNDLE}:1:20)`;
  const { captureException } = await start();
  captureException(err, { tags: { type: "database", refused: "true" } });
  await settle();

  const [[address, request]] = post.mock.calls;
  expect(address).toBe(
    "https://o1.ingest.sentry.io/api/42/envelope/?sentry_key=abc123&sentry_version=7",
  );
  // No header names the user, the device or the account, and no cookie goes along.
  expect(request).toEqual({
    method: "POST",
    body: expect.any(String),
    headers: { "Content-Type": "text/plain;charset=UTF-8" },
    credentials: "omit",
    referrerPolicy: "no-referrer",
    keepalive: true,
  });
  expect(String(request.body)).not.toMatch(/[^\x20-\x7e\n]|epub|user_|example/);
  const [{ head, item, event }] = sent();
  expect([head, item]).toEqual([{ event_id: event.event_id }, { type: "event" }]);
  expect(leaks(event)).toEqual([]);
});

/** Whoever adds a text here must not let the user's words in with it. */
it("knows only texts that cannot match what a user wrote", () => {
  for (const { source, flags } of KNOWN_WORDS) {
    expect(flags).toBe("");
    const literal = source.replace(/\\d\{\d(?:,3)?\}|\\b|\\\/|\(\?:|[)|?]/g, "");
    expect(literal).toMatch(/^[\w #:']+$/);
  }
});

it("reads a stack of Hermes, on Android too, where an update has no ending", async () => {
  const { captureException } = await start();
  const stack = `Error: x
    at anonymous (address at /data/user/0/tokyo.jiten.mobile/files/.expo-internal/0a1b:1:9)
    at next (native)
    at tryCallOne (address at InternalBytecode.js:1:1180)
    at async load (address at index.android.bundle:1:7)`;
  captureException(thrown("x", {}, stack));
  await settle();
  expect(sent()[0].event.exception.values[0].stacktrace.frames).toEqual([
    { filename: "app:///main.jsbundle", function: "load", lineno: 1, colno: 7 },
    { filename: "app:///main.jsbundle", function: "anonymous", lineno: 1, colno: 9 },
  ]);
});

it("says which part of SQLite did not arrive, and nothing of the browser's reason", async () => {
  const { captureException } = await start("web");
  const aborted = `RuntimeError: Aborted(CompileError: section (code 10, "Code") of ${BOOK})`;
  captureException(thrown(`Error: SQLite could not be loaded: ${aborted}`));
  captureException(thrown(`SQLite could not be loaded: its worker: ${BOOK}`));
  await settle();
  expect(sent().map(({ event }) => event.exception.values[0].value)).toEqual([
    "SQLite could not be loaded",
    "SQLite could not be loaded: its worker",
  ]);
});

it("names the app's file on the website, and no function", async () => {
  const { captureException } = await start("web");
  const stack = `Error: x\n    at a.b (${ENTRY}:5:6)\n    at https://jiten.tokyo/reader/x:1:2`;
  captureException(thrown("x", {}, stack));
  captureException(thrown("y is not a function", {}, `save@${ENTRY}:7:8`));
  await settle();
  const file = `app:///${"0a".repeat(16)}.js`;
  const frames = sent().map(({ event }) => event.exception.values[0].stacktrace.frames);
  expect(frames).toEqual([
    [{ filename: file, lineno: 5, colno: 6 }],
    [{ filename: file, lineno: 7, colno: 8 }],
  ]);
  expect(sent()[0].event.contexts).toEqual({});
});

const different = (n: number) => thrown("x", {}, `Error: x\n    at save (${BUNDLE}:1:${n})`);

it("reports an error once, whoever else hears of it, alone or as a cause", async () => {
  const { captureException } = await start();
  const err = different(1);
  captureException(err, { tags: { type: "database" } });
  captureException(err, { tags: { type: "unhandled_rejection" } });
  captureException(thrown("Failed query", { cause: err }), { tags: { type: "sync" } });
  await settle();
  expect(sent().map(({ event }) => event.tags.type)).toEqual(["database"]);
});

it("reads a DSN that was pasted with a space and a slash", async () => {
  env.SENTRY_DSN = ` ${DSN}/ `;
  (await start()).captureException(different(1));
  await settle();
  expect(post).toHaveBeenCalledOnce();
});

it("does not wait for a request that gets no answer", async () => {
  const { captureException } = await start();
  post.mockReturnValueOnce(new Promise(() => {}));
  for (let i = 0; i < 5; i++) captureException(different(i));
  await settle();
  expect(post).toHaveBeenCalledTimes(5);
});

it("sends an error in a loop once, and ten different ones a day, also over new starts", async () => {
  for (let launch = 0; launch < 4; launch++) {
    const { captureException } = await start();
    for (let i = 0; i < 1000; i++) captureException(different(7));
    for (let i = 0; i < 4; i++) captureException(different(100 * launch + i));
    await settle();
  }
  expect(post).toHaveBeenCalledTimes(10);
});

it("counts anew the next day", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-01T12:00:00Z") });
  const { captureException } = await start();
  for (let i = 0; i < 20; i++) captureException(different(i));
  await settle();
  expect(post).toHaveBeenCalledTimes(10);
  vi.setSystemTime(new Date("2027-01-02T12:00:00Z"));
  captureException(different(0));
  await settle();
  expect(post).toHaveBeenCalledTimes(11);
});

it("sends nothing if the device cannot keep the count", async () => {
  const { captureException } = await start();
  storage.setItem.mockRejectedValueOnce(new Error("QuotaExceededError"));
  captureException(different(1));
  await settle();
  expect(post).not.toHaveBeenCalled();
});

it("goes on after a report that could not be sent, and never throws", async () => {
  const { captureException } = await start();
  post.mockRejectedValueOnce(new Error("Network request failed"));
  captureException(different(1));
  captureException(different(2));
  const unreadable = new Proxy(
    {},
    {
      get: () => {
        throw new Error("mysecret");
      },
    },
  );
  expect(() => captureException(unreadable)).not.toThrow();
  await settle();
  expect(post).toHaveBeenCalledTimes(2);
});

it.each([
  ["there is no DSN", undefined, false],
  ["the DSN makes no sense", "https://sentry.io", false],
  ["it runs in development", DSN, true],
])("does nothing if %s", async (_, dsn, isDev) => {
  env.SENTRY_DSN = dsn;
  vi.stubGlobal("__DEV__", isDev);
  const { captureException, initSentry } = await start();
  const track = vi.fn();
  vi.stubGlobal("HermesInternal", { enablePromiseRejectionTracker: track });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  initSentry();
  expect(warn).toHaveBeenCalledTimes(dsn === "https://sentry.io" ? 1 : 0);
  warn.mockRestore();
  captureException(different(1));
  await settle();
  expect(post).not.toHaveBeenCalled();
  expect(storage.getItem).not.toHaveBeenCalled();
  expect(track).not.toHaveBeenCalled();
});

it("hears of a rejection that nobody handled on a phone, but not of a database that was closed", async () => {
  const track = vi.fn();
  vi.stubGlobal("HermesInternal", { enablePromiseRejectionTracker: track });
  (await start()).initSentry();
  const [{ onUnhandled }] = track.mock.calls[0];
  onUnhandled(1, new Error("Null connection: the account has changed"));
  expect(() => onUnhandled(3, Object.create(null))).not.toThrow();
  onUnhandled(2, thrown("no such table: mysecret"));
  await settle();
  expect(sent().map(({ event }) => [event.tags.type, event.exception.values[0].value])).toEqual([
    ["unhandled_rejection", "no such table"],
  ]);
});

it("hears of an uncaught error on the website", async () => {
  const page = new EventTarget();
  vi.stubGlobal("window", page);
  (await start("web")).initSentry();
  page.dispatchEvent(Object.assign(new Event("error"), { error: thrown("x is not a function") }));
  page.dispatchEvent(Object.assign(new Event("error"), { error: null }));
  await settle();
  expect(sent()).toHaveLength(1);
  expect(sent()[0].event.tags).toEqual({ type: "uncaught", platform: "web" });

  const reject = () =>
    page.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: thrown("y") }));
  reject();
  await settle();
  expect(sent()[1].event.tags).toEqual({ type: "unhandled_rejection", platform: "web" });
  // The app's own handler is there.
  Object.assign(page, { onunhandledrejection: () => {} });
  reject();
  await settle();
  expect(sent()).toHaveLength(2);
});

/** The SDK would collect addresses, console lines, taps, sessions and crashes by itself. */
it("leaves Sentry's own code out of the app", () => {
  const ROOT = path.resolve(__dirname, "..");
  const packages = readdirSync(path.join(ROOT, "packages")).map((name) => `packages/${name}`);
  for (const folder of [".", ...packages])
    expect(readFileSync(path.join(ROOT, folder, "package.json"), "utf8")).not.toContain("@sentry/");
  const files = ["app", "components", "db", "hooks", "lib", "packages", "stores"].flatMap(
    (folder) =>
      readdirSync(path.join(ROOT, folder), { recursive: true, encoding: "utf8" })
        .filter((file) => /\.tsx?$/.test(file) && !file.includes("node_modules"))
        .map((file) => path.join(ROOT, folder, file)),
  );
  expect(files.length).toBeGreaterThan(300);
  for (const file of readdirSync(ROOT).filter((name) => /\.[jt]sx?$/.test(name)))
    files.push(path.join(ROOT, file));
  for (const file of files)
    expect(readFileSync(file, "utf8"), file).not.toMatch(
      /(?:from|import|require)[ (]*["']@sentry\//,
    );
});

describe("what the content policy refuses", () => {
  const event = (more: object = {}) =>
    Object.assign(new Event("securitypolicyviolation"), {
      effectiveDirective: "connect-src",
      blockedURI: "https://clerk.com/mysecret",
      documentURI: "https://jiten.tokyo/dictionary?q=mysecret",
      sourceFile: ENTRY,
      lineNumber: 5,
      columnNumber: 6,
      sample: "mysecret",
      ...more,
    });
  const hear = async () => {
    vi.stubGlobal("window", new EventTarget());
    const sentry = await start("web");
    sentry.initSentry();
    return sentry;
  };

  it("is reported once, and has nothing of the page", async () => {
    await hear();
    for (let i = 0; i < 3; i++) window.dispatchEvent(event());
    await settle();
    expect(sent().map(({ event: { exception, tags } }) => [tags.type, exception.values])).toEqual([
      [
        "content_policy",
        [
          {
            type: "PolicyError",
            value: "connect-src refused clerk.com",
            stacktrace: {
              frames: [{ filename: `app:///${"0a".repeat(16)}.js`, lineno: 5, colno: 6 }],
            },
          },
        ],
      ],
    ]);
    expect(JSON.stringify(post.mock.calls)).not.toContain("mysecret");
  });

  it("leaves room for errors", async () => {
    const { captureException } = await hear();
    for (let i = 0; i < 20; i++) window.dispatchEvent(event({ lineNumber: i }));
    await settle();
    expect(post).toHaveBeenCalledTimes(5);
    // Nor are there more once the page is loaded again.
    await hear();
    window.dispatchEvent(event({ lineNumber: 99 }));
    await settle();
    expect(post).toHaveBeenCalledTimes(5);
    captureException(thrown("x", {}, `Error: x\n    at a (${ENTRY}:1:1)`));
    await settle();
    expect(post).toHaveBeenCalledTimes(6);
  });

  it("is one report for all scripts that the app did not put into the page", async () => {
    await hear();
    const inline = { effectiveDirective: "script-src-elem", blockedURI: "inline" };
    for (let i = 0; i < 20; i++)
      window.dispatchEvent(
        event({
          ...inline,
          effectiveDirective: i % 2 ? "script-src-elem" : "script-src-attr",
          sourceFile: i % 3 ? "https://jiten.tokyo/dictionary?q=mysecret" : "",
          lineNumber: i,
        }),
      );
    await settle();
    expect(post).toHaveBeenCalledTimes(1);
    // The reader's own script is still heard of, and so is what the app's bundle does.
    window.dispatchEvent(event({ ...inline, documentURI: "about", sourceFile: "about" }));
    window.dispatchEvent(event(inline));
    await settle();
    const texts = sent().map(({ event: { exception } }) => exception.values[0].value);
    expect(texts).toEqual([
      "script-src refused inline",
      "script-src-elem refused inline in the reader",
      "script-src-elem refused inline",
    ]);
  });
});
