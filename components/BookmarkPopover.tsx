import React, { useEffect, useMemo, useRef, useState } from "react";
import { Dimensions, Modal, ScrollView, View, TextInput } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DialogBackground } from "@/components/ui/dialog";
import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import type { WrappedUserDb } from "@/db/user-db";
import { useUserDb } from "@/db/user-provider";
import { getUserDrizzle } from "@/db/drizzle";
import { useCreateList } from "@/hooks/useCreateList";
import { parseListRow } from "@/stores/lists";
import { Plus, Check, FolderOpen } from "@/lib/icons";
import {
  addEntryToList,
  removeEntryFromList,
  addKanjiToList,
  removeKanjiFromList,
} from "@/lib/quick-bookmark";
import { placeMenu, type MenuButton } from "@/lib/menu-place";
import { isListShown } from "@/lib/list-scope";
import { isEphemeralListId } from "@/lib/smart-review";
import { useSync } from "@/db/sync-provider";
import type { WordList } from "@/db/types";

const BORDER = 1;

interface BookmarkPopoverProps {
  visible: boolean;
  onClose: () => void;
  entryId?: number;
  kanjiLiteral?: string;
  /** The button it belongs to. */
  button?: MenuButton;
  onListToggled?: (listId: string, added: boolean) => void;
}

export function BookmarkPopover({
  visible,
  onClose,
  entryId,
  kanjiLiteral,
  button,
  onListToggled,
}: BookmarkPopoverProps) {
  const insets = useSafeAreaInsets();
  // Remember the last button so the popover doesn't snap during fade-out
  const lastButtonRef = useRef(button);
  if (button) lastButtonRef.current = button;
  const inHeader = { top: insets.top, bottom: insets.top + 40, right: 8 };
  const userDb = useUserDb();
  const drizzleDb = useMemo(() => (userDb ? getUserDrizzle(userDb) : null), [userDb]);
  const { markDirty } = useSync();
  const [lists, setLists] = useState<WordList[]>([]);
  const [membershipMap, setMembershipMap] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [showNewList, setShowNewList] = useState(false);
  const [newListName, setNewListName] = useState("");
  const { create, creating, canCreate } = useCreateList();
  // Then that of the dialog itself: older Androids leave the navigation bar out of the first.
  const [windowHeight, setWindowHeight] = useState(() => Dimensions.get("window").height);
  const [headerHeight, setHeaderHeight] = useState(0);
  const [listsHeight, setListsHeight] = useState(0);

  const isKanji = kanjiLiteral != null;

  useEffect(() => {
    if (!visible || !userDb) return;
    // The ticks still here are from when it was last open.
    setLists([]);
    setLoading(true);
    loadData().finally(() => setLoading(false));
  }, [visible, userDb]);

  async function loadData() {
    if (!userDb) return;
    const allLists = await userDb.getAllAsync<WordList>(
      `SELECT * FROM lists WHERE is_default = 0 AND deleted_at IS NULL AND ${isListShown("lists.id")}
       ORDER BY name`,
    );
    const memberships = await readMemberships(userDb);
    // Together: a list shown before its tick is a list that a tap adds to twice.
    setMembershipMap(memberships);
    setLists(allLists.filter((list) => !isEphemeralListId(list.id)).map(parseListRow));
  }

  async function readMemberships(db: WrappedUserDb): Promise<Set<string>> {
    const rows = await db.getAllAsync<{ list_id: string }>(
      `SELECT list_id FROM list_entries
       WHERE ${isKanji ? "kanji_literal = ?" : "entry_id = ? AND kanji_literal IS NULL"} AND deleted_at IS NULL`,
      [isKanji ? kanjiLiteral : (entryId ?? null)],
    );
    return new Set(rows.map((row) => row.list_id));
  }

  /**
   * The tick moves first and the write follows it.
   *
   * Saving is several statements against the user database, and this row is
   * what the finger is on — waiting for them is what made it feel slow. If
   * the write fails the tick shows what was stored, and the database wrapper reports it.
   */
  async function toggleList(listId: string) {
    if (!userDb || !drizzleDb) return;
    const adding = !membershipMap.has(listId);

    setMembershipMap((prev) => {
      const next = new Set(prev);
      if (adding) next.add(listId);
      else next.delete(listId);
      return next;
    });
    onListToggled?.(listId, adding);

    try {
      if (adding) {
        if (isKanji) await addKanjiToList(drizzleDb, kanjiLiteral!, listId);
        else if (entryId != null) await addEntryToList(drizzleDb, entryId, listId);
      } else {
        if (isKanji) await removeKanjiFromList(drizzleDb, kanjiLiteral!, listId);
        else if (entryId != null) await removeEntryFromList(drizzleDb, entryId, listId);
      }
    } catch (err) {
      const stored = await readMemberships(userDb).catch(() => null);
      const holds = stored ? stored.has(listId) : !adding;
      setMembershipMap((prev) => {
        const next = new Set(prev);
        if (holds) next.add(listId);
        else next.delete(listId);
        return next;
      });
      if (holds !== adding) onListToggled?.(listId, holds);
      throw err;
    } finally {
      markDirty();
    }
  }

  async function handleCreateList() {
    const list = await create(newListName);
    if (!list) return;
    markDirty();
    setLists((prev) => [...prev, list].sort((a, b) => a.name.localeCompare(b.name)));
    setNewListName("");
    setShowNewList(false);
    // It was made for this word.
    await toggleList(list.id);
  }

  const place = placeMenu({
    button: button ?? lastButtonRef.current ?? inHeader,
    height: headerHeight + listsHeight + 2 * BORDER,
    windowHeight,
    insets,
  });

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      aria-label="Add to list"
    >
      <View className="flex-1" onLayout={(e) => setWindowHeight(e.nativeEvent.layout.height)}>
        {/* Popover content */}
        <View
          style={place}
          className="absolute z-10 w-64 rounded-xl border border-border bg-background shadow-lg"
        >
          {/* Not in what scrolls, which could take the first focus in Chrome. */}
          <View onLayout={(e) => setHeaderHeight(e.nativeEvent.layout.height)}>
            {showNewList ? (
              <View className="flex-row items-center gap-2 px-3 py-2 border-b border-border">
                <TextInput
                  className="min-w-0 flex-1 min-h-9 rounded-lg border border-border bg-background px-2 py-0 text-sm text-foreground placeholder:text-muted-foreground"
                  placeholder="List name..."
                  accessibilityLabel="List name"
                  value={newListName}
                  onChangeText={setNewListName}
                  editable={!creating}
                  onSubmitEditing={handleCreateList}
                  autoFocus
                />
                <Pressable onPress={handleCreateList} disabled={!canCreate} className="px-2 py-1">
                  <Text className="text-sm font-medium text-primary">
                    {creating ? "Creating..." : "Create"}
                  </Text>
                </Pressable>
              </View>
            ) : (
              <Pressable
                onPress={() => setShowNewList(true)}
                className="flex-row items-center gap-2 px-3 py-3 border-b border-border"
              >
                <Plus size={16} className="text-primary" />
                <Text className="text-sm font-medium text-primary">New List...</Text>
              </Pressable>
            )}
          </View>

          <ScrollView
            onContentSizeChange={(_width, height) => setListsHeight(height)}
            keyboardShouldPersistTaps="handled"
            alwaysBounceVertical={false}
          >
            {lists.map((list) => {
              const isMember = membershipMap.has(list.id);
              return (
                <Pressable
                  key={list.id}
                  onPress={() => toggleList(list.id)}
                  selected={isMember}
                  className="flex-row items-center gap-2 px-3 py-3"
                >
                  <FolderOpen size={16} className="text-muted-foreground" />
                  <Text className="flex-1 text-sm text-foreground" numberOfLines={1}>
                    {list.name}
                  </Text>
                  {isMember && <Check size={16} className="text-primary" />}
                </Pressable>
              );
            })}

            {lists.length === 0 && !loading && (
              <View className="px-3 py-4">
                <Text className="text-sm text-muted-foreground text-center">No lists yet</Text>
              </View>
            )}
          </ScrollView>
        </View>
        <DialogBackground onPress={onClose} isOnlyWayOut />
      </View>
    </Modal>
  );
}
