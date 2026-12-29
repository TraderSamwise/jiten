import React, { useEffect, useRef, useState } from "react";
import {
  View,
  ScrollView,
  Linking,
  Platform,
  InteractionManager,
  ActivityIndicator,
  Dimensions,
} from "react-native";
import { useNavigation } from "expo-router";
import { useTabRouter } from "@/lib/navigation";
import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import { measureInViewport } from "@/lib/viewport-position";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PitchAccent } from "@/components/PitchAccent";
import { BookmarkPopover } from "@/components/BookmarkPopover";
import { PlayAudioButton } from "@/components/PlayAudioButton";
import { useDatabase } from "@/db/provider";
import { getEntry, hasAllEntries } from "@/db/search";
import { getCountersForWord } from "@/db/counter-search";
import { Bookmark } from "@/lib/icons";
import { useAtomValue } from "jotai";
import { showRomajiAtom } from "@/stores/settings";
import { shouldDeEmphasize, shouldHide, getTagLabel } from "@/lib/tags";
import { japaneseFontStyle } from "@/lib/japanese-font";
import { BOOKMARK_HIGHLIGHT_BLOCK_CLASS, BOOKMARK_HIGHLIGHT_STYLE } from "@/lib/bookmark-styles";
import { formatPartsOfSpeech, formatSenseField, formatSenseMisc } from "@/lib/sense-tags";
import { useBookmarkStore } from "@/stores/bookmarks";
import { useQuickBookmark } from "@/hooks/useQuickBookmark";
import type { DictEntry } from "@/db/types";
import { decomposeWord, type LookupResult } from "@tradersamwise/jiten-reader-react-native";
import { useAuth } from "@/lib/auth";
import { env } from "@/lib/env";
import { requestWordExampleSentences, type WordExampleSentences } from "@/lib/word-examples";

function isKanji(code: number): boolean {
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0xf900 && code <= 0xfaff)
  );
}

const NOT_YET_DOWNLOADED = "This entry will be available after the full dictionary downloads.";
const NOT_IN_DICTIONARY = "This entry is not in the dictionary.";

/** What was found for which id: an entry, or why there is none to show. */
interface Found {
  id: number;
  entry: DictEntry | null;
  absence?: string;
}

interface WordDetailProps {
  entryId: number;
}

export function WordDetail({ entryId }: WordDetailProps) {
  const { dictDb, extendedDb, isReady } = useDatabase();
  const { getToken } = useAuth();
  const navigation = useNavigation();
  const tabRouter = useTabRouter();
  const [found, setFound] = useState<Found>();
  const { entry = null, absence } = found && Object.is(found.id, entryId) ? found : {};
  const showRomaji = useAtomValue(showRomajiAtom);
  const isBookmarked = useBookmarkStore((s) => s.bookmarkedIds.has(`e:${entryId}`));
  const { handlePress, handleLongPress, popoverVisible, dismissPopover, onListToggled } =
    useQuickBookmark(entryId, isBookmarked);
  const bookmarkRef = useRef<View>(null);
  const [bookmarkAnchor, setBookmarkAnchor] = useState<
    { top: number; right: number } | undefined
  >();
  const [wordParts, setWordParts] = useState<LookupResult[]>([]);
  const [counters, setCounters] = useState<
    {
      counterId: number;
      counterKanji: string;
      counterReading: string;
      counterGloss: string | null;
    }[]
  >([]);
  const [examples, setExamples] = useState<WordExampleSentences | null>(null);
  const [examplesLoading, setExamplesLoading] = useState(false);
  const [examplesError, setExamplesError] = useState<string | null>(null);
  const examplesRequest = useRef(0);

  function measureAndRun(callback: () => void) {
    measureInViewport(bookmarkRef.current, (x, y, width, height) => {
      const screenWidth = Dimensions.get("window").width;
      setBookmarkAnchor({ top: y + height + 4, right: screenWidth - x - width });
      callback();
    });
  }

  useEffect(() => {
    if (!dictDb || !isReady) return;
    let cancelled = false;
    const load = async (): Promise<Found> => {
      const entry = entryId ? await getEntry(dictDb, entryId) : null;
      if (entry) return { id: entryId, entry };
      const absence = (await hasAllEntries(dictDb)) ? NOT_IN_DICTIONARY : NOT_YET_DOWNLOADED;
      return { id: entryId, entry, absence };
    };
    const task = InteractionManager.runAfterInteractions(() => {
      load()
        .then((result) => {
          if (!cancelled) setFound(result);
        })
        .catch((err) => {
          console.warn("[WordDetail] could not load the entry", err);
          if (cancelled) return;
          const absence = "This entry could not be loaded.";
          // The word may be on the screen already, from the dictionary that was open before.
          setFound((shown) =>
            shown?.entry && shown.id === entryId ? shown : { id: entryId, entry: null, absence },
          );
        });
    });
    return () => {
      cancelled = true;
      task.cancel();
    };
  }, [dictDb, isReady, entryId]);

  // Decompose compound word into sub-words
  useEffect(() => {
    if (!dictDb || !entry) {
      setWordParts([]);
      return;
    }
    let cancelled = false;
    decomposeWord(entry, dictDb).then((parts) => {
      if (!cancelled) setWordParts(parts);
    });
    return () => {
      cancelled = true;
    };
  }, [dictDb, entry]);

  // Fetch counters for this word (if extended DB available)
  useEffect(() => {
    if (!extendedDb || !entryId) {
      setCounters([]);
      return;
    }
    getCountersForWord(extendedDb, entryId)
      .then(setCounters)
      .catch(() => {});
  }, [extendedDb, entryId]);

  useEffect(() => {
    navigation.setOptions({ headerRight: () => null });
  }, [navigation]);

  useEffect(() => {
    // An answer for the word before this one comes too late.
    examplesRequest.current += 1;
    setExamples(null);
    setExamplesError(null);
    setExamplesLoading(false);
  }, [entryId]);

  async function handleGenerateExamples() {
    if (!entry || examplesLoading) return;

    const word = entry.kanji.find((k) => !shouldHide(k.tags))?.text ?? entry.kana[0]?.text ?? "";
    const reading = entry.kana[0]?.text ?? null;
    const glosses = entry.senses
      .flatMap((sense) => sense.glosses.filter((g) => g.lang === "eng").map((g) => g.text))
      .slice(0, 6);
    const partOfSpeech = [...new Set(entry.senses.flatMap((sense) => sense.partOfSpeech))].slice(
      0,
      8,
    );

    const request = ++examplesRequest.current;
    setExamplesLoading(true);
    setExamplesError(null);
    try {
      const result = await requestWordExampleSentences({
        apiBaseUrl: env.API_BASE_URL,
        getToken,
        input: { word, reading, glosses, partOfSpeech },
      });
      if (examplesRequest.current === request) setExamples(result);
    } catch (err) {
      if (examplesRequest.current !== request) return;
      setExamplesError(
        err instanceof Error ? err.message : "Could not generate example sentences.",
      );
    } finally {
      if (examplesRequest.current === request) setExamplesLoading(false);
    }
  }

  if (absence) {
    return (
      <View className="flex-1 items-center justify-center p-6 bg-background">
        <Text className="text-lg text-muted-foreground text-center">{absence}</Text>
      </View>
    );
  }

  if (!entry) {
    return (
      <View className="flex-1 items-center justify-center bg-background">
        <ActivityIndicator size="large" />
        <Text className="mt-4 text-muted-foreground">Loading entry...</Text>
      </View>
    );
  }

  return (
    <ScrollView className="flex-1 bg-background" contentContainerStyle={{ padding: 16 }}>
      <View className="flex-row justify-end items-center gap-2 mb-1">
        <PlayAudioButton entryId={entryId} size={22} />
        <Pressable
          ref={bookmarkRef}
          onPress={() => measureAndRun(handlePress)}
          onLongPress={() => measureAndRun(handleLongPress)}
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

      <View className="mb-4">
        {entry.jlptLevel != null && (
          <Text className="absolute top-2 right-3 text-xs font-semibold text-muted-foreground">
            JLPT N{entry.jlptLevel}
          </Text>
        )}
        <View
          className={isBookmarked ? BOOKMARK_HIGHLIGHT_BLOCK_CLASS : undefined}
          style={isBookmarked ? BOOKMARK_HIGHLIGHT_STYLE : undefined}
        >
          {entry.kanji
            .filter((k) => !shouldHide(k.tags))
            .map((k, i) => {
              const muted = shouldDeEmphasize(k.tags);
              return (
                <View key={i} className="flex-row items-center gap-2">
                  <Text
                    className={
                      muted
                        ? "text-2xl text-muted-foreground"
                        : "text-4xl font-bold text-foreground"
                    }
                  >
                    {muted
                      ? k.text
                      : [...k.text].map((ch, ci) =>
                          isKanji(ch.codePointAt(0)!) ? (
                            <Text
                              key={ci}
                              className="text-4xl font-bold text-foreground"
                              onPress={() => tabRouter.pushKanji(ch)}
                            >
                              {ch}
                            </Text>
                          ) : (
                            ch
                          ),
                        )}
                  </Text>
                  {k.common && <Badge variant="common" label="common" />}
                  {k.tags.map((t, j) => (
                    <Badge key={j} variant="outline" label={getTagLabel(t)} />
                  ))}
                </View>
              );
            })}
          <View className="mt-2 flex-wrap gap-2">
            {entry.kana
              .filter((k) => !shouldHide(k.tags))
              .map((k, i) => {
                const muted = shouldDeEmphasize(k.tags);
                const accents = entry.pitchAccents.filter((pa) => pa.reading === k.text);
                return (
                  <View key={i} className="flex-row flex-wrap items-center gap-1">
                    {!muted && accents.length > 0 ? (
                      accents.map((pa, j) => <PitchAccent key={j} accent={pa} fontSize={20} />)
                    ) : (
                      <Text
                        className={
                          muted
                            ? "text-base text-muted-foreground/50"
                            : "text-xl text-muted-foreground"
                        }
                      >
                        {k.text}
                      </Text>
                    )}
                    {showRomaji && k.romaji && (
                      <Text
                        className={
                          muted
                            ? "text-xs text-muted-foreground/50"
                            : "text-sm text-muted-foreground"
                        }
                      >
                        ({k.romaji})
                      </Text>
                    )}
                    {k.tags.map((t, j) => (
                      <Badge key={j} variant="outline" label={getTagLabel(t)} />
                    ))}
                  </View>
                );
              })}
          </View>
        </View>
      </View>

      <Card className="mb-4">
        <Text className="text-sm font-semibold text-foreground mb-2">Meanings</Text>
        {entry.senses.map((sense, i) => (
          <View key={i} className="mb-3">
            <Text className="text-base text-foreground">
              {i + 1}.{" "}
              {sense.partOfSpeech.length > 0 && (
                <Text className="text-xs text-muted-foreground italic">
                  {formatPartsOfSpeech(sense.partOfSpeech).join(", ")}
                  {"   "}
                </Text>
              )}
              {sense.glosses
                .filter((g) => g.lang === "eng")
                .map((g) => g.text)
                .join("; ")}
              {formatSenseMisc(sense.misc).length > 0 && (
                <Text className="text-xs text-muted-foreground italic">
                  {"  "}({formatSenseMisc(sense.misc).join(", ")})
                </Text>
              )}
            </Text>
            {sense.field && (
              <Text className="text-xs text-muted-foreground italic">
                Field: {formatSenseField(sense.field).join(", ")}
              </Text>
            )}
            {sense.info && <Text className="text-xs text-muted-foreground">{sense.info}</Text>}
          </View>
        ))}
      </Card>

      <Card className="mb-4">
        <View className="flex-row items-center justify-between gap-3 mb-2">
          <View className="flex-1">
            <Text className="text-sm font-semibold text-foreground">Example Sentences</Text>
            <Text className="text-xs text-muted-foreground">Generated with AI</Text>
          </View>
          <Button
            variant={examples ? "outline" : "default"}
            size="sm"
            label={examplesLoading ? "Generating..." : examples ? "Regenerate" : "Generate"}
            disabled={examplesLoading}
            onPress={handleGenerateExamples}
          />
        </View>
        {examplesLoading && (
          <View className="flex-row items-center gap-2 py-2">
            <ActivityIndicator size="small" />
            <Text className="text-sm text-muted-foreground">Generating examples...</Text>
          </View>
        )}
        {examplesError && <Text className="text-sm text-destructive py-2">{examplesError}</Text>}
        {examples?.examples.map((example, i) => (
          <View key={`${example.japanese}-${i}`} className={i === 0 ? "pt-1" : "pt-3"}>
            <Text className="text-base text-foreground" style={japaneseFontStyle(16)}>
              {example.japanese}
            </Text>
            <Text className="mt-0.5 text-xs text-muted-foreground" style={japaneseFontStyle(12)}>
              {example.reading}
            </Text>
            <Text className="mt-1 text-sm text-foreground">{example.english}</Text>
            {example.note ? (
              <Text className="mt-1 text-xs text-muted-foreground">{example.note}</Text>
            ) : null}
          </View>
        ))}
      </Card>

      {wordParts.length > 0 && (
        <Card className="mb-4">
          <Text className="text-sm font-semibold text-foreground mb-2">Word Parts</Text>
          <View className="flex-row flex-wrap gap-2">
            {wordParts.map((part, i) => {
              const partEntry = part.entries[0];
              const reading = partEntry?.kana[0]?.text;
              const gloss = partEntry?.senses[0]?.glosses
                ?.filter((g) => g.lang === "eng")
                .map((g) => g.text)
                .join("; ");
              return (
                <Pressable
                  key={i}
                  onPress={() => partEntry && tabRouter.pushWord(partEntry.id)}
                  className="rounded-lg border border-border px-3 py-2 bg-card active:bg-muted"
                >
                  <Text
                    className="text-lg font-medium text-foreground"
                    style={japaneseFontStyle(18)}
                  >
                    {part.matchedText}
                  </Text>
                  {reading && (
                    <Text className="text-xs text-muted-foreground" style={japaneseFontStyle(12)}>
                      {reading}
                    </Text>
                  )}
                  {gloss && (
                    <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                      {gloss}
                    </Text>
                  )}
                </Pressable>
              );
            })}
          </View>
        </Card>
      )}

      {counters.length > 0 && (
        <View className="mb-4">
          <Text className="text-sm font-medium text-muted-foreground mb-2">Counters</Text>
          <View className="flex-row flex-wrap gap-2">
            {counters.map((c) => (
              <Pressable
                key={c.counterId}
                onPress={() => tabRouter.pushCounter(c.counterId)}
                className="rounded-lg border border-border px-3 py-2 bg-card active:bg-muted"
              >
                <Text className="text-lg font-medium text-foreground">{c.counterKanji}</Text>
                <Text className="text-xs text-muted-foreground">{c.counterReading}</Text>
                {c.counterGloss && (
                  <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                    {c.counterGloss}
                  </Text>
                )}
              </Pressable>
            ))}
          </View>
        </View>
      )}

      {Platform.OS === "ios" && (
        <View className="mb-6">
          <Text className="text-sm font-medium text-muted-foreground mb-2">
            Open in other dictionaries
          </Text>
          <View className="flex-row flex-wrap gap-2">
            {(() => {
              const query = entry.kanji[0]?.text ?? entry.kana[0]?.text ?? "";
              const encoded = encodeURIComponent(query);
              return (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    label="Midori"
                    onPress={() => {
                      Linking.openURL(`midori://search?text=${encoded}`).catch(() => {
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
                      Linking.openURL(`shirabelookup://search?w=${encoded}`).catch(() => {
                        Linking.openURL("https://apps.apple.com/app/shirabe-jisho/id1005203380");
                      });
                    }}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    label="DaKanji"
                    onPress={() => {
                      Linking.openURL(`dakanji://dictionary?search=${encoded}`).catch(() => {
                        Linking.openURL("https://apps.apple.com/app/dakanji/id1548746810");
                      });
                    }}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    label="imiwa?"
                    onPress={() => {
                      Linking.openURL(`imiwa://analyser?text=${encoded}`).catch(() => {
                        Linking.openURL(
                          "https://apps.apple.com/app/imiwa-japanese-dictionary/id288499125",
                        );
                      });
                    }}
                  />
                </>
              );
            })()}
          </View>
        </View>
      )}

      <BookmarkPopover
        visible={popoverVisible}
        onClose={() => {
          dismissPopover();
          setBookmarkAnchor(undefined);
        }}
        entryId={entryId}
        anchorPosition={bookmarkAnchor}
        onListToggled={onListToggled}
      />
    </ScrollView>
  );
}
