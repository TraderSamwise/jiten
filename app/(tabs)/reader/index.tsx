import React, { useCallback, useMemo, useState } from "react";
import {
  View,
  ActivityIndicator,
  Platform,
  RefreshControl,
  SectionList,
  Linking,
} from "react-native";
import { useRouter } from "expo-router";
import { useFocusEffect } from "@react-navigation/native";
import * as DocumentPicker from "expo-document-picker";
import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { BookCard } from "@/components/BookCard";
import { SwipeableRow, type SwipeAction } from "@/components/SwipeableRow";
import { Trash2, ExternalLink, Bookmark } from "@/lib/icons";
import { useUserDb } from "@/db/user-provider";
import { alert, confirm } from "@/lib/confirm";
import { tellLibraryNotOpen } from "@/lib/not-open";
import { tellNotSaved } from "@/lib/not-saved";
import { decodeFile, endLines, isNoText, isUnusual, unusualPart } from "@/lib/decode-text";
import { readPickedFile } from "@/lib/read-picked-file";
import { seedDefaultBookIfNeeded } from "@/lib/seed-default-lists";
import { addImported, capRemoved, deleteBook, setBookSaved } from "@/lib/saved-books";
import { bookTextsOf } from "@/db/sync-engine";
import { useSync, type SyncChoice } from "@/db/sync-provider";
import { REFRESH_QUESTION, runSyncChoice } from "@/lib/sync-choice";
import { SyncChoiceModal } from "@/components/SyncChoiceModal";
import { useAtom } from "jotai";
import { webPageFileToText } from "@tradersamwise/jiten-reader-core";
import { useFeature } from "@/stores/flags";
import { libraryTabAtom } from "@/stores/reader";
import type { Book } from "@/db/types";
import { webAddress } from "@/lib/web-address";
import { useSidePadding } from "@/lib/use-container-width";

/** Not the texts, which are long, and which only the reader needs. */
const BOOK_COLUMNS = `id, title, author, aozora_id, source_id, source, char_offset, total_chars,
  font_size, created_at, updated_at, last_read_at, source_url, image_url, saved, read_complete`;

const RECENT = "Recent";

function parseBookRow(row: any): Book {
  return {
    id: row.id,
    title: row.title,
    author: row.author ?? "",
    aozoraId: row.aozora_id ?? null,
    sourceId: row.source_id ?? null,
    source: row.source ?? "import",
    charOffset: row.char_offset ?? 0,
    totalChars: row.total_chars ?? 0,
    fontSize: row.font_size ?? 22,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastReadAt: row.last_read_at ?? null,
    sourceUrl: row.source_url ?? null,
    imageUrl: row.image_url ?? null,
    saved: row.saved ?? 1,
    readComplete: row.read_complete ?? 0,
  };
}

export default function LibraryScreen() {
  const side = useSidePadding("list");
  const rowSide = useSidePadding("list", "px-4");
  const router = useRouter();
  const hasSyosetu = useFeature("syosetu");
  const userDb = useUserDb();
  const { triggerSync, isDirty, syncWithChoice, syncStatus, lastSyncAt, tursoClient } = useSync();
  const [books, setBooks] = useState<Book[]>([]);
  const [isRead, setIsRead] = useState(false);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [showSyncChoice, setShowSyncChoice] = useState(false);
  const [chosenTab, setTab] = useAtom(libraryTabAtom);
  // Articles are shared to the app on an iPhone. Elsewhere there are only those that a sync brings.
  const hasTabs = Platform.OS === "ios" || books.some((b) => b.source === "article");
  const tab = hasTabs ? chosenTab : "books";

  const loadBooks = useCallback(async () => {
    if (!userDb) return;
    try {
      console.log("[Reader] loadBooks: seeding default book...");
      await seedDefaultBookIfNeeded(userDb);
      console.log("[Reader] loadBooks: querying books...");
      // Load both saved and unsaved (but not deleted)
      const rows = await userDb.getAllAsync<any>(
        `SELECT ${BOOK_COLUMNS} FROM books WHERE deleted_at IS NULL
         ORDER BY last_read_at DESC NULLS LAST, created_at DESC`,
      );
      console.log(`[Reader] loadBooks: got ${rows.length} books`);
      setBooks(rows.map(parseBookRow));
      setIsRead(true);
    } catch (err) {
      console.error("[Reader] loadBooks FAILED:", err);
    }
  }, [userDb, lastSyncAt]);

  // Each new one makes room for itself, but a sync can bring any number that others took out.
  useFocusEffect(
    useCallback(() => {
      if (!userDb) return;
      capRemoved(userDb)
        .catch((err) => console.warn("[Reader] Could not make room among the recent ones:", err))
        .then(loadBooks);
    }, [userDb, loadBooks]),
  );

  const handleRefresh = useCallback(async () => {
    if (syncStatus === "disabled") {
      await loadBooks();
      return;
    }
    if (isDirty) {
      setShowSyncChoice(true);
      return;
    }
    setRefreshing(true);
    await triggerSync(true);
    await loadBooks();
    setRefreshing(false);
  }, [syncStatus, isDirty, triggerSync, loadBooks]);

  const handleSyncChoice = useCallback(
    async (choice: SyncChoice) => {
      setShowSyncChoice(false);
      setRefreshing(true);
      await runSyncChoice(async () => {
        try {
          await syncWithChoice(choice);
        } finally {
          await loadBooks();
        }
      });
      setRefreshing(false);
    },
    [syncWithChoice, loadBooks],
  );

  async function textOf(bookId: string) {
    if (!tursoClient) throw new Error("There is no connection to the cloud.");
    return bookTextsOf(tursoClient)(bookId);
  }

  async function handleImport() {
    if (!userDb) return tellLibraryNotOpen("Import failed");
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: "text/plain",
        copyToCacheDirectory: true,
      });

      if (result.canceled || result.assets.length === 0) return;

      setLoading(true);
      const asset = result.assets[0];

      const { text, isGuess, unreadable } = decodeFile(await readPickedFile(asset.uri));
      const content = endLines(webPageFileToText(text));
      if (!/[^\s\0-\x1f\u200b-\u200f\u2060\ufeff]/.test(content))
        throw new Error("There is no text in this file.");
      if (isNoText(content))
        throw new Error(
          "This is not a plain text file. Jiten can import .txt files, but no PDF, EPUB or Word files.",
        );

      if (isGuess && isUnusual(content, unreadable)) {
        const isRight = await confirm(
          "Can you read this?",
          `The file has this text:\n\n${unusualPart(content, unreadable)}\n\nIf these are the wrong letters, cancel, save the file as UTF-8 and import it again.`,
        );
        if (!isRight) return;
      }

      const id = await addImported(
        userDb,
        asset.name ?? "",
        content,
        syncStatus === "disabled" ? undefined : textOf,
      );

      triggerSync();
      // The library is read anew as it is come back to.
      router.push(`/reader/${id}`);
    } catch (err) {
      alert("Import failed", err instanceof Error ? err.message : "Unknown error");
    } finally {
      setLoading(false);
    }
  }

  async function handleDelete(bookId: string) {
    if (!userDb) return;
    const ok = await confirm("Delete book", "Are you sure?");
    if (!ok) return;
    const since = Date.now();
    try {
      await deleteBook(userDb, bookId);
    } catch (err) {
      return tellNotSaved("Book not deleted", "Nothing was changed. Please try again.", err, since);
    }
    setBooks((prev) => prev.filter((b) => b.id !== bookId));
    triggerSync();
  }

  async function handleSave(bookId: string) {
    if (!userDb) return;
    const since = Date.now();
    try {
      await setBookSaved(userDb, bookId, 1);
    } catch (err) {
      return tellNotSaved("Book not saved", "Nothing was changed. Please try again.", err, since);
    }
    setBooks((prev) => prev.map((b) => (b.id === bookId ? { ...b, saved: 1 } : b)));
    triggerSync();
  }

  async function handleUnsave(bookId: string) {
    if (!userDb) return;
    await setBookSaved(userDb, bookId, 0);
    setBooks((prev) => prev.map((b) => (b.id === bookId ? { ...b, saved: 0 } : b)));
    triggerSync();
  }

  const isArticleTab = tab === "articles";
  const allItems = useMemo(
    () => books.filter((b) => (isArticleTab ? b.source === "article" : b.source !== "article")),
    [books, isArticleTab],
  );
  const savedItems = useMemo(() => allItems.filter((b) => b.saved === 1), [allItems]);
  const recentItems = useMemo(() => allItems.filter((b) => b.saved === 0), [allItems]);
  const hasRecent = recentItems.length > 0;

  const sections = useMemo(() => {
    // A section without books still counts as something, and then nothing says that there is none.
    if (isRead && !hasRecent && savedItems.length === 0) return [];
    if (!hasRecent) {
      // No unsaved items — flat list, no section headers
      return [{ title: "", data: savedItems }];
    }
    const result: { title: string; data: Book[] }[] = [];
    result.push({ title: RECENT, data: recentItems });
    if (savedItems.length > 0) result.push({ title: "Saved", data: savedItems });
    return result;
  }, [isRead, hasRecent, recentItems, savedItems]);

  const renderBook = useCallback(
    ({ item }: { item: Book }) => {
      const actions: SwipeAction[] = [];

      // Save / Unsave toggle
      if (item.saved === 0) {
        actions.push({
          label: "Save",
          icon: Bookmark,
          color: "#2563eb",
          onPress: () => handleSave(item.id),
        });
      }

      const address = webAddress(item.sourceUrl);
      if (address) {
        actions.push({
          label: "Open",
          icon: ExternalLink,
          color: "#6b7280",
          onPress: () => Linking.openURL(address),
        });
      }

      actions.push({
        label: "Delete",
        icon: Trash2,
        color: "#dc2626",
        onPress: () => handleDelete(item.id),
      });

      return (
        <SwipeableRow actions={actions}>
          <BookCard book={item} onPress={() => router.push(`/reader/${item.id}`)} />
        </SwipeableRow>
      );
    },
    [userDb],
  );

  return (
    <View className="flex-1 bg-background">
      {loading && (
        <View className="absolute inset-0 z-10 items-center justify-center bg-background/80">
          <ActivityIndicator size="large" />
          <Text className="mt-2 text-muted-foreground">Importing...</Text>
        </View>
      )}

      {hasTabs && (
        <View
          className="flex-row mt-3 mb-1 rounded-lg bg-muted p-0.5"
          style={{ marginHorizontal: rowSide }}
        >
          <Pressable
            onPress={() => setTab("books")}
            selected={tab === "books"}
            className={`flex-1 items-center py-1.5 rounded-md ${tab === "books" ? "bg-background" : ""}`}
          >
            <Text
              className={`text-sm font-medium ${tab === "books" ? "text-foreground" : "text-muted-foreground"}`}
            >
              Books
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setTab("articles")}
            selected={tab === "articles"}
            className={`flex-1 items-center py-1.5 rounded-md ${tab === "articles" ? "bg-background" : ""}`}
          >
            <Text
              className={`text-sm font-medium ${tab === "articles" ? "text-foreground" : "text-muted-foreground"}`}
            >
              Articles
            </Text>
          </Pressable>
        </View>
      )}

      {tab === "books" && (
        <View className="flex-row gap-2 py-3" style={{ paddingHorizontal: rowSide }}>
          <Button
            label="Aozora"
            variant="outline"
            size="sm"
            onPress={() => router.push("/reader/browse")}
            className="flex-1"
          />
          {hasSyosetu && (
            <Button
              label="Syosetu"
              variant="outline"
              size="sm"
              onPress={() => router.push("/reader/browse-syosetu")}
              className="flex-1"
            />
          )}
          <Button
            label="Import .txt"
            variant="outline"
            size="sm"
            onPress={handleImport}
            className="flex-1"
          />
        </View>
      )}

      <SectionList
        sections={sections}
        keyExtractor={(item) => item.id}
        renderItem={renderBook}
        renderSectionHeader={({ section }) =>
          section.title ? (
            <View className="px-4 pt-4 pb-1 bg-background">
              <Text className="text-sm font-semibold text-muted-foreground">{section.title}</Text>
              {section.title === RECENT && (
                <Text className="mt-1 text-xs text-muted-foreground">
                  The ten last used are kept. To keep one for good, open it and tap the download
                  arrow at the top (Save to library).
                </Text>
              )}
            </View>
          ) : null
        }
        contentContainerStyle={{ paddingHorizontal: side }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />}
        ListEmptyComponent={
          isArticleTab ? (
            <View className="items-center py-16 px-8">
              <Text className="text-muted-foreground text-center">
                No articles yet.{"\n\n"}Share a webpage from Safari using the share button, then tap
                jiten to save it here.
              </Text>
            </View>
          ) : (
            <View className="items-center py-16">
              <Text className="text-muted-foreground text-center">
                No books yet.{"\n"}Browse Aozora Bunko or import a .txt file.
              </Text>
            </View>
          )
        }
        stickySectionHeadersEnabled={false}
      />

      <SyncChoiceModal visible={showSyncChoice} onChoice={handleSyncChoice} {...REFRESH_QUESTION} />
    </View>
  );
}
