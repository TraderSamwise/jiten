import type { SQLiteDatabase } from "expo-sqlite";

const METHODS = [
  "getAllAsync",
  "getFirstAsync",
  "runAsync",
  "execAsync",
  "prepareAsync",
] as const satisfies (keyof SQLiteDatabase)[];

/** Not "malformed" alone, as JSON and FTS have errors of their own that say so. */
const IS_DAMAGE = /malformed database schema|disk image is malformed|not a database/i;

const errors = new WeakSet<object>();
let tell: ((err: unknown) => void) | null = null;

const fileWork: string[] = [];

/** What was done with the files lately, for the log of one that turns out to be damaged. */
export function noteFileWork(what: string): void {
  fileWork.push(`${new Date().toISOString()} ${what}`);
  if (fileWork.length > 12) fileWork.shift();
}

/** From a file that was downloaded. On web SQLite words it as it does for the user's database. */
export const isDictionaryError = (err: unknown) => errors.has(Object(err));

export const isDictionaryDamage = (err: unknown) =>
  isDictionaryError(err) && IS_DAMAGE.test(String(err));

/** Hears of it also where the page that asked catches the error, as most do. */
export function onDictionaryDamage(listener: (err: unknown) => void): () => void {
  tell = listener;
  return () => {
    tell = null;
  };
}

/** Which file it is, and what was done with the files before. Not for an error of another kind. */
export function logDamage(file: string, err: unknown): void {
  if (IS_DAMAGE.test(String(err)))
    console.error(`[DB] The file "${file}" is damaged.`, [...fileWork]);
}

/**
 * Lets it be known where its errors come from. Of a damaged dictionary the user is told. Any
 * damaged `file` is logged once.
 */
export function knowErrorsOf(db: SQLiteDatabase, file: string): SQLiteDatabase {
  let isLogged = false;
  const methods = db as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  for (const name of METHODS) {
    const run = methods[name]?.bind(db);
    if (!run) continue;
    methods[name] = async (...args) => {
      try {
        return await run(...args);
      } catch (err) {
        errors.add(Object(err));
        if (isDictionaryDamage(err)) {
          if (!isLogged) logDamage(file, err);
          isLogged = true;
          if (file === "dictionary") tell?.(err);
        }
        throw err;
      }
    };
  }
  return db;
}
