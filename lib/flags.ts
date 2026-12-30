/**
 * Parts of the app that are off unless they are turned on for everybody, here, or for one
 * account, in the public metadata of its Clerk user, which only the server and Clerk's
 * dashboard can write: `{ "flags": { "rtk": true } }`. The app asks `isFeatureOn()` or
 * `useFeature()` (`stores/flags.ts`), the server `isOnFor()`.
 */
const FLAGS = ["rtk", "syosetu"] as const;
export type Flag = (typeof FLAGS)[number];

/** Signed in or not. */
export const EVERYONE: Record<Flag, boolean> = { rtk: false, syosetu: false };

/** The flags of an account, by its public metadata. */
export function flagsIn(publicMetadata: unknown): Flag[] {
  const flags = (publicMetadata as { flags?: Record<string, unknown> } | null | undefined)?.flags;
  return FLAGS.filter((flag) => flags?.[flag] === true);
}

export const isOnFor = (flag: Flag, accountFlags: readonly Flag[]): boolean =>
  EVERYONE[flag] || accountFlags.includes(flag);
