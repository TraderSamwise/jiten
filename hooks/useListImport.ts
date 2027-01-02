import { useState } from "react";
import { isClosedUserDbConnectionError } from "@/db/db-errors";
import { useSync } from "@/db/sync-provider";
import { useUserDb } from "@/db/user-provider";
import { isElsewhereError } from "@/db/web-lock";
import { alert, confirm } from "@/lib/confirm";
import { countOf, describeCount } from "@/lib/describe-count";
import { importListToDb, parseListImport } from "@/lib/list-transfer";
import { useBookmarkStore } from "@/stores/bookmarks";

export function tellListNotImported(err: unknown) {
  if (isClosedUserDbConnectionError(err) && !isElsewhereError(err))
    alert("List not imported", "The account changed before the import began.");
  else alert("Import Error", String(err instanceof Error ? err.message : err));
}

/** The import of a list file, the same whether it was picked or opened from outside the app. */
export function useListImport(onStored?: () => Promise<void>) {
  const userDb = useUserDb();
  const { triggerSync, withoutSync } = useSync();
  /** How much is stored, from 0 to 1, while it is. */
  const [importing, setImporting] = useState<number | null>(null);

  /** Asks, and stores what the file says. Gives the id of the new list, or null without one to open. */
  async function importList(json: string): Promise<string | null> {
    if (!userDb) throw new Error("Your lists are not open.");
    const data = parseListImport(json);

    const hasStudyHistory =
      !!data.studyHistory?.srsCards?.length ||
      !!data.simpleSrsData?.cards?.length ||
      // Of a list studied in order that is all there is.
      !!(data.studyHistory ?? data.simpleSrsData)?.studyPosition;
    let importStudy = false;

    const kanji = data.entries.filter((entry) => "kanjiLiteral" in entry).length;
    const name = data.list.name.length > 100 ? `${data.list.name.slice(0, 100)}…` : data.list.name;
    let message = `"${name}" — ${describeCount(data.entries.length, kanji)}`;
    if (hasStudyHistory) {
      message += `\n\nThis file includes study progress. Import it?`;
    }

    const ok = await confirm("Import List", message);
    if (!ok) return null;

    const unread = data.unreadableCards
      ? `\n\nThe progress of ${countOf(data.unreadableCards, "word")} cannot be read, and is left out.`
      : "";
    if (hasStudyHistory) {
      importStudy = await confirm(
        "Study Progress",
        `Include SRS cards and review history?${unread}`,
      );
    } else if (unread) alert("Study Progress", unread.trim());

    setImporting(0);
    try {
      const newListId = await withoutSync(() =>
        importListToDb(userDb, data, importStudy, setImporting),
      );

      // The list is stored, so what fails from here on is not the import.
      try {
        await onStored?.();
        await useBookmarkStore.getState().load(userDb);
      } catch (err) {
        console.warn("could not load the lists after an import:", err);
        // Its account has left, and the next one has no such list to be shown.
        if (isClosedUserDbConnectionError(err)) return null;
      }
      triggerSync();
      return newListId;
    } finally {
      setImporting(null);
    }
  }

  return { importList, importing };
}
