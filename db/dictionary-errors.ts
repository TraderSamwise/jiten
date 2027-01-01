import type { SQLiteDatabase } from "expo-sqlite";
import { isDamage } from "./install-db-file";

const METHODS = [
  "getAllAsync",
  "getFirstAsync",
  "runAsync",
  "execAsync",
  "prepareAsync",
] as const satisfies (keyof SQLiteDatabase)[];

const errors = new WeakSet<object>();
let tell: ((err: unknown) => void) | null = null;
/** For `knowErrorsOf()` the dictionary: the user is told. */
export const tellOfDamage = (err: unknown) => tell?.(err);

/** From a file that was downloaded. On web SQLite words it as it does for the user's database. */
export const isDictionaryError = (err: unknown) => errors.has(Object(err));

export const isDictionaryDamage = (err: unknown) => isDictionaryError(err) && isDamage(err);

/** Hears of it also where the page that asked catches the error, as most do. */
export function onDictionaryDamage(listener: (err: unknown) => void): () => void {
  tell = listener;
  return () => {
    tell = null;
  };
}

/** Lets it be known where its errors come from, and that it is damaged. */
export function knowErrorsOf(db: SQLiteDatabase, onDamage: (err: unknown) => void): SQLiteDatabase {
  const methods = db as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  for (const name of METHODS) {
    const run = methods[name]?.bind(db);
    if (!run) continue;
    methods[name] = async (...args) => {
      try {
        return await run(...args);
      } catch (err) {
        errors.add(Object(err));
        if (isDamage(err)) onDamage(err);
        throw err;
      }
    };
  }
  return db;
}
