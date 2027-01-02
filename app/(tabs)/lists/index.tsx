import React, { useEffect, useState, useRef, useCallback } from "react";
import {
  View,
  ScrollView,
  TextInput,
  Platform,
  InteractionManager,
  RefreshControl,
} from "react-native";
import Animated, { useSharedValue, useAnimatedStyle, withTiming } from "react-native-reanimated";
import { useFocusEffect, useRouter } from "expo-router";
import * as DocumentPicker from "expo-document-picker";
import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { PressableCard, CardTitle, CardDescription } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { SwipeableRow, type SwipeAction } from "@/components/SwipeableRow";
import { Pencil, Trash2, ChevronDown, BarChart3 } from "@/lib/icons";
import { confirm, alert } from "@/lib/confirm";
import { useUserDb } from "@/db/user-provider";
import { useListsStore } from "@/stores/lists";
import { useBookmarkStore } from "@/stores/bookmarks";
import { useCreateList } from "@/hooks/useCreateList";
import { REFRESH_QUESTION, runSyncChoice } from "@/lib/sync-choice";
import { deleteList } from "@/lib/delete-list";
import { decodeText } from "@/lib/decode-text";
import { countOf, describeCount } from "@/lib/describe-count";
import { readPickedFile } from "@/lib/read-picked-file";
import { inLearningOrder } from "@/lib/seed-default-lists";
import { changeList } from "@/lib/study-place";
import { getUserDrizzle } from "@/db/drizzle";
import { parseListImport, importListToDb } from "@/lib/list-transfer";
import { LoadFailed } from "@/components/LoadFailed";
import { StudyProgressBar } from "@/components/ProgressBar";
import { PreparingLists } from "@/components/BuiltInLists";
import { useBuiltInLists } from "@/hooks/useBuiltInLists";
import { useDueCounts } from "@/hooks/useDueCounts";
import { isClosedUserDbConnectionError } from "@/db/db-errors";
import { isElsewhereError } from "@/db/web-lock";
import { useSync, type SyncChoice } from "@/db/sync-provider";
import { SyncChoiceModal } from "@/components/SyncChoiceModal";
import type { WordList } from "@/db/types";
import { useSidePadding } from "@/lib/use-container-width";

/** Of a list file. One of 10,000 words with a dozen reviews each would have about half of this. */
const MOST_BYTES = 50_000_000;

export default function ListsIndexScreen() {
  const side = useSidePadding("list");
  const rowSide = useSidePadding("list", "px-4");
  const router = useRouter();
  const userDb = useUserDb();
  const builtIn = useBuiltInLists();
  const lists = useListsStore((s) => s.lists);
  const { dueIn, failure: dueFailure, countAgain } = useDueCounts();
  const removeList = useListsStore((s) => s.removeList);
  const updateList = useListsStore((s) => s.updateList);
  const { triggerSync, withoutSync, markDirty, isDirty, syncWithChoice, syncStatus } = useSync();
  const [showCreate, setShowCreate] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [showSyncChoice, setShowSyncChoice] = useState(false);
  const [newName, setNewName] = useState("");
  const { create, creating, canCreate } = useCreateList();
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  /** The list whose new name is being stored, which can take as long as a restore. */
  const [savingNameOf, setSavingNameOf] = useState<string | null>(null);
  const renameInputRef = useRef<TextInput>(null);
  const [importing, setImporting] = useState<number | null>(null);
  /** Null, drawn as closed, until the user or the page opens or closes them. */
  const [defaultsExpanded, setDefaultsExpanded] = useState<boolean | null>(null);
  /** Not while they are closed: a screen reader and the Tab key would still find them. */
  const [areDefaultsDrawn, setAreDefaultsDrawn] = useState(false);
  const animatedMaxHeight = useSharedValue(0);
  const chevronRotation = useSharedValue(0);

  const customLists = lists.filter((l) => !l.isDefault);
  const defaultLists = inLearningOrder(lists.filter((l) => l.isDefault));
  // About what the cards need, until they are laid out: large text and progress bars need more.
  const [defaultsHeight, setDefaultsHeight] = useState(0);
  const expandedMaxHeight = Math.max(8 + defaultLists.length * 80, defaultsHeight);

  const toggleDefaults = useCallback(() => {
    const next = !defaultsExpanded;
    setDefaultsExpanded(next);
    chevronRotation.value = withTiming(next ? 180 : 0, { duration: 250 });
    if (next) {
      setAreDefaultsDrawn(true);
      animatedMaxHeight.value = withTiming(expandedMaxHeight, { duration: 250 });
    } else {
      animatedMaxHeight.value = withTiming(0, { duration: 250 });
    }
  }, [defaultsExpanded, expandedMaxHeight]);
  useEffect(() => {
    if (defaultsExpanded !== false) return;
    const timer = setTimeout(() => setAreDefaultsDrawn(false), 300); // once they have closed
    return () => clearTimeout(timer);
  }, [defaultsExpanded]);
  // More can come while they are open, as the lessons do with the course.
  useEffect(() => {
    if (defaultsExpanded)
      animatedMaxHeight.value = withTiming(expandedMaxHeight, { duration: 250 });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- toggling has its own animation
  }, [expandedMaxHeight]);

  // Without lists of their own the user would find an empty page. A sync may be bringing them.
  const hasOnlyDefaults =
    (builtIn.isReady || builtIn.failure !== null) &&
    syncStatus !== "syncing" &&
    customLists.length === 0 &&
    defaultLists.length > 0;
  useEffect(() => {
    if (hasOnlyDefaults && defaultsExpanded === null) toggleDefaults();
  }, [hasOnlyDefaults, defaultsExpanded, toggleDefaults]);

  const handleRefresh = useCallback(async () => {
    countAgain();
    if (syncStatus === "disabled") {
      // Not signed in — just reload from DB
      await loadLists();
      return;
    }
    if (isDirty) {
      setShowSyncChoice(true);
      return;
    }
    setRefreshing(true);
    await triggerSync(true);
    await loadLists();
    await useBookmarkStore.getState().load(userDb!);
    setRefreshing(false);
  }, [syncStatus, isDirty, triggerSync, userDb]);

  const handleSyncChoice = useCallback(
    async (choice: SyncChoice) => {
      setShowSyncChoice(false);
      setRefreshing(true);
      await runSyncChoice(async () => {
        try {
          await syncWithChoice(choice);
        } finally {
          await loadLists();
          await useBookmarkStore.getState().load(userDb!);
        }
      });
      setRefreshing(false);
    },
    [syncWithChoice, userDb],
  );

  const animatedContainerStyle = useAnimatedStyle(() => ({
    maxHeight: animatedMaxHeight.value,
    overflow: "hidden" as const,
  }));

  const chevronStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${chevronRotation.value}deg` }],
  }));

  useEffect(() => {
    // Otherwise they are loaded once the built-in ones are made.
    if (!builtIn.isReady) return;
    const task = InteractionManager.runAfterInteractions(loadLists);
    return () => task.cancel();
  }, [userDb]);

  // Back from a session, the bars are to show what was learned there.
  useFocusEffect(
    useCallback(() => {
      const { listsLoaded, loadProgress } = useListsStore.getState();
      if (!userDb || !listsLoaded) return;
      loadProgress(userDb).catch((err) => {
        if (!isClosedUserDbConnectionError(err))
          console.warn("could not read how far the lists are studied:", err);
      });
    }, [userDb]),
  );

  async function loadLists() {
    if (userDb) await useListsStore.getState().load(userDb);
  }

  async function handleCreateList() {
    if (!(await create(newName))) return;
    setNewName("");
    setShowCreate(false);
    triggerSync();
  }

  function handleRenameStart(item: WordList) {
    setRenamingId(item.id);
    setRenameValue(item.name);
    setTimeout(() => renameInputRef.current?.focus(), 50);
  }

  async function handleRenameSubmit(id: string) {
    if (savingNameOf === id) return;
    if (!renameValue.trim() || !userDb) {
      setRenamingId(null);
      return;
    }
    setSavingNameOf(id);
    try {
      const updatedAt = await changeList(getUserDrizzle(userDb), id, (now) =>
        userDb.runAsync("UPDATE lists SET name = ?, updated_at = ? WHERE id = ?", [
          renameValue.trim(),
          now,
          id,
        ]),
      );
      updateList(id, { name: renameValue.trim(), updatedAt });
      markDirty();
      // Another list may be being renamed by now.
      setRenamingId((current) => (current === id ? null : current));
    } finally {
      setSavingNameOf((current) => (current === id ? null : current));
    }
  }

  async function doDeleteList(id: string) {
    if (!userDb) return;
    try {
      await deleteList(userDb, id);
    } catch (err) {
      console.error("deleteList error:", err);
      // Another window has the database: the user is told of that already.
      if (!isElsewhereError(err)) {
        alert("List not deleted", "The list could not be deleted. Nothing was changed.");
      }
      return;
    }
    removeList(id);
    useListsStore.getState().clearScrollCache(id);
    await useBookmarkStore.getState().load(userDb);
    triggerSync();
  }

  async function handleDeleteList(id: string) {
    const ok = await confirm(
      "Delete List",
      "Are you sure? This will also remove associated flashcards.",
    );
    if (!ok) return;
    await doDeleteList(id);
  }

  async function handleImportList() {
    if (!userDb) {
      alert(
        "List not imported",
        "Your lists are not open. Please try again in a moment, or close Jiten and open it again.",
      );
      return;
    }
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["application/json", ".jiten", "*/*"],
        copyToCacheDirectory: true,
      });

      if (result.canceled || result.assets.length === 0) return;

      const asset = result.assets[0];
      // More than a phone may have memory for, and no list has as much.
      if ((asset.size ?? 0) > MOST_BYTES)
        throw new Error(
          "This file is too large for a list. If it is a backup, restore it in Settings, with Import Data.",
        );

      const data = parseListImport(decodeText(await readPickedFile(asset.uri)));

      const hasStudyHistory =
        !!data.studyHistory?.srsCards?.length ||
        !!data.simpleSrsData?.cards?.length ||
        // Of a list studied in order that is all there is.
        !!(data.studyHistory ?? data.simpleSrsData)?.studyPosition;
      let importStudy = false;

      const kanji = data.entries.filter((entry) => "kanjiLiteral" in entry).length;
      const name =
        data.list.name.length > 100 ? `${data.list.name.slice(0, 100)}…` : data.list.name;
      let message = `"${name}" — ${describeCount(data.entries.length, kanji)}`;
      if (hasStudyHistory) {
        message += `\n\nThis file includes study progress. Import it?`;
      }

      const ok = await confirm("Import List", message);
      if (!ok) return;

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
          await loadLists();
          await useBookmarkStore.getState().load(userDb);
        } catch (err) {
          console.warn("could not load the lists after an import:", err);
          // Its account has left, and the next one has no such list to be shown.
          if (isClosedUserDbConnectionError(err)) return;
        }
        triggerSync();

        router.push(`/lists/${newListId}`);
      } finally {
        setImporting(null);
      }
    } catch (err) {
      if (isClosedUserDbConnectionError(err) && !isElsewhereError(err)) {
        alert("List not imported", "The account changed before the import began.");
      } else alert("Import Error", String(err instanceof Error ? err.message : err));
    }
  }

  function renderListCard(item: WordList) {
    const open = () => router.push(`/lists/${item.id}`);
    const due = dueIn.get(item.id) ?? 0;
    const card = (
      <PressableCard className="mb-2" pressedBy="pointer" onPress={open}>
        {renamingId === item.id ? (
          <TextInput
            ref={renameInputRef}
            className="text-lg font-semibold text-card-foreground bg-transparent p-0"
            accessibilityLabel="List name"
            value={renameValue}
            onChangeText={setRenameValue}
            editable={savingNameOf !== item.id}
            onSubmitEditing={() => handleRenameSubmit(item.id)}
            onBlur={() => handleRenameSubmit(item.id)}
            autoFocus
            selectTextOnFocus
          />
        ) : (
          <Pressable
            pressedBy="keys"
            className="active:opacity-80"
            onPress={open}
            accessibilityLabel={due > 0 ? `${item.name}, ${due} due` : undefined}
          >
            <CardTitle numberOfLines={3}>{item.name}</CardTitle>
          </Pressable>
        )}
        <View className="flex-row items-center gap-3">
          <CardDescription className="flex-1">
            {describeCount(item.entryCount ?? 0, item.kanjiCount)}
          </CardDescription>
          {due > 0 && (
            // A screen reader has it with the name. The phones only hide a View.
            <View aria-hidden>
              <CardDescription>{`${due} due`}</CardDescription>
            </View>
          )}
          <Pressable
            onPress={(e) => {
              e.stopPropagation();
              router.push(`/lists/stats?listId=${item.id}`);
            }}
            className="p-1 -mr-1"
            hitSlop={8}
            accessibilityLabel={`Statistics of ${item.name}`}
          >
            <BarChart3 size={14} className="text-muted-foreground" />
          </Pressable>
        </View>
        {item.studyProgress &&
          (item.studyProgress.learned > 0 || item.studyProgress.learning > 0) && (
            <StudyProgressBar
              learned={item.studyProgress.learned}
              learning={item.studyProgress.learning}
              total={item.entryCount ?? 0}
            />
          )}
      </PressableCard>
    );

    if (item.isDefault) return <React.Fragment key={item.id}>{card}</React.Fragment>;

    return (
      <SwipeableRow
        key={item.id}
        actions={[
          {
            label: "Rename",
            icon: Pencil,
            color: "#2563eb",
            onPress: () => handleRenameStart(item),
          },
          {
            label: "Delete",
            icon: Trash2,
            color: "#dc2626",
            onPress: () => handleDeleteList(item.id),
          },
        ]}
      >
        {card}
      </SwipeableRow>
    );
  }

  return (
    <View className="flex-1 bg-background">
      <View
        className="flex-row items-center justify-between pt-2 pb-2"
        style={{ paddingHorizontal: rowSide }}
      >
        <Text className="text-lg font-semibold text-foreground">My Lists</Text>
        <View className="flex-row gap-2">
          <Button variant="outline" size="sm" label="Import" onPress={handleImportList} />
          <Button
            variant="outline"
            size="sm"
            label={showCreate ? "Cancel" : "New List"}
            onPress={() => setShowCreate(!showCreate)}
            disabled={creating}
          />
        </View>
      </View>

      {showCreate && (
        <View className="flex-row items-center gap-2 pb-2" style={{ paddingHorizontal: rowSide }}>
          <TextInput
            className="min-w-0 flex-1 h-10 rounded-lg border border-border bg-background px-3 text-foreground"
            placeholder="List name..."
            accessibilityLabel="List name"
            value={newName}
            onChangeText={setNewName}
            editable={!creating}
            onSubmitEditing={handleCreateList}
            autoFocus
          />
          <Button
            size="sm"
            label={creating ? "Creating..." : "Create"}
            onPress={handleCreateList}
            disabled={!canCreate}
          />
        </View>
      )}

      <Separator />

      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: side,
          paddingTop: 8,
          paddingBottom: 20,
        }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />}
      >
        {builtIn.isReady && lists.length === 0 && (
          <View className="items-center pt-10">
            <Text className="text-muted-foreground">
              No lists yet. Create one to start collecting words.
            </Text>
          </View>
        )}

        {dueFailure && <LoadFailed message={dueFailure} onRetry={countAgain} />}

        {customLists.map(renderListCard)}

        {!builtIn.isReady &&
          (defaultLists.length === 0 || builtIn.isMaking || builtIn.failure !== null) && (
            <PreparingLists {...builtIn} />
          )}

        {defaultLists.length > 0 && (
          <View className="mt-4">
            <Pressable
              onPress={toggleDefaults}
              aria-expanded={defaultsExpanded === true}
              className="flex-row items-center justify-between rounded-lg bg-muted/50 px-3 py-3"
            >
              <Text className="text-sm font-semibold text-muted-foreground">
                Default Lists ({defaultLists.length})
              </Text>
              <Animated.View style={chevronStyle}>
                <ChevronDown size={16} className="text-muted-foreground" />
              </Animated.View>
            </Pressable>

            {areDefaultsDrawn && (
              <Animated.View style={animatedContainerStyle}>
                <View
                  className="pt-2"
                  onLayout={(e) => setDefaultsHeight(e.nativeEvent.layout.height)}
                >
                  {defaultLists.map(renderListCard)}
                </View>
              </Animated.View>
            )}
          </View>
        )}
      </ScrollView>

      <SyncChoiceModal visible={showSyncChoice} onChoice={handleSyncChoice} {...REFRESH_QUESTION} />

      {importing !== null && (
        <View
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
          className="items-center justify-center"
        >
          <View className="rounded-2xl bg-background p-6 items-center w-64">
            <View className="w-full h-2 bg-secondary rounded-full mb-2 overflow-hidden">
              <View
                className="h-full bg-primary rounded-full"
                style={{ width: `${Math.round(importing * 100)}%` }}
              />
            </View>
            <Text className="text-foreground font-medium">
              Importing... {Math.round(importing * 100)}%
            </Text>
          </View>
        </View>
      )}
    </View>
  );
}
