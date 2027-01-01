/**
 * When to ask again after the cloud had no room for the account, or took no more requests. That can
 * last until the month is over, so each time it waits twice as long. Kept in the database, or every
 * start of the app would ask, and say so, once more.
 */
import { getSyncMeta, setSyncMeta } from "./sync-local";
import type { WrappedUserDb } from "./user-db";

const KEY = "sync_unavailable";
const FIRST_WAIT_MS = 60_000;
const LONGEST_WAIT_MS = 6 * 60 * 60_000;

export interface Backoff {
  until: number;
  waitMs: number;
  /** The user was told, which is once until a sync gets through or a deletion reaches the cloud. */
  isTold: boolean;
}

/** More is left than it waits only if the clock was set back. */
export function isTooEarly(backoff: Backoff | null): boolean {
  const left = backoff ? backoff.until - Date.now() : 0;
  return left > 0 && left <= backoff!.waitMs;
}

/** Not longer than before if the user `asked`, as they may ask often. */
export function nextBackoff(before: Backoff | null, isTold: boolean, asked: boolean): Backoff {
  const longer = Math.min(2 * (before?.waitMs ?? 0), LONGEST_WAIT_MS) || FIRST_WAIT_MS;
  const waitMs = (asked && before?.waitMs) || longer;
  return { until: Date.now() + waitMs, waitMs, isTold: isTold || !!before?.isTold };
}

export async function readBackoff(db: WrappedUserDb): Promise<Backoff | null> {
  const noted = await getSyncMeta(db, KEY);
  return noted ? JSON.parse(noted) : null;
}

export const noteBackoff = (db: WrappedUserDb, backoff: Backoff | null): Promise<unknown> =>
  backoff
    ? setSyncMeta(db, KEY, JSON.stringify(backoff))
    : db.runAsync("DELETE FROM sync_meta WHERE key = ?", [KEY]);
