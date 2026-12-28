import { useState, useCallback, useMemo, useRef } from "react";
import { useSync } from "@/db/sync-provider";
import { useUserDb } from "@/db/user-provider";
import { getUserDrizzle } from "@/db/drizzle";
import { useListsStore } from "@/stores/lists";
import {
  lastUsedListId,
  lastQuickActionEntryId,
  lastQuickActionKanjiLiteral,
  setLastUsedListId,
  setLastQuickActionEntryId,
  setLastQuickActionKanjiLiteral,
  addEntryToList,
  addKanjiToList,
} from "@/lib/quick-bookmark";

export function useQuickBookmark(entryId: number, isBookmarked: boolean) {
  const userDb = useUserDb();
  const { markDirty } = useSync();
  const drizzleDb = useMemo(() => (userDb ? getUserDrizzle(userDb) : null), [userDb]);
  const [popoverVisible, setPopoverVisible] = useState(false);
  const didAddDuringSession = useRef(false);

  const handlePress = useCallback(async () => {
    if (!drizzleDb || entryId === 0) return;

    // Double-tap on same entry → show modal
    if (lastQuickActionEntryId === entryId) {
      setLastQuickActionEntryId(null);
      didAddDuringSession.current = false;
      setPopoverVisible(true);
      return;
    }

    // First time in session, or that list has been deleted since → show modal
    const lists = useListsStore.getState().lists;
    if (lastUsedListId === null || !lists.some((list) => list.id === lastUsedListId)) {
      didAddDuringSession.current = false;
      setPopoverVisible(true);
      return;
    }

    if (!isBookmarked) {
      // Quick-add to last-used list
      await addEntryToList(drizzleDb, entryId, lastUsedListId);
      markDirty();
      setLastQuickActionEntryId(entryId);
    } else {
      // Already bookmarked → always show modal to unbookmark
      didAddDuringSession.current = false;
      setPopoverVisible(true);
    }
  }, [drizzleDb, entryId, isBookmarked, markDirty]);

  const handleLongPress = useCallback(() => {
    didAddDuringSession.current = false;
    setPopoverVisible(true);
  }, []);

  const dismissPopover = useCallback(() => {
    setPopoverVisible(false);
    // Only clear saved list if user didn't add during this modal session
    if (!didAddDuringSession.current) {
      setLastUsedListId(null);
    }
    setLastQuickActionEntryId(null);
  }, []);

  const onListToggled = useCallback((listId: string, added: boolean) => {
    if (added) {
      didAddDuringSession.current = true;
      setLastUsedListId(listId);
    } else {
      didAddDuringSession.current = false;
      setLastUsedListId(null);
    }
    setLastQuickActionEntryId(null);
  }, []);

  return { handlePress, handleLongPress, popoverVisible, dismissPopover, onListToggled };
}

export function useQuickBookmarkKanji(kanjiLiteral: string, isBookmarked: boolean) {
  const userDb = useUserDb();
  const { markDirty } = useSync();
  const drizzleDb = useMemo(() => (userDb ? getUserDrizzle(userDb) : null), [userDb]);
  const [popoverVisible, setPopoverVisible] = useState(false);
  const didAddDuringSession = useRef(false);

  const handlePress = useCallback(async () => {
    if (!drizzleDb || !kanjiLiteral) return;

    // Double-tap on same kanji → show modal
    if (lastQuickActionKanjiLiteral === kanjiLiteral) {
      setLastQuickActionKanjiLiteral(null);
      didAddDuringSession.current = false;
      setPopoverVisible(true);
      return;
    }

    // First time in session, or that list has been deleted since → show modal
    const lists = useListsStore.getState().lists;
    if (lastUsedListId === null || !lists.some((list) => list.id === lastUsedListId)) {
      didAddDuringSession.current = false;
      setPopoverVisible(true);
      return;
    }

    if (!isBookmarked) {
      // Quick-add to last-used list
      await addKanjiToList(drizzleDb, kanjiLiteral, lastUsedListId);
      markDirty();
      setLastQuickActionKanjiLiteral(kanjiLiteral);
    } else {
      // Already bookmarked → always show modal to unbookmark
      didAddDuringSession.current = false;
      setPopoverVisible(true);
    }
  }, [drizzleDb, kanjiLiteral, isBookmarked, markDirty]);

  const handleLongPress = useCallback(() => {
    didAddDuringSession.current = false;
    setPopoverVisible(true);
  }, []);

  const dismissPopover = useCallback(() => {
    setPopoverVisible(false);
    if (!didAddDuringSession.current) {
      setLastUsedListId(null);
    }
    setLastQuickActionKanjiLiteral(null);
  }, []);

  const onListToggled = useCallback((listId: string, added: boolean) => {
    if (added) {
      didAddDuringSession.current = true;
      setLastUsedListId(listId);
    } else {
      didAddDuringSession.current = false;
      setLastUsedListId(null);
    }
    setLastQuickActionKanjiLiteral(null);
  }, []);

  return { handlePress, handleLongPress, popoverVisible, dismissPopover, onListToggled };
}
