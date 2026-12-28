import { useSyncExternalStore } from "react";

/** Most accounts are gone before this, and a notice would only flash. */
const NOTICE_AFTER_MS = 500;

let waiting = 0;
const listeners = new Set<() => void>();
const count = (change: number) => {
  waiting += change;
  listeners.forEach((tell) => tell());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Waits until the last account's database has closed, and has the banner say so if that is long. */
export async function waitForLastAccount(closed: Promise<void>): Promise<void> {
  let isLong = false;
  const timer = setTimeout(() => {
    isLong = true;
    count(1);
  }, NOTICE_AFTER_MS);
  try {
    await closed;
  } finally {
    clearTimeout(timer);
    if (isLong) count(-1);
  }
}

/** Whether this account has no database yet because the last one is still at work in it. */
export const useIsWaitingForLastAccount = () =>
  useSyncExternalStore(
    subscribe,
    () => waiting > 0,
    () => false,
  );
