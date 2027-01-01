import { useCallback, useRef, useState } from "react";
import { useFocusEffect } from "@react-navigation/native";
import { useRouter } from "expo-router";
import { fetchText } from "@/db/sync-engine";
import { useSync } from "@/db/sync-provider";
import { useUserDb } from "@/db/user-provider";
import { startsEdit } from "@/db/web-lock";
import { alert } from "@/lib/confirm";
import { tellLibraryNotOpen } from "@/lib/not-open";
import {
  addDownloaded,
  addFromCloud,
  findDownloaded,
  setBookSaved,
  type DownloadedBook,
  type DownloadSource,
  type LibraryCopy,
  type SiteBook,
} from "@/lib/saved-books";

const BOOK_TEXT = { name: "books", pk: "id", col: "raw_content" };

export interface RemoteBook extends Omit<DownloadedBook, "source" | "rawContent"> {
  download: () => Promise<string>;
}

/**
 * Opening books of a site, and keeping them in the library, from a list of them.
 * What the list shows can be out of date: the limit on recent books drops
 * them, and a sync adds and removes them. So each action looks for itself.
 */
export function useDownloadedBooks(source: DownloadSource) {
  const userDb = useUserDb();
  const router = useRouter();
  const { triggerSync, tursoClient } = useSync();
  const [copies, setCopies] = useState<Map<string, LibraryCopy>>(new Map());
  const [downloading, setDownloading] = useState<ReadonlySet<string>>(new Set());
  /** The book to open once it is here: the last one tapped, while this screen is in view. */
  const toOpen = useRef<string | null>(null);
  const listed = useRef<SiteBook[]>([]);

  /** Look up which of the books in the list are in the library. */
  const lookUp = useCallback(
    async (books = listed.current) => {
      // The array stands for the request too: a later one has another.
      const request = (listed.current = [...books]);
      try {
        const found =
          userDb && request.length > 0
            ? await findDownloaded(userDb, source, request)
            : new Map<string, LibraryCopy>();
        if (request === listed.current) setCopies(found);
      } catch (err) {
        // The list then marks no book as saved, and an action looks for itself.
        console.error("[Reader] looking up downloaded books FAILED:", err);
      }
    },
    [userDb, source],
  );

  useFocusEffect(
    useCallback(() => {
      lookUp();
      return () => {
        toOpen.current = null;
      };
    }, [lookUp]),
  );

  const fetchAndAdd = useCallback(
    async ({ download, ...book }: RemoteBook, saved: 0 | 1): Promise<LibraryCopy> => {
      if (!userDb) throw new Error("The library is not open.");
      setDownloading((prev) => new Set(prev).add(book.sourceId));
      try {
        const textOf = (id: string) => fetchText(tursoClient!, BOOK_TEXT, id);
        const copy =
          (tursoClient && (await addFromCloud(userDb, source, book, saved, textOf))) ||
          (await addDownloaded(userDb, { ...book, source, rawContent: await download() }, saved));
        triggerSync();
        return copy;
      } finally {
        lookUp();
        setDownloading((prev) => new Set([...prev].filter((id) => id !== book.sourceId)));
      }
    },
    [userDb, source, tursoClient, triggerSync, lookUp],
  );

  /** Read a book, downloaded as a preview if it is not in the library. */
  const open = useCallback(
    async (book: RemoteBook) => {
      if (!userDb) return tellLibraryNotOpen("Download failed");
      toOpen.current = book.sourceId;
      try {
        const known = await startsEdit(findDownloaded(userDb, source, [book]));
        const copy = known.get(book.sourceId) ?? (await fetchAndAdd(book, 0));
        if (toOpen.current === book.sourceId) router.push(`/reader/${copy.id}`);
      } catch (err) {
        alert("Download failed", err instanceof Error ? err.message : "Unknown error");
      }
    },
    [userDb, source, router, fetchAndAdd],
  );

  /** Fetch the text of today. The copy with the older one stays, with the place in it. */
  const downloadAgain = useCallback(
    async (book: RemoteBook) => {
      if (!userDb) return tellLibraryNotOpen("Download failed");
      try {
        const known = await startsEdit(findDownloaded(userDb, source, [book]));
        const saved = known.get(book.sourceId)?.saved ?? 0;
        // As if the older copy were of another book.
        await fetchAndAdd({ ...book, numberedAt: book.revisedAt }, saved);
      } catch (err) {
        alert("Download failed", err instanceof Error ? err.message : "Unknown error");
      }
    },
    [userDb, source, fetchAndAdd],
  );

  /** Put a book in the library, or take it out. */
  const save = useCallback(
    async (book: RemoteBook, saved: 0 | 1) => {
      if (!userDb) return tellLibraryNotOpen(saved ? "Import failed" : "Not removed");
      try {
        const known = await startsEdit(findDownloaded(userDb, source, [book]));
        const copy = known.get(book.sourceId);
        if (copy) {
          await setBookSaved(userDb, copy.id, saved);
          triggerSync();
        } else if (saved) {
          await fetchAndAdd(book, 1);
        }
      } catch (err) {
        const title = saved ? "Import failed" : "Not removed";
        alert(title, err instanceof Error ? err.message : "Unknown error");
      }
      lookUp();
    },
    [userDb, source, triggerSync, fetchAndAdd, lookUp],
  );

  return { copies, downloading, lookUp, open, downloadAgain, save };
}
