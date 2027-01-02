import { bookTextsOf } from "@/db/sync-engine";
import { useSync } from "@/db/sync-provider";
import { useUserDb } from "@/db/user-provider";
import { addImported } from "@/lib/saved-books";

/** Stores the text of an imported file, and gives the id of the book, which can have been here before. */
export function useStoreBook() {
  const userDb = useUserDb();
  const { triggerSync, syncStatus, tursoClient } = useSync();

  async function textOf(bookId: string) {
    if (!tursoClient) throw new Error("There is no connection to the cloud.");
    return bookTextsOf(tursoClient)(bookId);
  }

  return async (fileName: string, text: string): Promise<string> => {
    if (!userDb) throw new Error("The library is not open.");
    const id = await addImported(
      userDb,
      fileName,
      text,
      syncStatus === "disabled" ? undefined : textOf,
    );
    triggerSync();
    return id;
  };
}
