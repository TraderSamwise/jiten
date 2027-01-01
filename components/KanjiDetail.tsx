import React, { useEffect, useState, useRef, useCallback } from "react";
import {
  View,
  ScrollView,
  Linking,
  TextInput,
  Platform,
  InteractionManager,
  ActivityIndicator,
  useWindowDimensions,
} from "react-native";
import { useRouter } from "expo-router";
import { useFocusEffect } from "@react-navigation/native";
import { useTabRouter } from "@/lib/navigation";
import { Pressable } from "@/components/ui/pressable";
import { AnnouncedText } from "@/components/ui/announced-text";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import { useMenuButton } from "@/lib/menu-place";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { LoadFailed } from "@/components/LoadFailed";
import { Button } from "@/components/ui/button";
import { BookmarkPopover } from "@/components/BookmarkPopover";
import { Bookmark, Pencil } from "@/lib/icons";
import { BOOKMARK_HIGHLIGHT_CLASS, BOOKMARK_HIGHLIGHT_STYLE } from "@/lib/bookmark-styles";
import { useFeature } from "@/stores/flags";
import { useDatabase } from "@/db/provider";
import { useUserDb } from "@/db/user-provider";
import { useSync } from "@/db/sync-provider";
import { useSearchStore } from "@/stores/search";
import { useBookmarkStore } from "@/stores/bookmarks";
import { useQuickBookmarkKanji } from "@/hooks/useQuickBookmark";
import { useKanjiMnemonic } from "@/hooks/useKanjiMnemonic";
import { MnemonicText } from "@/components/MnemonicText";
import { firstSentences } from "@/lib/wikitext";
import { MnemonicEditor } from "@/components/MnemonicEditor";
import { PrimitiveGlyph } from "@/components/PrimitiveGlyph";
import {
  getKanjiAsync,
  getSimilarKanjiAsync,
  getSimilarByMeaningAsync,
  getRadicalsForKanjiAsync,
  getKanjiUsingRadicalAsync,
  getKanjiBatchAsync,
  getStrokePathsAsync,
  getPrimitivesForKanjiAsync,
} from "@/db/kanji-search";
import { getWordsForKanjiAsync, type SearchOnlySpelling } from "@/db/search";
import { EntryCard } from "@/components/EntryCard";
import { StrokeOrderDiagram } from "@/components/StrokeOrderDiagram";
import { CollapsibleSection } from "@/components/CollapsibleSection";
import { spellingWithKanji } from "@/lib/entry-surface";
import { japaneseFontStyle } from "@/lib/japanese-font";
import { frequencyLabel, schoolLabel } from "@/lib/kanji-labels";
import { strokeCountLabel } from "@/lib/stroke-count";
import type {
  KanjiCharacter,
  StrokePath,
  SimilarKanji,
  DictEntry,
  KanjiPrimitive,
} from "@/db/types";
import { useSidePadding } from "@/lib/use-container-width";

interface KanjiDetailProps {
  literal: string;
}

/** Says so if a list stops short, since nothing else would. */
function listTitle(title: string, shown: number, total: number): string {
  return shown < total ? `${title} · first ${shown} of ${total}` : title;
}

/** Without it there is a page of its own. */
const KANJI = "this kanji";
/** The parts of the page whose data could be missing without a word. */
const SIMILAR = "similar kanji";
const COMPONENTS = "components";
const WORDS = "words";
const USED_IN = "kanji with this component";
/** Of files of their own, which can come later than the dictionary. */
const STROKES = "stroke order";
const PRIMITIVES = "primitive elements";

/** How many words, and kanji with this one in them, are shown at first and added each time. */
const PAGE = 30;

interface ShowMoreProps {
  shown: number;
  total: number;
  hasFailed: boolean;
  onPress(): void;
  onRetry(): void;
}

/** Below a list that stops short, or whose next part could not be read. */
function ShowMore({ shown, total, hasFailed, onPress, onRetry }: ShowMoreProps) {
  if (shown === 0 || (shown >= total && !hasFailed)) return null;
  return (
    <View className="mt-2 items-start gap-2">
      {hasFailed && (
        // The top of the page names it too, and announces it.
        <Text className="text-muted-foreground">More could not be loaded.</Text>
      )}
      <Button
        variant="outline"
        size="sm"
        label={hasFailed ? "Try again" : `Show ${Math.min(PAGE, total - shown)} more`}
        onPress={hasFailed ? onRetry : onPress}
      />
    </View>
  );
}

/** Once the page has come in. What answers after the page went on to something else is dropped. */
function loadLater(load: (isCurrent: () => boolean) => void): () => void {
  let isCurrent = true;
  const task = InteractionManager.runAfterInteractions(() => load(() => isCurrent));
  return () => {
    isCurrent = false;
    task.cancel();
  };
}

/** In percent. Below it the list is mostly of kanji that look nothing like this one. */
const LOOKS_SIMILAR = 50;

const NOT_SAVED = "That did not save. Try again.";
/** A few old forms in the spellings of words, such as 屛, are in no kanji list we have. */
const NO_DETAILS = "The dictionary has no details on this kanji.";

/** At the size of the text that the labels are made for, `w-16` on a phone. */
const LABEL_WIDTH = 56;
/** Beyond that the readings would have no room left. */
const MAX_LABEL_SCALE = 2;

function ReadingRow({
  label,
  readings,
  className,
}: {
  label: string;
  readings: string[];
  className?: string;
}) {
  const { fontScale } = useWindowDimensions();
  if (readings.length === 0) return null;
  const width = LABEL_WIDTH * Math.min(fontScale, MAX_LABEL_SCALE);
  return (
    <View className={cn("flex-row items-baseline gap-2", className)}>
      <Text
        className="text-xs text-muted-foreground w-16"
        style={fontScale > 1 && { width }}
        numberOfLines={1}
      >
        {label}
      </Text>
      <View className="flex-1 flex-row flex-wrap">
        {readings.map((reading, i) => (
          <Text key={i} className="text-base text-foreground">
            {reading}
            {i < readings.length - 1 && "、 "}
          </Text>
        ))}
      </View>
    </View>
  );
}

export function KanjiDetail({ literal }: KanjiDetailProps) {
  const side = useSidePadding("list");
  const { dictDb, strokesDb, course, isReady } = useDatabase();
  const hasRtk = useFeature("rtk");
  const frame = course?.frames.get(literal);
  const router = useRouter();
  const tabRouter = useTabRouter();
  const setSearchMode = useSearchStore((s) => s.setSearchMode);
  const setSelectedRadicals = useSearchStore((s) => s.setSelectedRadicals);
  const [kanji, setKanji] = useState<KanjiCharacter | null>(null);
  /** Why there is no kanji to show, once that is known. */
  const [absence, setAbsence] = useState<string | null>(null);
  const [similar, setSimilar] = useState<SimilarKanji[]>([]);
  const [similarMeaning, setSimilarMeaning] = useState<KanjiCharacter[]>([]);
  const [radicals, setRadicals] = useState<string[]>([]);
  const [strokePaths, setStrokePaths] = useState<StrokePath[]>([]);
  const [primitives, setPrimitives] = useState<KanjiPrimitive[]>([]);
  const [words, setWords] = useState<DictEntry[]>([]);
  const [wordTotal, setWordTotal] = useState(0);
  const [wordLimit, setWordLimit] = useState(PAGE);
  const [searchOnly, setSearchOnly] = useState<SearchOnlySpelling | null>(null);
  const [usedIn, setUsedIn] = useState<KanjiCharacter[]>([]);
  const [usedInTotal, setUsedInTotal] = useState(0);
  const [usedInLimit, setUsedInLimit] = useState(PAGE);
  const [componentKanji, setComponentKanji] = useState<Map<string, KanjiCharacter>>(new Map());
  const [componentUserKeywords, setComponentUserKeywords] = useState<Map<string, string>>(
    new Map(),
  );
  const [editingMnemonic, setEditingMnemonic] = useState(false);
  const [editingKeyword, setEditingKeyword] = useState(false);
  const [mnemonicDraft, setMnemonicDraft] = useState("");
  const [keywordDraft, setKeywordDraft] = useState("");
  /** What the keyword field opened with, which a reload does not change. */
  const [keywordBefore, setKeywordBefore] = useState("");
  const [keywordError, setKeywordError] = useState<string | null>(null);
  const [savingKeyword, setSavingKeyword] = useState(false);
  const keywordInputRef = useRef<TextInput>(null);

  const userDb = useUserDb();
  const isBookmarked = useBookmarkStore((s) => s.bookmarkedIds.has(`k:${literal}`));
  const { handlePress, handleLongPress, popoverVisible, dismissPopover, onListToggled } =
    useQuickBookmarkKanji(literal, isBookmarked);
  const menuButton = useMenuButton();
  const { mnemonic, keyword, loaded, readFailed, reload, saveMnemonic, saveKeyword } =
    useKanjiMnemonic(literal);
  const [storyError, setStoryError] = useState<string | null>(null);
  const [savingStory, setSavingStory] = useState(false);
  const { lastSyncAt } = useSync();

  // The same kanji can be open in another tab, or edited on another device.
  useFocusEffect(
    useCallback(() => {
      reload();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [reload, lastSyncAt]),
  );

  const startEditStory = () => {
    setMnemonicDraft(mnemonic ?? "");
    setStoryError(null);
    setEditingMnemonic(true);
  };
  // The editor holds the only copy of the text until it is stored.
  const commitStory = async (text: string) => {
    setSavingStory(true);
    setStoryError(null);
    try {
      if (text !== mnemonicDraft) await saveMnemonic(text);
      setEditingMnemonic(false);
    } catch (err) {
      console.warn("[KanjiDetail] could not save the story", err);
      setStoryError(NOT_SAVED);
    } finally {
      setSavingStory(false);
    }
  };

  const startEditKeyword = () => {
    const before = keyword ?? frame?.keyword ?? "";
    setKeywordBefore(before);
    setKeywordDraft(before);
    setKeywordError(null);
    setEditingKeyword(true);
    setTimeout(() => keywordInputRef.current?.focus(), 50);
  };
  const commitKeyword = async () => {
    // A keyword equal to the Heisig default (or blank) is stored as null, so it keeps
    // tracking the dictionary rather than freezing a redundant override.
    const trimmed = keywordDraft.trim();
    setSavingKeyword(true);
    setKeywordError(null);
    try {
      if (trimmed !== keywordBefore) {
        await saveKeyword(trimmed !== (frame?.keyword ?? "") ? trimmed : "");
      }
      setEditingKeyword(false);
    } catch (err) {
      console.warn("[KanjiDetail] could not save the keyword", err);
      setKeywordError(NOT_SAVED);
    } finally {
      setSavingKeyword(false);
    }
  };

  /** The parts of the page whose data could not be read, and would be missing without a word. */
  const [missing, setMissing] = useState<string[]>([]);
  const [attempt, setAttempt] = useState(0);
  const noteMissing = (part: string, isCurrent: () => boolean) => (err: unknown) => {
    console.warn(`[KanjiDetail] could not load: ${part}`, err);
    if (isCurrent()) setMissing((parts) => [...parts.filter((each) => each !== part), part]);
  };
  const forget = (...read: string[]) =>
    setMissing((parts) =>
      parts.some((part) => read.includes(part))
        ? parts.filter((part) => !read.includes(part))
        : parts,
    );
  const retry = () => setAttempt((count) => count + 1);

  useEffect(() => {
    forget(KANJI, SIMILAR, COMPONENTS);
    if (!dictDb || !isReady || !literal) return;
    return loadLater((isCurrent) => {
      const ifCurrent =
        <T,>(show: (found: T) => void) =>
        (found: T) => {
          if (isCurrent()) show(found);
        };
      getKanjiAsync(dictDb, literal)
        .then(
          ifCurrent((found) => {
            setKanji(found);
            setAbsence(found ? null : NO_DETAILS);
          }),
        )
        .catch(noteMissing(KANJI, isCurrent));
      getSimilarKanjiAsync(dictDb, literal)
        .then(
          ifCurrent((found) =>
            setSimilar(found.filter(({ score }) => Math.round(score * 100) >= LOOKS_SIMILAR)),
          ),
        )
        .catch(noteMissing(SIMILAR, isCurrent));
      getSimilarByMeaningAsync(dictDb, literal)
        .then(ifCurrent(setSimilarMeaning))
        .catch(noteMissing(SIMILAR, isCurrent));
      getRadicalsForKanjiAsync(dictDb, literal)
        .then(
          ifCurrent((found) => {
            // The meanings of those before can have failed since.
            forget(COMPONENTS);
            setRadicals(found);
          }),
        )
        .catch(noteMissing(COMPONENTS, isCurrent));
    });
  }, [dictDb, isReady, literal, attempt]);

  useEffect(() => {
    forget(WORDS);
    if (!dictDb || !isReady || !literal) return;
    return loadLater((isCurrent) => {
      getWordsForKanjiAsync(dictDb, literal, wordLimit)
        .then((found) => {
          // The small dictionary may answer after the full one.
          if (!isCurrent()) return;
          setWords(found.words);
          setWordTotal(found.total);
          setSearchOnly(found.searchOnly);
        })
        .catch(noteMissing(WORDS, isCurrent));
    });
  }, [dictDb, isReady, literal, wordLimit, attempt]);

  useEffect(() => {
    forget(USED_IN);
    if (!dictDb || !isReady || !literal) return;
    return loadLater((isCurrent) => {
      getKanjiUsingRadicalAsync(dictDb, literal, usedInLimit)
        .then((found) => {
          if (!isCurrent()) return;
          setUsedIn(found.kanji);
          setUsedInTotal(found.total);
        })
        .catch(noteMissing(USED_IN, isCurrent));
    });
  }, [dictDb, isReady, literal, usedInLimit, attempt]);

  // Lazy-load stroke paths from background-downloaded strokes DB
  useEffect(() => {
    forget(STROKES);
    if (!strokesDb || !literal) return;
    let isCurrent = true;
    getStrokePathsAsync(strokesDb, literal)
      .then((found) => isCurrent && setStrokePaths(found))
      .catch(noteMissing(STROKES, () => isCurrent));
    return () => {
      isCurrent = false;
    };
  }, [strokesDb, literal, attempt]);

  // The course's primitives, where there is a course
  const courseDb = course?.db;
  useEffect(() => {
    forget(PRIMITIVES);
    if (!courseDb || !literal) {
      setPrimitives([]);
      return;
    }
    let isCurrent = true;
    getPrimitivesForKanjiAsync(courseDb, literal)
      .then((found) => isCurrent && setPrimitives(found))
      .catch(noteMissing(PRIMITIVES, () => isCurrent));
    return () => {
      isCurrent = false;
    };
  }, [courseDb, literal, attempt]);

  // Fetch kanji data for each radical/component to show meanings
  useEffect(() => {
    if (!dictDb || radicals.length === 0) return;
    let isCurrent = true;
    getKanjiBatchAsync(dictDb, radicals)
      .then((kanjiList) => {
        if (!isCurrent) return;
        const map = new Map<string, KanjiCharacter>();
        for (const k of kanjiList) map.set(k.literal, k);
        setComponentKanji(map);
      })
      .catch(noteMissing(COMPONENTS, () => isCurrent));
    return () => {
      isCurrent = false;
    };
  }, [dictDb, radicals]);

  // Batch-load user keywords for component radicals (re-fetch on focus)
  const loadComponentUserKeywords = useCallback(() => {
    if (!userDb || radicals.length === 0) return;
    const filtered = radicals.filter((r) => r !== literal);
    if (filtered.length === 0) return;
    const placeholders = filtered.map(() => "?").join(",");
    userDb
      .getAllAsync<{ literal: string; keyword: string }>(
        `SELECT literal, keyword FROM user_kanji_notes WHERE literal IN (${placeholders}) AND keyword IS NOT NULL AND keyword != '' AND deleted_at IS NULL`,
        filtered,
      )
      .then((rows: { literal: string; keyword: string }[]) => {
        const map = new Map<string, string>();
        for (const r of rows) map.set(r.literal, r.keyword);
        setComponentUserKeywords(map);
      })
      .catch(() => {});
  }, [userDb, radicals, literal]);

  useFocusEffect(
    useCallback(() => {
      loadComponentUserKeywords();
    }, [loadComponentUserKeywords]),
  );

  const handleRadicalPress = (radical: string) => {
    setSearchMode("radical");
    setSelectedRadicals([radical]);
    router.push("/dictionary");
  };

  const handleSimilarPress = (similarLiteral: string) => {
    tabRouter.pushKanji(similarLiteral);
  };

  const handleKoohiiPress = (character: string) => {
    Linking.openURL(`https://kanji.koohii.com/study/kanji/${encodeURIComponent(character)}`);
  };

  const handleRtkAppPress = (character: string) => {
    Linking.openURL(`kanji://open?action=open&kanji=${encodeURIComponent(character)}`).catch(() => {
      Linking.openURL("https://apps.apple.com/us/app/remembering-the-kanji/id424471278");
    });
  };

  const wordList = (words.length > 0 || searchOnly) && (
    <View className="mb-6">
      <Text className="text-sm font-medium text-muted-foreground mb-2">
        {listTitle("Words", words.length, wordTotal)}
      </Text>
      {searchOnly && (
        <Text className="text-muted-foreground">
          {`No word is usually written with this kanji. It is only in spellings of words that are kept for searching, such as ${searchOnly.text} for ${searchOnly.shown}.`}
        </Text>
      )}
      {words.map((entry) => (
        <EntryCard key={entry.id} entry={entry} surface={spellingWithKanji(entry.kanji, literal)} />
      ))}
      <ShowMore
        shown={words.length}
        total={wordTotal}
        hasFailed={missing.includes(WORDS)}
        onRetry={retry}
        onPress={() => setWordLimit((limit) => limit + PAGE)}
      />
    </View>
  );

  const missingNote = missing.length > 0 && (
    <LoadFailed message={`Could not be loaded: ${missing.join(", ")}.`} onRetry={retry} />
  );

  const isUnread = missing.includes(KANJI);
  if (!kanji && (absence || isUnread)) {
    return (
      <ScrollView
        className="flex-1 bg-background"
        contentContainerStyle={{ paddingVertical: 16, paddingHorizontal: side }}
      >
        <View className="items-center mb-6">
          <Text className="text-7xl text-foreground leading-tight" style={japaneseFontStyle(72)}>
            {literal}
          </Text>
          {absence && !isUnread && (
            <Text className="mt-2 text-center text-muted-foreground">{absence}</Text>
          )}
        </View>
        {missingNote}
        {wordList}
      </ScrollView>
    );
  }

  if (!kanji) {
    return (
      <View className="flex-1 items-center justify-center bg-background">
        <ActivityIndicator size="large" />
        <Text className="mt-4 text-muted-foreground">Loading kanji...</Text>
      </View>
    );
  }

  return (
    <ScrollView
      className="flex-1 bg-background"
      contentContainerStyle={{ paddingVertical: 16, paddingHorizontal: side }}
      keyboardShouldPersistTaps="handled"
    >
      {/* Header */}
      <View className="items-center mb-6">
        <View className="flex-row justify-end w-full mb-2">
          <Pressable
            ref={menuButton.ref}
            onPress={() => menuButton.measure(handlePress)}
            onLongPress={() => menuButton.measure(handleLongPress)}
            accessibilityLabel="Bookmark"
            selected={isBookmarked}
            className="p-1"
          >
            <Bookmark
              size={22}
              className={isBookmarked ? "text-foreground fill-foreground" : "text-foreground"}
            />
          </Pressable>
        </View>
        {kanji.jlptLevel != null && (
          <Text className="absolute top-12 right-0 text-xs font-semibold text-muted-foreground">
            JLPT N{kanji.jlptLevel}
          </Text>
        )}
        <View
          className={isBookmarked ? BOOKMARK_HIGHLIGHT_CLASS : undefined}
          style={isBookmarked ? BOOKMARK_HIGHLIGHT_STYLE : undefined}
        >
          <Text className="text-7xl text-foreground leading-tight" style={japaneseFontStyle(72)}>
            {kanji.literal}
          </Text>
          {!hasRtk ? (
            kanji.meanings[0] && (
              <Text className="mt-1 text-center text-lg text-muted-foreground">
                {kanji.meanings[0]}
              </Text>
            )
          ) : editingKeyword ? (
            <TextInput
              ref={keywordInputRef}
              className="mt-1 min-w-[140px] rounded bg-secondary/50 px-2 py-0.5 text-lg font-medium text-link placeholder:text-muted-foreground"
              value={keywordDraft}
              onChangeText={setKeywordDraft}
              editable={!savingKeyword}
              placeholder={frame?.keyword ?? "keyword"}
              accessibilityLabel="Keyword"
              autoFocus
              onSubmitEditing={commitKeyword}
              onBlur={commitKeyword}
            />
          ) : (
            <Pressable
              onPress={startEditKeyword}
              className="mt-1 flex-row items-center gap-1.5"
              accessibilityLabel={`Edit keyword: ${keyword ?? frame?.keyword ?? "none"}`}
            >
              <Text
                className={
                  keyword
                    ? "text-lg font-medium text-link"
                    : frame?.keyword
                      ? "text-lg text-muted-foreground"
                      : "text-lg italic text-muted-foreground"
                }
              >
                {keyword ?? frame?.keyword ?? "set keyword…"}
              </Text>
              <Pencil size={13} className="text-muted-foreground" />
            </Pressable>
          )}
        </View>
        {/* Not in the box above: this red is too faint on the tint of a bookmark. */}
        {hasRtk && editingKeyword && keywordError && (
          <AnnouncedText className="text-sm text-destructive">{keywordError}</AnnouncedText>
        )}
        <View className="flex-row flex-wrap justify-center gap-2 mt-3">
          {kanji.grade != null && <Badge variant="secondary" label={schoolLabel(kanji.grade)} />}
          {/* 0 for a character that the kanji list has no count for. */}
          {kanji.strokeCount > 0 && (
            <Badge variant="outline" label={strokeCountLabel(kanji.strokeCount)} />
          )}
          {kanji.frequencyRank != null && (
            <Badge variant="outline" label={frequencyLabel(kanji.frequencyRank)} />
          )}
          {frame && <Badge variant="outline" label={`Heisig ${frame.index}`} />}
          {frame?.lesson != null && (
            <Badge variant="outline" label={`RTK Lesson ${frame.lesson}`} />
          )}
        </View>
        {frame && (
          <View className="flex-row flex-wrap justify-center gap-2 mt-3">
            <Button
              variant="outline"
              size="sm"
              label="Study on Koohii"
              onPress={() => handleKoohiiPress(kanji.literal)}
            />
            <Button
              variant="outline"
              size="sm"
              label="Open in RTK App"
              onPress={() => handleRtkAppPress(kanji.literal)}
            />
          </View>
        )}
      </View>

      {missingNote}

      {/* Stroke Order */}
      {strokePaths.length > 0 && (
        <Card className="mb-3">
          <StrokeOrderDiagram
            strokes={strokePaths}
            header={
              <Text className="text-sm font-medium text-muted-foreground mb-2">Stroke Order</Text>
            }
          />
        </Card>
      )}

      {/* Mnemonic */}
      <Card className="mb-3">
        <View className="flex-row items-center justify-between mb-2">
          <Text className="text-sm font-medium text-muted-foreground">Mnemonic</Text>
          {mnemonic && !editingMnemonic && (
            <Pressable onPress={startEditStory} accessibilityLabel="Edit story">
              <Text className="text-xs font-medium text-link">Edit</Text>
            </Pressable>
          )}
        </View>

        {/* Story field */}
        {editingMnemonic ? (
          <>
            <MnemonicEditor
              literal={literal}
              initialValue={mnemonicDraft}
              primitives={primitives}
              autoFocus
              saving={savingStory}
              onSave={commitStory}
              onCancel={() => setEditingMnemonic(false)}
            />
            {storyError && (
              <AnnouncedText className="mt-2 text-sm text-destructive">{storyError}</AnnouncedText>
            )}
          </>
        ) : mnemonic ? (
          <MnemonicText
            mnemonic={mnemonic}
            selfKeyword={keyword ?? frame?.keyword ?? kanji.meanings[0] ?? null}
            primitives={primitives}
            onNavigate={tabRouter.pushTarget}
          />
        ) : !loaded || readFailed ? (
          <Text className="text-base text-muted-foreground italic">
            {readFailed ? "Your story could not be read." : "Loading..."}
          </Text>
        ) : (
          <Pressable onPress={startEditStory}>
            <Text className="text-base text-muted-foreground italic">
              Tap to add a mnemonic story...
            </Text>
          </Pressable>
        )}
      </Card>

      {/* Glyph origin — Wiktionary, CC BY-SA 4.0 (see THIRD_PARTY_NOTICES.md) */}
      {kanji.glyphOrigin ? (
        <Card className="mb-3">
          <Text className="text-sm font-medium text-muted-foreground mb-2">Glyph origin</Text>
          <Text className="text-base text-foreground">
            {firstSentences(kanji.glyphOrigin, 320)}
          </Text>
          <Text className="mt-2 text-xs text-muted-foreground">English Wiktionary · CC BY-SA</Text>
        </Card>
      ) : null}

      {/* Readings */}
      {(kanji.readingsOn.length > 0 || kanji.readingsKun.length > 0 || kanji.nanori.length > 0) && (
        <Card className="mb-3">
          <Text className="text-sm font-medium text-muted-foreground mb-2">Readings</Text>
          <ReadingRow label="ON'yomi" readings={kanji.readingsOn} className="mb-2" />
          <ReadingRow label="KUN'yomi" readings={kanji.readingsKun} className="mb-2" />
          <ReadingRow label="Nanori" readings={kanji.nanori} />
        </Card>
      )}

      {/* Meanings */}
      {kanji.meanings.length > 0 && (
        <Card className="mb-3">
          <Text className="text-sm font-medium text-muted-foreground mb-2">Meanings</Text>
          <Text className="text-base text-foreground">{kanji.meanings.join(", ")}</Text>
        </Card>
      )}

      {/* Primitive Elements (RTK decomposition) */}
      {course && primitives.length > 0 && (
        <Card className="mb-3">
          <CollapsibleSection
            collapsedHeight={90}
            fadeHeight={30}
            header={
              <Text className="text-sm font-medium text-muted-foreground mb-2">
                Primitive Elements
              </Text>
            }
          >
            <View className="flex-row flex-wrap gap-2">
              {primitives.map((p) => {
                const hasGlyph = p.glyph != null;
                const onPress = hasGlyph
                  ? () => tabRouter.pushKanji(p.glyph as string)
                  : p.primitiveId != null
                    ? () => tabRouter.pushPrimitive(p.primitiveId as number)
                    : undefined;
                return (
                  <Pressable
                    key={p.position}
                    onPress={onPress}
                    disabled={!onPress}
                    pressedBy={onPress ? undefined : "pointer"}
                    className="items-center rounded-lg bg-secondary px-2.5 py-1.5 active:opacity-70"
                  >
                    <PrimitiveGlyph
                      glyph={p.glyph}
                      displayGlyph={p.displayGlyph}
                      className="text-xl font-bold text-foreground"
                    />
                    {p.keyword != null && (
                      <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                        {p.keyword}
                      </Text>
                    )}
                  </Pressable>
                );
              })}
            </View>
          </CollapsibleSection>
        </Card>
      )}

      {/* Components */}
      {radicals.filter((r) => r !== literal).length > 0 && (
        <Card className="mb-3">
          <CollapsibleSection
            collapsedHeight={90}
            fadeHeight={30}
            header={
              <Text className="text-sm font-medium text-muted-foreground mb-2">Components</Text>
            }
          >
            <View className="flex-row flex-wrap gap-2">
              {radicals
                .filter((r) => r !== literal)
                .map((r) => {
                  const ck = componentKanji.get(r);
                  const userKw = hasRtk ? componentUserKeywords.get(r) : undefined;
                  const courseKw = course?.frames.get(r)?.keyword;
                  const meaning = userKw ?? courseKw ?? ck?.meanings[0];
                  const meaningColor = userKw
                    ? "text-xs text-link font-medium"
                    : courseKw
                      ? "text-xs text-foreground font-medium"
                      : "text-xs text-muted-foreground";
                  return (
                    <Pressable
                      key={r}
                      onPress={() => {
                        if (ck) {
                          tabRouter.pushKanji(r);
                        } else {
                          handleRadicalPress(r);
                        }
                      }}
                      className="items-center rounded-lg bg-secondary px-2.5 py-1.5 active:opacity-70"
                    >
                      <Text className="text-xl font-bold text-foreground">{r}</Text>
                      {meaning && (
                        <Text className={meaningColor} numberOfLines={1}>
                          {meaning}
                        </Text>
                      )}
                    </Pressable>
                  );
                })}
            </View>
          </CollapsibleSection>
        </Card>
      )}

      {/* Similar Visually */}
      {similar.length > 0 && (
        <Card className="mb-3">
          <CollapsibleSection
            collapsedHeight={90}
            fadeHeight={30}
            header={
              <Text className="text-sm font-medium text-muted-foreground mb-2">
                Similar Visually
              </Text>
            }
          >
            <View className="flex-row flex-wrap gap-2">
              {similar.map((s) => (
                <Pressable
                  key={s.literal}
                  onPress={() => handleSimilarPress(s.literal)}
                  className="items-center rounded-lg bg-secondary px-2.5 py-1.5 active:opacity-70"
                >
                  <Text className="text-xl font-bold text-foreground">{s.literal}</Text>
                </Pressable>
              ))}
            </View>
          </CollapsibleSection>
        </Card>
      )}

      {/* Similar Meaning */}
      {similarMeaning.length > 0 && (
        <Card className="mb-3">
          <CollapsibleSection
            collapsedHeight={90}
            fadeHeight={30}
            header={
              <Text className="text-sm font-medium text-muted-foreground mb-2">
                Similar Meaning
              </Text>
            }
          >
            <View className="flex-row flex-wrap gap-2">
              {similarMeaning.map((k) => (
                <Pressable
                  key={k.literal}
                  onPress={() => handleSimilarPress(k.literal)}
                  className="items-center rounded-lg bg-secondary px-2.5 py-1.5 active:opacity-70"
                >
                  <Text className="text-xl font-bold text-foreground">{k.literal}</Text>
                  <Text className="text-xs text-muted-foreground">{k.meanings[0] ?? ""}</Text>
                </Pressable>
              ))}
            </View>
          </CollapsibleSection>
        </Card>
      )}

      {/* Used as component in */}
      {usedIn.length > 0 && (
        <Card className="mb-3">
          <CollapsibleSection
            collapsedHeight={90}
            fadeHeight={30}
            header={
              <Text className="text-sm font-medium text-muted-foreground mb-2">
                {listTitle("Used as Component in", usedIn.length, usedInTotal)}
              </Text>
            }
          >
            <View className="flex-row flex-wrap gap-2">
              {usedIn.map((k) => (
                <Pressable
                  key={k.literal}
                  onPress={() => handleSimilarPress(k.literal)}
                  className="items-center rounded-lg bg-secondary px-2.5 py-1.5 active:opacity-70"
                >
                  <Text className="text-xl font-bold text-foreground">{k.literal}</Text>
                  <Text className="text-xs text-muted-foreground">
                    {course?.frames.get(k.literal)?.keyword ?? k.meanings[0] ?? ""}
                  </Text>
                </Pressable>
              ))}
            </View>
            <ShowMore
              shown={usedIn.length}
              total={usedInTotal}
              hasFailed={missing.includes(USED_IN)}
              onRetry={retry}
              onPress={() => setUsedInLimit((limit) => limit + PAGE)}
            />
          </CollapsibleSection>
        </Card>
      )}

      {/* Words */}
      {wordList}

      {Platform.OS === "ios" && (
        <View className="mb-6">
          <Text className="text-sm font-medium text-muted-foreground mb-2">
            Open in other dictionaries
          </Text>
          <View className="flex-row flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              label="Midori"
              onPress={() => {
                const url = `midori://search?text=${encodeURIComponent(kanji.literal)}`;
                Linking.openURL(url).catch(() => {
                  Linking.openURL(
                    "https://apps.apple.com/app/midori-japanese-dictionary/id385231773",
                  );
                });
              }}
            />
            <Button
              variant="outline"
              size="sm"
              label="Shirabe Jisho"
              onPress={() => {
                const url = `shirabelookup://search?k=${encodeURIComponent(kanji.literal)}`;
                Linking.openURL(url).catch(() => {
                  Linking.openURL("https://apps.apple.com/app/shirabe-jisho/id1005203380");
                });
              }}
            />
            <Button
              variant="outline"
              size="sm"
              label="DaKanji"
              onPress={() => {
                const url = `dakanji://dictionary?search=${encodeURIComponent(kanji.literal)}`;
                Linking.openURL(url).catch(() => {
                  Linking.openURL("https://apps.apple.com/app/dakanji/id1548746810");
                });
              }}
            />
            <Button
              variant="outline"
              size="sm"
              label="imiwa?"
              onPress={() => {
                const url = `imiwa://analyser?text=${encodeURIComponent(kanji.literal)}`;
                Linking.openURL(url).catch(() => {
                  Linking.openURL(
                    "https://apps.apple.com/app/imiwa-japanese-dictionary/id288499125",
                  );
                });
              }}
            />
          </View>
        </View>
      )}

      <BookmarkPopover
        visible={popoverVisible}
        onClose={() => {
          dismissPopover();
          menuButton.forget();
        }}
        kanjiLiteral={literal}
        button={menuButton.button}
        onListToggled={onListToggled}
      />
    </ScrollView>
  );
}
