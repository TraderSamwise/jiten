import { isClosedUserDbConnectionError, isStorageFullError, isUserDbError } from "@/db/db-errors";
import { STORAGE_FULL_MESSAGE, wasStorageFullTold } from "@/db/storage-full";
import { alert } from "@/lib/confirm";

/** For a tap whose change was not stored. Most errors of the database are told where it gives them. */
export function tellNotSaved(title: string, message: string, err: unknown, since: number) {
  console.error(`${title}:`, err);
  // Another window has the database, or its account has left: the user is told of that already.
  if (isClosedUserDbConnectionError(err)) return;
  if (isStorageFullError(err)) {
    // That is told only once in a while, and a tap wants an answer each time.
    if (!wasStorageFullTold(since)) alert(title, STORAGE_FULL_MESSAGE);
  } else if (!isUserDbError(err)) alert(title, message);
}
