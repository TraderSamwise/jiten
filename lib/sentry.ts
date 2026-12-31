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
import { APP_VERSION } from "./version";

/** For each device, and the same error once. */
export const MAX_REPORTS_A_DAY = 10;
const REPORTS_KEY = "jiten_error_reports";
const MAX_CAUSES = 3;
const MAX_FRAMES = 30;
const LONGEST_LINE = 300;

/** Where an error was caught. A new place has to be named here. */
export const TAGS = {
  type: [
    "account_switch",
    "database",
    "first_sync_choice",
    "ota_update",
    "react_error_boundary",
    "store-hydration",
    "sync",
    "uncaught",
    "unhandled_rejection",
  ],
  source: ["default_ids", "native_init", "native_migration", "web_init"],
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
  /Write refused/,
  /count_changes is off/,
  /The user database is missing/,
  /Sync (?:pull|push) left out a row/,
  /Sync could not write/,
  /Sync server is missing/,
  /The database could not/,
  /The database is not open/,
  /Dictionary database not ready/,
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
  /Error code \d{1,3}\b/,
  /HTTP(?: status)? \d{3}\b/,
  /Minified React error #\d{1,3}\b/,
  /Maximum update depth exceeded/,
  /Maximum call stack size exceeded/,
  /JSON Parse error/,
  /is not valid JSON/,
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

/**
 * The file of a frame, if it is the app's. Phones run one, whose path names the installation, and
 * which has no ending on Android after an update. Frames of Hermes itself have a name only.
 */
function fileOf(path: string): string | null {
  if (Platform.OS !== "web") return path.includes("/") ? "app:///main.jsbundle" : null;
  const [, file] = /\/_expo\/static\/js\/web\/([\w-]{1,40}-[0-9a-f]{32}\.js)$/.exec(path) ?? [];
  return file ? `app:///${file}` : null;
}

/** Reads `at name (address at file:1:2)` of Hermes, `at name (file:1:2)` of Chrome and `name@file:1:2`. */
function framesOf(stack: string, message: string): Frame[] {
  // The message comes first in most of them, and can have lines that look like a stack.
  const lines = (/:\d+:\d+/.test(message) ? stack.split(message).join("\n") : stack).split("\n");
  const frames: Frame[] = [];
  for (const line of lines) {
    if (frames.length === MAX_FRAMES) break;
    if (line.length > LONGEST_LINE) continue;
    const [, before, line_, column] = /^(.*):(\d{1,9}):(\d{1,9})\)?$/.exec(line.trim()) ?? [];
    if (!before) continue;
    const filename = fileOf(before);
    if (!filename) continue;
    // On the web names are minified, and Chrome puts in the key under which a function is kept.
    const [, name] =
      (Platform.OS !== "web" && /^at (?:async )?([A-Za-z_$][\w$]{0,60}) \(/.exec(before)) || [];
    frames.push({
      filename,
      ...(name ? { function: name } : {}),
      lineno: Number(line_),
      colno: Number(column),
    });
  }
  return frames.reverse();
}

function describe(err: unknown) {
  const { name, message, stack } = (err ?? {}) as Partial<Record<keyof Error, unknown>>;
  const words = textOf(message) || textOf(err);
  const known = KNOWN_WORDS.map((pattern) => pattern.exec(words)?.[0]).find(Boolean);
  return {
    type: NAMES.has(textOf(name)) ? textOf(name) : "Error",
    value: known ?? "(not sent)",
    stacktrace: { frames: framesOf(textOf(stack), textOf(message)) },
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

function reportOf(err: unknown, tags: Tags) {
  const known = Object.entries(TAGS).flatMap(([key, values]) => {
    const value = tags[key as keyof Tags];
    return value && (values as readonly string[]).includes(value) ? [[key, value]] : [];
  });
  return {
    event_id: Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join(
      "",
    ),
    timestamp: Math.floor(Date.now() / 1000),
    platform: "javascript",
    level: "error",
    release: `jiten@${APP_VERSION.version}+${APP_VERSION.buildNumber}`,
    dist: String(APP_VERSION.otaVersion),
    tags: { ...Object.fromEntries(known), platform: Platform.OS },
    contexts:
      Platform.OS === "web" ? {} : { os: { name: Platform.OS, version: `${Platform.Version}` } },
    // Sentry wants the first cause first.
    exception: { values: withCauses(err).map(describe).reverse() },
    // Else it would take the internet address from the connection.
    sdk: { name: "jiten", version: "1", settings: { infer_ip: "never" } },
  };
}

const addressOf = (dsn: string) => {
  const [, server, key, project] = /^(https?:\/\/)(\w+)@([\w.:-]+\/\d+)$/.exec(dsn) ?? [];
  if (!server) return null;
  const [host, id] = project.split("/");
  return `${server}${host}/api/${id}/envelope/?sentry_key=${key}&sentry_version=7`;
};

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

/** A device that cannot keep the count sends nothing: a page that loads again and again would. */
async function send(address: string, day: string, error: string, report: { event_id: string }) {
  const reported = await readReported(day);
  if (reported.length >= MAX_REPORTS_A_DAY || reported.includes(error)) return;
  await AsyncStorage.setItem(REPORTS_KEY, JSON.stringify({ day, errors: [...reported, error] }));
  await fetch(address, {
    method: "POST",
    body: [{ event_id: report.event_id }, { type: "event" }, report]
      .map((part) => JSON.stringify(part))
      .join("\n"),
    headers: { "Content-Type": "text/plain;charset=UTF-8" },
    credentials: "omit",
    referrerPolicy: "no-referrer",
    // The page may be about to load again because of this very error.
    keepalive: true,
  });
}

let handled = { day: "", errors: new Set<string>() };
let sending = Promise.resolve();

/** Reports an error. Nothing of what it says is sent, so what matters has to be in a tag. */
export function captureException(err: unknown, { tags = {} }: { tags?: Tags } = {}) {
  try {
    const address = env.SENTRY_DSN && !__DEV__ ? addressOf(env.SENTRY_DSN) : null;
    if (!address) return;
    const report = reportOf(err, tags);
    const error = JSON.stringify([report.tags, report.exception.values]);
    const day = today();
    if (handled.day !== day) handled = { day, errors: new Set() };
    if (handled.errors.size >= MAX_REPORTS_A_DAY || handled.errors.has(error)) return;
    handled.errors.add(error);
    // One after the other, so that each counts those before it.
    sending = sending.then(() => send(address, day, error, report)).catch(() => {});
  } catch {
    // An error that cannot even be read must not cause another one.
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
  if (Platform.OS === "web") {
    window.addEventListener("error", ({ error }) => {
      if (error) captureException(error, { tags: { type: "uncaught" } });
    });
    return;
  }
  // React Native does this in development only.
  (globalThis as WithHermes).HermesInternal?.enablePromiseRejectionTracker?.({
    allRejections: true,
    onUnhandled: (_id, reason) => {
      if (isClosedUserDbConnectionError(reason)) return;
      captureException(reason, { tags: { type: "unhandled_rejection" } });
    },
  });
}
