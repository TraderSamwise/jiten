/**
 * Decides which window has the databases, over a BroadcastChannel.
 *
 * expo-sqlite's web VFS (AccessHandlePoolVFS) holds a pool of OPFS
 * FileSystemSyncAccessHandle objects. db.closeAsync() only closes the
 * SQLite connection — the pool keeps the handles, blocking other windows.
 *
 * We patch expo-sqlite (see patches/expo-sqlite+*.patch) to add a
 * `closeVFS` worker message that calls AccessHandlePoolVFS.close(),
 * releasing all OPFS handles. The patch exposes this as
 * globalThis.__expoSqliteCloseVFS().
 *
 * A window that opens, comes into view, or is asked to by the user makes a
 * claim. The best claim (see `outranks`) keeps the databases and every other
 * window hands them over, then waits: it takes them back when it comes into
 * view, when the user says so, or when the window that has them goes away.
 */
import { alert } from "@/lib/confirm";

interface Claim {
  visible: boolean;
  at: number;
  /** Settles two claims made in the same millisecond. */
  id: number;
}

type Message =
  | { type: "please-release"; claim: Claim }
  /** The databases are on their way, once the work on them is finished. */
  | { type: "closing" }
  | { type: "released" }
  /** The window with the databases went out of view or is closing. */
  | { type: "available"; claim: Claim };

const CHANNEL_NAME = "jiten-db-lock";
const RELEASE_TIMEOUT_MS = 300;
/** Leaves a window that just came into view the time to claim first. */
const TAKE_OFFERED_AFTER_MS = 1000;
/** Work with no statement for this long is over, or waiting for something else. */
const WORK_PAUSE_MS = 50;
const WORK_LIMIT_MS = 5000;
/** For a window that said it is closing. It may since have been frozen or have crashed. */
const CLOSING_TIMEOUT_MS = WORK_LIMIT_MS + 2000;

export const EDIT_REFUSED_MESSAGE =
  "A change you made in this window may not have been saved. Check it before you go on.";

export class DatabaseElsewhereError extends Error {
  constructor() {
    super("Jiten is open in another window, which has the database now");
    this.name = "DatabaseElsewhereError";
  }
}

/** Also as the cause of the error that Drizzle wraps around it. */
export function isElsewhereError(err: unknown): boolean {
  const cause = (err as { cause?: unknown } | null | undefined)?.cause;
  return err instanceof DatabaseElsewhereError || cause instanceof DatabaseElsewhereError;
}

let channel: BroadcastChannel | null = null;
/** This window's claim. None before its first open, or while another window has the databases. */
let claim: Claim | null = null;
/** The best claim heard of, this window's included: whoever has the databases, or gets them. */
let best: Claim | null = null;
let newestAt = 0;
let elsewhere = false;
let editRefused = false;

/** Callbacks to null out provider refs/state before VFS close */
const preReleaseCallbacks = new Set<() => void>();
const offeredCallbacks = new Set<() => void>();
const listeners = new Set<() => void>();

function runAll(callbacks: Set<() => void>) {
  for (const cb of Array.from(callbacks)) {
    try {
      cb();
    } catch (e) {
      console.error(e);
    }
  }
}

const isVisible = () => document.visibilityState === "visible";

/** Every window ranks two claims alike, so two of them never both win or both give up. */
function outranks(a: Claim, b: Claim): boolean {
  if (a.visible !== b.visible) return a.visible;
  return a.at !== b.at ? a.at > b.at : a.id > b.id;
}

/** Later than any claim seen, so moving the databases here works even if the clock went back. */
function makeClaim() {
  newestAt = Math.max(Date.now(), newestAt + 1);
  claim = { visible: isVisible(), at: newestAt, id: Math.random() };
  best = claim;
}

function post(message: Message) {
  getChannel().postMessage(message);
}

function getChannel(): BroadcastChannel {
  if (!channel) {
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = (event: MessageEvent<Message>) => receive(event.data);
    document.addEventListener("visibilitychange", () => {
      if (!isVisible()) offer();
    });
    window.addEventListener("pagehide", (event) => {
      offer();
      // Kept for the back button, where it cannot answer and the user cannot close it.
      if (event.persisted) closeAtOnce();
    });
  }
  return channel;
}

function receive(message: Message) {
  if (message.type === "released") {
    answered?.(0);
  } else if (message.type === "closing") {
    answered?.(CLOSING_TIMEOUT_MS);
  } else if (message.type === "available") {
    // Unless another window claimed them before this arrived.
    if (best?.id === message.claim.id) best = message.claim;
    followBest();
  } else if (message.type === "please-release") {
    newestAt = Math.max(newestAt, message.claim.at);
    if (claim && outranks(claim, message.claim)) {
      post({ type: "please-release", claim });
      return;
    }
    if (!best || outranks(message.claim, best)) best = message.claim;
    if (claim) handOver();
    if (closing) post({ type: "closing" });
    followBest();
  }
}

/** A waiting window in view takes the databases from one that is not. */
function followBest() {
  cancelTakeOffered();
  if (!elsewhere || !best || best.visible) return;
  takeOfferedTimer = setTimeout(() => {
    takeOfferedTimer = null;
    if (elsewhere && isVisible()) runAll(offeredCallbacks);
  }, TAKE_OFFERED_AFTER_MS);
}

// ─── Handing over ───

let closing: Promise<void> | null = null;
let handOvers = 0;
let closes = 0;

function handOver() {
  console.log("[web-lock] Handing over the databases");
  claim = null;
  handOvers += 1;
  elsewhere = true;
  // Null out provider refs/state synchronously
  runAll(preReleaseCallbacks);
  runAll(listeners);
  // The screens that go away now may save as they do, as the reader does.
  lastWorkAt = Date.now();
  closing ??= closeDatabases().finally(() => {
    closing = null;
    freezing = false;
    post({ type: "released" });
  });
}

/** Timers of a frozen page do not fire, so work under way there cannot be waited for. */
let freezing = false;
let stopWaiting: (() => void) | null = null;

function closeAtOnce() {
  if (!claim && !closing) return;
  freezing = true;
  if (claim) handOver();
  stopWaiting?.();
}

async function closeDatabases() {
  const started = Date.now();
  while (isWorking() && !freezing && Date.now() - started < WORK_LIMIT_MS) {
    await new Promise<void>((resolve) => {
      stopWaiting = resolve;
      setTimeout(resolve, WORK_PAUSE_MS);
    });
  }
  closes += 1;
  // An edit that was reported as saved goes with the transaction it landed in.
  if (transactions > 0) reportRefusedEdit();
  working = 0;
  transactions = 0;
  try {
    await (globalThis as any).__expoSqliteCloseVFS?.();
  } catch (e) {
    console.error("[web-lock] closeVFS error:", e);
  }
}

let working = 0;
let transactions = 0;
let lastWorkAt = 0;

const isWorking = () => working > 0 || Date.now() - lastWorkAt < WORK_PAUSE_MS;

/** Work on user.db that a hand-over lets finish, with whatever it goes on to do. */
export async function trackWork<T>(work: Promise<T>): Promise<T> {
  const cutOff = watchClose();
  working += 1;
  try {
    return await work;
  } finally {
    if (!cutOff()) working -= 1;
    lastWorkAt = Date.now();
  }
}

/** Counts as work until the result is called, however far apart its statements are. */
export function trackTransaction(): () => void {
  const cutOff = watchClose();
  working += 1;
  transactions += 1;
  return () => {
    if (cutOff()) return;
    working -= 1;
    transactions -= 1;
    lastWorkAt = Date.now();
  };
}

/** The result says whether the databases have been closed here since. */
export function watchClose(): () => boolean {
  const seen = closes;
  return () => closes !== seen;
}

/** As `watchClose`, but from the moment they are to be closed: nothing new should open then. */
export function watchHandOver(): () => boolean {
  const seen = handOvers;
  return () => handOvers !== seen;
}

/**
 * Register a synchronous callback to null out DB refs/state before VFS close.
 * These run synchronously before the async closeVFS call.
 * Returns unsubscribe.
 */
export function onReleaseRequested(cb: () => void): () => void {
  preReleaseCallbacks.add(cb);
  getChannel();
  return () => {
    preReleaseCallbacks.delete(cb);
  };
}

// ─── Taking ───

/** Told how much longer to wait for the window that has the databases. */
let answered: ((waitMs: number) => void) | null = null;
let asking: Promise<void> | null = null;

async function askForRelease() {
  await new Promise<void>((resolve) => {
    let timeout = setTimeout(resolve, RELEASE_TIMEOUT_MS);
    answered = (waitMs) => {
      clearTimeout(timeout);
      timeout = setTimeout(resolve, waitMs);
    };
    post({ type: "please-release", claim: claim! });
  });
  answered = null;
  // Taken back while still handing over: what is opened now must not be closed by that.
  await closing;
}

/**
 * Ask other windows to release before opening any DB. Both providers share the
 * same request. Throws if another window has the databases, or takes them meanwhile.
 */
export async function ensureLockAvailable(): Promise<void> {
  if (elsewhere) throw new DatabaseElsewhereError();
  if (!claim) makeClaim();
  asking ??= askForRelease().finally(() => {
    asking = null;
  });
  await asking;
  if (elsewhere) throw new DatabaseElsewhereError();
}

/**
 * Move the databases here, or confirm that they are. The caller then opens them.
 * True if an edit was refused here since they left.
 */
export function takeDatabase(): boolean {
  if (!claim && !elsewhere) return false; // nothing was ever opened here
  cancelTakeOffered();
  makeClaim();
  post({ type: "please-release", claim: claim! });
  const refused = editRefused;
  elsewhere = false;
  editRefused = false;
  runAll(listeners);
  return refused;
}

let takeOfferedTimer: ReturnType<typeof setTimeout> | null = null;

function offer() {
  if (!claim) return;
  claim.visible = false;
  post({ type: "available", claim });
}

function cancelTakeOffered() {
  if (takeOfferedTimer) clearTimeout(takeOfferedTimer);
  takeOfferedTimer = null;
}

/** Called in a visible window when the one with the databases went out of view. */
export function onDatabaseOffered(cb: () => void): () => void {
  offeredCallbacks.add(cb);
  return () => {
    offeredCallbacks.delete(cb);
  };
}

// ─── What the user is told ───

export function subscribeToHandOver(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export const isDatabaseElsewhere = () => elsewhere;
export const wasEditRefused = () => editRefused;

const NOT_AN_EDIT = [
  // The sync's notes and a rebuildable index.
  /\b(sync_meta|primitive_note_assoc)\b/i,
  // A batch that never began: its caller reports that.
  /^\s*(BEGIN|ROLLBACK|PRAGMA)\b/i,
  // A text the sync downloaded, and downloads again. A restore's has the id first.
  /^\s*UPDATE books SET raw_content = \? WHERE raw_content IS NULL AND id = \?\s*$/i,
  // One of a deleted book. The next sync drops it as well, or it goes along with the deletion, which is an edit.
  /^\s*UPDATE books SET raw_content = NULL\b/i,
  // The starter book's, which the library fills in each time it is shown.
  /^\s*UPDATE books SET raw_content = \?\s+WHERE is_default = 1 AND raw_content IS NULL\b/i,
  // Where the reader was: nothing the user could check or do again.
  /^\s*UPDATE books SET char_offset\b/i,
];

/** Refusals closer together than this are one piece of work, such as an import, going on. */
const SAME_WORK_MS = 1000;
let lastRefusedAt = 0;

export const isEdit = (sql: string) => !NOT_AN_EDIT.some((kind) => kind.test(sql));

export function reportRefusedWrite(sql: string) {
  if (isEdit(sql)) reportRefusedEdit();
}

/** For the read an edit starts with: a refused read is not otherwise reported. */
export async function startsEdit<T>(read: PromiseLike<T>): Promise<T> {
  try {
    return await read;
  } catch (err) {
    if (isElsewhereError(err)) reportRefusedEdit();
    throw err;
  }
}

export function reportRefusedEdit() {
  const alreadyTold = Date.now() - lastRefusedAt < SAME_WORK_MS;
  if (elsewhere) {
    editRefused = true;
    runAll(listeners);
  } else if (!alreadyTold) {
    alert("Change not saved", EDIT_REFUSED_MESSAGE);
  }
  // After the alert, which holds the page until it is closed.
  lastRefusedAt = Date.now();
}
