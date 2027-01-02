/** A crash of native code: what is told of it, and that nothing anybody wrote is in it. */
import { readFileSync } from "fs";
import path from "path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("./env", () => ({ env: { SENTRY_DSN: "https://abc123@o1.ingest.sentry.io/42" } }));
const phone = vi.hoisted(() => ({
  /** What iOS has told of, as the native side keeps it. Null for a build without that. */
  kept: {} as Record<string, string> | null,
  starts: [] as unknown[][],
}));
vi.mock("./native-guard", () => ({
  optionalNativeModule: () =>
    phone.kept && {
      noteStart: (...args: unknown[]) => void phone.starts.push(args),
      readAsync: async () => ({ ...phone.kept }),
      forget: (name: string) => void delete phone.kept![name],
    },
}));

import AsyncStorage from "@react-native-async-storage/async-storage";
import { APP_VERSION } from "./version";

const APP = "70B89F27-1634-3580-A695-57CDB41D7743";
const SQLITE = "11111111-2222-3333-4444-555555555555";
const frame = (binaryUUID: string, offset: number, binaryName?: string, subFrames?: object[]) => ({
  binaryUUID,
  offsetIntoBinaryTextSegment: offset,
  ...(binaryName && { binaryName }),
  address: 7_170_766_264,
  sampleCount: 1,
  ...(subFrames && { subFrames }),
});
const threads = (...callStacks: object[]) =>
  JSON.stringify({ callStackPerThread: true, callStacks });
const crashed = (...callStackRootFrames: object[]) =>
  threads({ threadAttributed: true, callStackRootFrames });
/** As from a phone: the call that crashed is the outer one, and holds the one that made it. */
const crash = (more: object = {}) => ({
  app: "1.0.0",
  build: "28",
  system: "iPhone OS 27.1 (24B5012f)",
  exception: 1,
  code: "0",
  signal: 11,
  ranBefore: "28.3",
  stacks: threads(
    { threadAttributed: false, callStackRootFrames: [frame(APP, 1, "other-thread")] },
    {
      callStackRootFrames: [
        frame(SQLITE, 0x20, "libsqlite.dylib", [
          frame(APP, 0x2abc, undefined, [frame(APP, 0x1000, "jiten")]),
        ]),
      ],
      // After the calls, as the order of the keys is Apple's affair.
      threadAttributed: true,
    },
  ),
  ...more,
});

const keep = (...reports: unknown[]) =>
  Object.fromEntries(reports.map((report, i) => [`crash-${i}.json`, JSON.stringify(report)]));

const post = vi.fn(async (_address: string, _request: RequestInit) => new Response("{}"));
const sent = () =>
  post.mock.calls.map(([, { body }]) => JSON.parse(String(body).split("\n").at(-1)!));
/** The app, started anew. What it has stored stays. */
async function start(os = "ios") {
  vi.resetModules();
  vi.doMock("@react-native-async-storage/async-storage", () => ({ default: AsyncStorage }));
  const { Platform } = await import("react-native");
  Object.assign(Platform, { OS: os });
  const { initSentry } = await import("./sentry");
  initSentry();
  await vi.advanceTimersByTimeAsync(5);
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2027-01-02T12:00:00Z") });
  vi.stubGlobal("__DEV__", false);
  vi.stubGlobal("fetch", post);
  phone.kept = {};
  phone.starts = [];
  post.mockClear();
  (AsyncStorage as unknown as { _clear: () => void })._clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("sends exactly this", async () => {
  phone.kept = keep(crash());
  await start();
  expect(sent()).toEqual([
    {
      event_id: expect.stringMatching(/^[0-9a-f]{32}$/),
      timestamp: Date.parse("2027-01-02T12:00:00Z") / 1000,
      platform: "cocoa",
      level: "fatal",
      release: "jiten@1.0.0+28",
      dist: "3",
      tags: { type: "native_crash", fatal: "true", platform: "ios" },
      contexts: { os: { name: "iOS", version: "27.1", build: "24B5012f" } },
      exception: {
        values: [
          {
            type: "SIGSEGV",
            value: "EXC_BAD_ACCESS, code 0",
            // The crash itself is the last one. The second has the name of its binary missing.
            stacktrace: {
              frames: [
                { instruction_addr: "0x200001000", package: "jiten" },
                { instruction_addr: "0x200002abc" },
                { instruction_addr: "0x100000020", package: "libsqlite.dylib" },
              ],
            },
          },
        ],
      },
      debug_meta: {
        images: [
          {
            type: "macho",
            debug_id: SQLITE,
            code_file: "libsqlite.dylib",
            image_addr: "0x100000000",
          },
          { type: "macho", debug_id: APP, image_addr: "0x200000000" },
        ],
      },
      sdk: { name: "jiten", version: "1", settings: { infer_ip: "never" } },
    },
  ]);
});

it("passes on no text, wherever one could come in", async () => {
  const secret = "秘密 mysecret";
  const stacks = threads({
    threadAttributed: true,
    note: secret,
    callStackRootFrames: [
      {
        ...frame(APP, 16, secret, [
          { ...frame(secret, 16, "jiten"), note: secret, [secret]: secret },
          frame(APP, 32, `{"binaryName":"${secret}"}`),
        ]),
        note: secret,
      },
    ],
  });
  phone.kept = keep(
    crash({ stacks, exceptionReason: secret, reason: secret, ranBefore: `28.${secret}` }),
    crash({ system: secret, exception: secret, code: secret, signal: secret, ranBefore: secret }),
    crash({ build: secret }),
    crash({ app: secret }),
    ...[secret, null, [], 3],
  );
  Object.assign(phone.kept, { damaged: `{"app": "${secret}` });
  await start();
  expect(sent()).toHaveLength(2);
  // What cannot be read is not read again.
  expect(phone.kept).toEqual({});
  expect(JSON.stringify(post.mock.calls)).not.toMatch(/秘密|secret/);
});

it("the native side does not read the text of an exception", () => {
  const swift = readFileSync(
    path.join(__dirname, "../modules/crash-reports/ios/CrashKeeper.swift"),
    "utf8",
  );
  expect(swift).not.toMatch(/exceptionReason|composedMessage|virtualMemoryRegionInfo/);
  expect(swift.match(/terminationReason.*/g)).toEqual(["terminationReason.flatMap(numberIn)"]);
});

it("names why iOS ended the app", async () => {
  phone.kept = keep(
    crash({ signal: 9, exception: 10, code: "0", reason: "0x8BADF00D" }),
    crash({ signal: 9, exception: 12, code: "4611686018427387905" }),
    crash({ signal: 99, exception: undefined, code: undefined }),
  );
  await start();
  expect(sent().map(({ exception }) => exception.values[0])).toMatchObject([
    { type: "SIGKILL", value: "EXC_CRASH, code 0, reason 0x8badf00d" },
    { type: "SIGKILL", value: "EXC_GUARD, code 4611686018427387905" },
    { type: "99", value: "(not known)" },
  ]);
});

it("does not guess the update of another build", async () => {
  phone.kept = keep(crash({ ranBefore: "27.14" }));
  await start();
  expect(sent()[0]).not.toHaveProperty("dist");
  expect(sent()[0].release).toBe("jiten@1.0.0+28");
});

it("has where a recursion without end crashed, however deep it is", async () => {
  const DEPTH = 20_000;
  const calls = Array.from({ length: DEPTH }, (_, i) => JSON.stringify(frame(APP, i, "jiten")));
  const nested = calls.map((call) => call.replace(/}$/, ',"subFrames":[')).join("");
  const stacks = `{"callStacks":[{"threadAttributed":true,"callStackRootFrames":[${nested}${"]}".repeat(DEPTH)}]}]}`;
  expect(() => JSON.parse(stacks)).not.toThrow();
  phone.kept = keep(crash({ stacks }));
  await start();
  const { frames } = sent()[0].exception.values[0].stacktrace;
  expect(frames).toHaveLength(100);
  expect(frames.at(-1).instruction_addr).toBe("0x100000000");
  expect(frames[0].instruction_addr).toBe("0x100000063");
});

it("does not show another thread as the one that crashed", async () => {
  const other = { threadAttributed: false, callStackRootFrames: [frame(APP, 1, "jiten")] };
  const empty = { threadAttributed: true, callStackRootFrames: [] };
  phone.kept = keep(crash({ stacks: threads(other, empty) }));
  await start();
  expect(sent()[0].exception.values[0].stacktrace.frames).toEqual([]);
  phone.kept = keep(crash({ stacks: threads({ ...other, threadAttributed: undefined }) }));
  await start();
  expect(sent()[1].exception.values[0].stacktrace.frames).toHaveLength(1);
});

it("is not kept from the others by one that cannot be read", async () => {
  vi.spyOn(String.prototype, "matchAll").mockImplementationOnce(() => {
    throw new RangeError("Maximum regex stack depth reached");
  });
  phone.kept = keep(crash({ signal: 4 }), crash());
  await start();
  expect(sent().map(({ exception }) => exception.values[0].type)).toEqual(["SIGSEGV"]);
  expect(phone.kept).toEqual({});
});

it("forgets one that the server will never take", async () => {
  phone.kept = keep(crash());
  post.mockResolvedValueOnce(new Response("", { status: 400 }));
  await start();
  expect(phone.kept).toEqual({});
});

it("leaves out a place that is none", async () => {
  const places = [-1, 2 ** 32, 2 ** 60, 7].map((offset) => frame(APP, offset, "jiten"));
  phone.kept = keep(crash({ stacks: crashed(...places) }));
  await start();
  const { frames } = sent()[0].exception.values[0].stacktrace;
  expect(frames).toEqual([{ instruction_addr: "0x100000007", package: "jiten" }]);
});

it.each([
  ["iPhone OS 26.3.1 (a) (23D771330a)", { version: "26.3.1", build: "23D771330a" }],
  ["iPhone OS 27.0 (24A5)", { version: "27.0", build: "24A5" }],
  ["iPad OS 27", { version: "27" }],
])("reads the version of %s", async (system, os) => {
  phone.kept = keep(crash({ system }));
  await start();
  expect(sent()[0].contexts.os).toEqual({ name: "iOS", ...os });
});

it.each([
  ["there is no connection", () => Promise.reject(new Error("offline"))],
  ["the server is busy", async () => new Response("", { status: 429 })],
  ["the server fails", async () => new Response("", { status: 503 })],
])("keeps a crash until it is sent, if %s", async (_, answer) => {
  phone.kept = keep(crash());
  post.mockImplementationOnce(answer);
  await start();
  expect(phone.kept).not.toEqual({});
  // It counts for that day all the same.
  await start();
  expect(post).toHaveBeenCalledTimes(1);
  vi.setSystemTime(new Date("2027-01-03T12:00:00Z"));
  await start();
  expect(post).toHaveBeenCalledTimes(2);
  expect(phone.kept).toEqual({});
});

it("tells the native side which update runs, and asks again for what comes late", async () => {
  await start();
  expect(phone.starts).toEqual([[`${APP_VERSION.buildNumber}.${APP_VERSION.otaVersion}`, true]]);
  expect(sent()).toEqual([]);
  phone.kept = keep(crash());
  await vi.advanceTimersByTimeAsync(20_000);
  expect(sent()).toHaveLength(1);
});

it("counts for the limit of the day, and the same crash once", async () => {
  const at = (offset: number) => crash({ stacks: crashed(frame(APP, offset, "jiten")) });
  phone.kept = keep(at(1), at(1), ...Array.from({ length: 20 }, (_, i) => at(i + 2)));
  await start();
  expect(sent()).toHaveLength(10);
  expect(Object.keys(phone.kept)).toHaveLength(12);
});

it("does nothing in a build without the module, and on the website", async () => {
  phone.kept = null;
  await start();
  await vi.advanceTimersByTimeAsync(20_000);
  phone.kept = keep(crash());
  vi.stubGlobal("window", { addEventListener: () => {} });
  await start("web");
  await vi.advanceTimersByTimeAsync(20_000);
  expect(sent()).toEqual([]);
  expect(phone.starts).toEqual([]);
});
