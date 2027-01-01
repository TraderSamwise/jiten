import { isClosedUserDbConnectionError } from "@/db/db-errors";
import { alert } from "@/lib/confirm";

/** For a tap whose change the database refused. */
export function tellNotSaved(title: string, message: string, err: unknown) {
  console.error(`${title}:`, err);
  // Another window has the database, or its account has left: the user is told of that already.
  if (!isClosedUserDbConnectionError(err)) alert(title, message);
}
