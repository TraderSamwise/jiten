import { captureException } from "@/lib/sentry";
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

/** Where the rest has to go on if it fails. The next one who asks for it tries again. */
export function forgetPutAside() {
  try {
    recovery.phone?.forget();
  } catch (err) {
    console.warn("[Recovery] Could not delete what was put aside:", err);
    captureException(err, { tags: { type: "database" } });
  }
}
