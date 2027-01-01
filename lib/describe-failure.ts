import { isClosedUserDbConnectionError } from "@/db/db-errors";
import { reasonOf } from "./reason-of";

/**
 * For a page that could not read what it shows. Null if the database is on its way to another account
 * or window, as it loads anew then.
 */
export const describeLoadFailure = (err: unknown, what = "The list"): string | null =>
  isClosedUserDbConnectionError(err) ? null : `${what} could not be loaded: ${reasonOf(err)}`;
