import type { WrappedUserDb } from "./user-db";

/** What the recovery screen and a deletion need of a phone, whose driver has a file of its own. */
export interface PhoneRecovery {
  /** A connection beside that of the app, which ends with the app's pages. */
  open: () => Promise<{ db: WrappedUserDb; close: () => Promise<void> }>;
  /** Puts the database aside. All is as it was if it throws. */
  reset: () => Promise<void>;
  /** Deletes what resets have put aside. */
  forget: () => void;
  lacksRoom: () => Promise<boolean>;
}

/** Set by the provider of phones. */
export const recovery: { phone: PhoneRecovery | null } = { phone: null };
