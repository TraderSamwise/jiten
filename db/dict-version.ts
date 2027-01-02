/**
 * Two-tier dictionary versioning:
 *
 * DICT_BASE_VERSION — the version of the published dictionary.db file.
 *   Bump this only when a full re-download is required (large schema changes,
 *   rebuilt audio, new data imports that can't be expressed as SQL).
 *   Must match the version in the published dict-manifest.json.
 *
 * DICT_VERSION — the effective version after client-side migrations.
 *   Bump this (ahead of DICT_BASE_VERSION) when adding lightweight
 *   client-side SQL migrations (ADD COLUMN, small data updates).
 *   Client migrations bridge the gap from DICT_BASE_VERSION to DICT_VERSION.
 *
 *   Until it has the new one, a phone goes on with the dictionary that it has, if that is older.
 *   So what reads something new must do without it.
 *
 * Invariant: DICT_VERSION >= DICT_BASE_VERSION
 *
 * Used by:
 *   - db/provider.tsx            (says that an older dictionary needs an update)
 *   - db/dict-client-migrations  (applies migrations from base → DICT_VERSION)
 *   - scripts/build-dictionary.ts (gives new audio a version above it)
 *   - scripts/publish-dict.mjs   (refuses a dictionary below the base version)
 *   - scripts/check-dict-version.sh (compares base version against published)
 */
export const DICT_BASE_VERSION = 23;
export const DICT_VERSION = 27;

/**
 * The audio from before it had a version of its own, and that of a manifest that names none.
 * Apps from then store the dictionary's version with it, so changed audio takes a number above
 * those of the audio and of every dictionary published before it.
 */
export const FIRST_AUDIO_VERSION = 23;

/** For changed audio. */
export const nextAudioVersion = (published: { version: number; audioVersion?: number }): number =>
  Math.max(published.version, published.audioVersion ?? FIRST_AUDIO_VERSION) + 1;
