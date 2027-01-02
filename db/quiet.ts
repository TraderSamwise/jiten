/**
 * What the app asks of its databases on a phone, whichever package they are opened with. Both close
 * them as the app is loaded again, without a wait for a query on another thread, which crashes it.
 */
const QUIET_LIMIT_MS = 5_000;

const running = new Set<Promise<unknown>>();
let held: Promise<void> | null = null;
let letGo = () => {};

/** Settles once new work may start, or null if it may now. Ask again after it: it may be held anew. */
export const isHeld = () => held;

export function noteRunning<T>(work: Promise<T>): Promise<T> {
  running.add(work);
  const end = () => void running.delete(work);
  work.then(end, end);
  return work;
}

/** Runs `work` once nothing holds it back, and has a reload wait for it. */
export async function whenNotHeld<T>(work: () => Promise<T>): Promise<T> {
  while (held) await held;
  return noteRunning(work());
}

/**
 * Holds back what is new, and waits for what runs, but not for ever: a reload may be the way out of
 * what hangs. The result lets the databases go on, for when the app is not loaded again after all.
 */
export async function quietDatabases(limitMs = QUIET_LIMIT_MS): Promise<() => void> {
  held ??= new Promise((resolve) => (letGo = resolve));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => (timer = setTimeout(resolve, limitMs)));
  await Promise.race([Promise.allSettled(running), limit]);
  clearTimeout(timer);
  if (running.size > 0) console.warn(`[DB] ${running.size} still at work after ${limitMs} ms`);
  return () => {
    held = null;
    letGo();
  };
}
