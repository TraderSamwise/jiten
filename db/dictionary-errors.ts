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

/** Lets it be known where its errors come from. Of a damaged `dictionary` the user is told. */
export function knowErrorsOf(db: SQLiteDatabase, isDictionary = false): SQLiteDatabase {
  const methods = db as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  for (const name of METHODS) {
    const run = methods[name]?.bind(db);
    if (!run) continue;
    methods[name] = async (...args) => {
      try {
        return await run(...args);
      } catch (err) {
        errors.add(Object(err));
        if (isDictionary && isDictionaryDamage(err)) tell?.(err);
        throw err;
      }
    };
  }
  return db;
}
