/**
 * Error reports, to Sentry's address but without its SDK, and only if a DSN is set.
 *
 * What an error says can hold a note, a search, an address or a token. So nothing of it is sent:
 * a report has only texts that stand in this file, and where in the app's code the error was.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";

import { isClosedUserDbConnectionError } from "@/db/db-errors";

import { env } from "./env";
import { readCrashes, type NativeCrash } from "./native-crashes";
import { describeViolation } from "./policy-violations";
import { addressOf, envelopeOf, newEventId } from "./sentry-envelope";
import { APP_VERSION } from "./version";

/** For each device. The same error counts once. */
export const MAX_REPORTS_A_DAY = 10;
/** Of these, for what the content policy refuses, so that there is room for errors. */
const MAX_VIOLATIONS_A_DAY = 5;
const REPORTS_KEY = "jiten_error_reports";
/** iOS can tell of a crash only some time into the next start. */
const LATE_CRASHES_MS = 20_000;
const MAX_CAUSES = 3;
const MAX_FRAMES = 30;
const LONGEST_LINE = 300;
/** Some hold a whole book. */
const LONGEST_MESSAGE = 1000;

/** Where an error was caught. A new place has to be named here. */
export const TAGS = {
  type: [
    "account_switch",
    "content_policy",
    "database",
    "first_sync_choice",
    "native_crash",
    "ota_update",
    "react_error_boundary",
    "store-hydration",
    "sync",
    "uncaught",
    "unhandled_rejection",
  ],
  source: ["default_ids", "dictionary_init", "native_init", "native_migration", "web_init"],
  bestEffort: ["false", "true"],
  fatal: ["false", "true"],
  refused: ["true"],
} as const;
export type Tags = { [K in keyof typeof TAGS]?: (typeof TAGS)[K][number] };

const NAMES = new Set([
  ...["Error", "EvalError", "RangeError", "ReferenceError", "SyntaxError", "TypeError", "URIError"],
  ...["AbortError", "DataCloneError", "InvalidStateError", "NoModificationAllowedError"],
  ...["NotAllowedError", "NotFoundError", "NotReadableError", "QuotaExceededError"],
  ...["SecurityError", "TimeoutError", "UnknownError", "LibsqlError", "LibsqlBatchError"],
  ...["DamagedDatabaseError", "DatabaseElsewhereError", "NoRoomError", "NotStoredError"],
  ...["NotWholeError", "RefusedWriteError", "SyncPausedError"],
]);

/**
 * What is known of an error's words, the first that fits. Literal but for short numbers: a part
 * that could match anything, such as the name of the missing column, may be what the user typed.
 */
export const KNOWN_WORDS = [
  /Failed query/,
  /BLOCKED:/,
  /Write refused/,
  /count_changes is off/,
  /The user database is missing/,
  /Sync (?:pull|push) left out a row/,
  /Sync could not write/,
  /Sync server is missing/,
  /The database could not/,
  /The database is not open/,
  /The dictionary does not open/,
  /Dictionary database not ready/,
  /SQLite could not be loaded(?:: its worker)?/,
  /no such (?:table|column|function|module)/,
  /(?:UNIQUE|NOT NULL|FOREIGN KEY|CHECK|PRIMARY KEY) constraint failed/,
  /constraint failed/,
  /database (?:table )?is locked/,
  /database disk image is malformed/,
  /database or disk is full/,
  /file is not a database/,
  /unable to open database file/,
  /attempt to write a readonly database/,
  /cannot (?:start|commit|rollback)/,
  /too many SQL variables/,
  /disk I\/O error/,
  /out of memory/,
  /fts5: syntax error/,
  /syntax error/,
  /createSyncAccessHandle/,
  /Access Handles cannot be created/,
  /Invalid VFS state/,
  /JSON Parse error/,
  /is not valid JSON/,
  /Error code \d{1,3}\b/,
  /HTTP(?: status)? \d{3}\b/,
  /Minified React error #\d{1,3}\b/,
  /Maximum update depth exceeded/,
  /Maximum call stack size exceeded/,
  /Cannot read propert/,
  /is not an object/,
  /is not a function/,
  /is not iterable/,
  /is not defined/,
  /doesn't exist/,
  /Network request (?:failed|timed out)/,
  /Failed to fetch/,
  /Load failed/,
] as const;

interface Frame {
  filename: string;
  function?: string;
  lineno: number;
  colno: number;
}

const textOf = (value: unknown) => (typeof value === "string" ? value : "");

/** Where the app's own bundle lies: that of the build, and that of an update. */
const ON_PHONES =
  /^ {4}at (?:async )?(.+) \((?:address at )?(?:index\.android\.bundle|.*\/main\.jsbundle|.*\/\.expo-internal\/[\w.-]+):(\d{1,9}):(\d{1,9})\)$/;
/** `at name (file:1:2)` of Chrome, or `name@file:1:2`. */
const ON_THE_WEBSITE =
  /[@( ]https?:\/\/[\w.:-]+\/_expo\/static\/js\/web\/[^/]*-([0-9a-f]{32})\.js:(\d{1,9}):(\d{1,9})\)?$/;

/**
 * The lines of a stack that are in the app's code. No name of a file, as its path names the
 * installation, and on the website none of a function: they are minified there, and Chrome puts
 * in the key under which a function is kept.
 */
function framesOf(stack: string, message: string): Frame[] {
  // The message comes first in most of them, and can have lines that look like a stack.
  const lines = (/:\d+:\d+/.test(message) ? stack.split(message).join("\n") : stack).split("\n");
  const frames: Frame[] = [];
  for (const line of lines) {
    if (frames.length === MAX_FRAMES) break;
    if (line.length > LONGEST_LINE) continue;
    const isWeb = Platform.OS === "web";
    const [, name, lineno, colno] = (isWeb ? ON_THE_WEBSITE : ON_PHONES).exec(line) ?? [];
    if (!lineno) continue;
    frames.push({
      filename: isWeb ? `app:///${name}.js` : "app:///main.jsbundle",
      ...(!isWeb && /^[A-Za-z_$][\w$]{0,60}$/.test(name) ? { function: name } : {}),
      lineno: Number(lineno),
      colno: Number(colno),
    });
  }
  return frames.reverse();
}

function describe(err: unknown): Value {
  const { name, message, stack } = (err ?? {}) as Partial<Record<keyof Error, unknown>>;
  const words = (textOf(message) || textOf(err)).slice(0, LONGEST_MESSAGE);
  const known = KNOWN_WORDS.map((pattern) => pattern.exec(words)?.[0]).find(Boolean);
  const frames = framesOf(textOf(stack), textOf(message));
  return {
    type: NAMES.has(textOf(name)) ? textOf(name) : "Error",
    value: known ?? "(not sent)",
    ...(frames.length > 0 ? { stacktrace: { frames } } : {}),
  };
}

function withCauses(err: unknown): unknown[] {
  const all = [err];
  while (all.length <= MAX_CAUSES) {
    const cause = (all[all.length - 1] as { cause?: unknown } | null | undefined)?.cause;
    if (cause === undefined || all.includes(cause)) break;
    all.push(cause);
  }
  return all;
}

/** What Sentry calls the values of an exception. */
interface Value {
  type: string;
  value: string;
  stacktrace?: { frames: Frame[] } | NativeCrash["value"]["stacktrace"];
}

function reportOf(values: Value[], tags: Tags) {
  const known = Object.entries(TAGS).flatMap(([key, values]) => {
    const value = tags[key as keyof Tags];
    return value && (values as readonly string[]).includes(value) ? [[key, value]] : [];
  });
  return {
    event_id: newEventId(),
    timestamp: Math.floor(Date.now() / 1000),
    platform: "javascript",
    level: "error",
    release: `jiten@${APP_VERSION.version}+${APP_VERSION.buildNumber}`,
    dist: String(APP_VERSION.otaVersion),
    tags: { ...Object.fromEntries(known), platform: Platform.OS },
    contexts:
      Platform.OS === "web" ? {} : { os: { name: Platform.OS, version: `${Platform.Version}` } },
    exception: { values },
    // Else it would take the internet address from the connection.
    sdk: { name: "jiten", version: "1", settings: { infer_ip: "never" } },
  };
}

const today = () => new Date().toISOString().slice(0, 10);

/** What was reported today, also before the page was loaded again. */
async function readReported(day: string): Promise<string[]> {
  const saved = await AsyncStorage.getItem(REPORTS_KEY);
  try {
    const { day: savedDay, errors } = JSON.parse(saved ?? "{}");
    return savedDay === day && Array.isArray(errors) ? errors : [];
  } catch {
    return [];
  }
}

/**
 * Counts an error, and says whether it is to be sent. A device that cannot keep the count sends
 * nothing: a page that loads again and again would send without end.
 */
async function count(day: string, error: string, most: number): Promise<boolean> {
  const reported = await readReported(day);
  if (reported.length >= most || reported.includes(error)) return false;
  await AsyncStorage.setItem(REPORTS_KEY, JSON.stringify({ day, errors: [...reported, error] }));
  return true;
}

const send = (address: string, report: { event_id: string }) =>
  fetch(address, {
    method: "POST",
    body: envelopeOf(report),
    headers: { "Content-Type": "text/plain;charset=UTF-8" },
    credentials: "omit",
    referrerPolicy: "no-referrer",
    // The page may be about to load again because of this very error.
    keepalive: true,
  });

let handled = { day: "", errors: new Set<string>() };
/** A failed query is reported where it fails, and is thrown on to whoever asked for it. */
const reported = new WeakSet<object>();
let counting = Promise.resolve();

/** A crash was in an earlier start, which another build or update can have been. */
function reportOfCrash({ release, dist, os, value, images }: NativeCrash) {
  const report = reportOf([value], { type: "native_crash", fatal: "true" });
  return {
    ...report,
    platform: "cocoa",
    level: "fatal",
    release,
    dist,
    contexts: { os },
    debug_meta: { images },
  };
}

/** Sends it, unless it is not new or `most` were sent today. Says whether it got through. */
async function submit(
  address: string,
  report: ReturnType<typeof reportOf> | ReturnType<typeof reportOfCrash>,
  most: number,
) {
  const day = today();
  if (handled.day !== day) handled = { day, errors: new Set() };
  if (handled.errors.size >= most) return false;
  const error = JSON.stringify([report.tags, report.exception.values]);
  if (handled.errors.has(error)) return false;
  handled.errors.add(error);
  // One after the other, so that each counts those before it.
  const isNew = counting.then(() => count(day, error, most)).catch(() => false);
  counting = isNew.then(() => {});
  if (!(await isNew)) return false;
  try {
    const { status } = await send(address, report);
    // Any other refusal is of this report, and would come again each day.
    return status !== 429 && status < 500;
  } catch {
    return false;
  }
}

const addressToday = () => (env.SENTRY_DSN && !__DEV__ ? addressOf(env.SENTRY_DSN) : null);

/** Reports an error. Nothing of what it says is sent, so what matters has to be in a tag. */
export function captureException(err: unknown, { tags = {} }: { tags?: Tags } = {}) {
  try {
    const address = addressToday();
    if (!address || isClosedUserDbConnectionError(err)) return;
    const errors = withCauses(err);
    const objects = errors.filter((one) => typeof one === "object" && one !== null) as object[];
    if (objects.some((one) => reported.has(one))) return;
    objects.forEach((one) => reported.add(one));

    // Sentry wants the first cause first.
    void submit(address, reportOf(errors.map(describe).reverse(), tags), MAX_REPORTS_A_DAY);
  } catch {
    // An error that cannot even be read must not cause another one.
  }
}

/** Reports what the content policy of the website refuses, or would if it did more than report. */
function captureViolation(event: SecurityPolicyViolationEvent) {
  const address = addressToday();
  const violation = describeViolation(event);
  if (!address || !violation) return;
  const { text, source } = violation;
  const value: Value = {
    type: "PolicyError",
    value: text,
    ...(source ? { stacktrace: { frames: [source] } } : {}),
  };
  void submit(address, reportOf([value], { type: "content_policy" }), MAX_VIOLATIONS_A_DAY);
}

/** Reports the crashes of native code that iOS has told of since. */
async function captureCrashes() {
  try {
    const address = addressToday();
    if (!address) return;
    for (const { crash, forget } of await readCrashes())
      // The others stay, and are tried again on another day.
      submit(address, reportOfCrash(crash), MAX_REPORTS_A_DAY)
        .then((isSent) => isSent && forget())
        .catch(() => {});
  } catch {
    // As above.
  }
}

interface WithHermes {
  HermesInternal?: {
    enablePromiseRejectionTracker?: (options: {
      allRejections: boolean;
      onUnhandled: (id: number, reason: unknown) => void;
    }) => void;
  };
}

/** Listens for the errors that `GlobalErrorHandler` does not get. */
export function initSentry() {
  if (!env.SENTRY_DSN || __DEV__) return;
  if (!addressOf(env.SENTRY_DSN)) {
    console.warn("[Sentry] No error is reported: the DSN cannot be read.");
    return;
  }
  if (Platform.OS === "web") {
    // The reader's page passes its own on, see its `ReaderView`.
    window.addEventListener("securitypolicyviolation", captureViolation);
    window.addEventListener("error", ({ error }) => {
      if (error) captureException(error, { tags: { type: "uncaught" } });
    });
    window.addEventListener("unhandledrejection", ({ reason }) => {
      // Once there is a page, `GlobalErrorHandler` hears of them, and knows which are none.
      if (window.onunhandledrejection) return;
      captureException(reason, { tags: { type: "unhandled_rejection" } });
    });
    return;
  }
  void captureCrashes();
  setTimeout(captureCrashes, LATE_CRASHES_MS);
  // React Native does this in development only.
  (globalThis as WithHermes).HermesInternal?.enablePromiseRejectionTracker?.({
    allRejections: true,
    onUnhandled: (_id, reason) =>
      captureException(reason, { tags: { type: "unhandled_rejection" } }),
  });
}
