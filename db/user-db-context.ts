import { createContext, useContext } from "react";
import type { WrappedUserDb } from "./user-db";

/** Null until the database is open and, for the screens, known to be this account's. */
export const UserDbContext = createContext<WrappedUserDb | null>(null);

export function useUserDb(): WrappedUserDb | null {
  return useContext(UserDbContext);
}

/** Whether it may still open. Not so once an error is on the screen, or the user went on without it. */
export const IsUserDbOpeningContext = createContext(false);
