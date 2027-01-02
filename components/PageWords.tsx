import React, { memo, useCallback, useEffect, useRef } from "react";
import { ActivityIndicator, ScrollView, View } from "react-native";
import type { ReaderPageWord, ReaderPageWords } from "@tradersamwise/jiten-reader-react-native";
import { LoadFailed } from "@/components/LoadFailed";
import { AnnouncedText } from "@/components/ui/announced-text";
import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import { useAnnouncement } from "@/hooks/useAnnouncement";
import { describeCount } from "@/lib/describe-count";
import { X } from "@/lib/icons";
import { focusScreenReader } from "@/lib/screen-reader";
import { useSidePadding } from "@/lib/use-container-width";

export const PAGE_WORDS_TITLE = "Words on this page";

interface WordRowProps {
  word: ReaderPageWord;
  onChoose: (word: ReaderPageWord, row: View | null) => void;
}

const WordRow = memo(function WordRow({ word, onChoose }: WordRowProps) {
  const ref = useRef<View>(null);
  return (
    <Pressable
      ref={ref}
      onPress={() => onChoose(word, ref.current)}
      accessibilityLabel={word.reading ? `${word.text}, ${word.reading}` : word.text}
      // VoiceOver may take a word of kanji alone for Chinese.
      accessibilityLanguage="ja"
      className="min-h-12 flex-row flex-wrap items-center gap-x-3 border-b border-border/50 py-2"
    >
      <Text className="text-lg text-foreground">{word.text}</Text>
      {word.reading && <Text className="text-base text-muted-foreground">{word.reading}</Text>}
    </Pressable>
  );
});

interface PageWordsProps {
  list: ReaderPageWords;
  /** While the popup of a word is open. The list keeps its place behind it, neither seen nor read out. */
  isAway: boolean;
  onChoose: (word: ReaderPageWord) => void;
  onRetry: () => void;
  onClose: () => void;
}

/**
 * The words on the page of a book, for who cannot point at one: VoiceOver has a paragraph for one text,
 * and taps its middle. It lies over the book and not in a `Modal`, as the popup of a word comes over it.
 */
export function PageWords({ list, isAway, onChoose, onRetry, onClose }: PageWordsProps) {
  const side = useSidePadding("form");
  const titleRef = useRef<View>(null);
  const chosenRef = useRef<View | null>(null);
  const words = list.status === "ready" ? list.words : null;

  useEffect(() => {
    // Back on the word that was chosen, or to the title as it opens.
    if (!isAway) focusScreenReader(chosenRef.current ? chosenRef : titleRef);
  }, [isAway]);

  useAnnouncement(words && words.length > 0 && describeCount(words.length));

  const handleChoose = useCallback(
    (word: ReaderPageWord, row: View | null) => {
      chosenRef.current = row;
      onChoose(word);
    },
    [onChoose],
  );

  return (
    <View
      testID="page-words"
      className="absolute inset-0 bg-background"
      style={{ zIndex: 30, opacity: isAway ? 0 : 1 }}
      pointerEvents={isAway ? "none" : "auto"}
      aria-hidden={isAway}
      accessibilityViewIsModal={!isAway}
      onAccessibilityEscape={onClose}
    >
      <View
        className="flex-row items-center gap-3 border-b border-border py-2"
        style={{ paddingHorizontal: side }}
      >
        <View ref={titleRef} accessible role="heading" className="flex-1">
          <Text className="text-base font-semibold text-foreground">{PAGE_WORDS_TITLE}</Text>
        </View>
        <Pressable onPress={onClose} hitSlop={8} className="p-2" accessibilityLabel="Close">
          <X size={20} className="text-muted-foreground" />
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={{ paddingHorizontal: side, paddingBottom: 24 }}>
        {list.status === "loading" && (
          <ActivityIndicator className="py-8" accessibilityLabel="Loading the words" />
        )}
        {list.status === "failed" && (
          <LoadFailed message="The words of this page could not be listed." onRetry={onRetry} />
        )}
        {words?.length === 0 && (
          <AnnouncedText className="py-8 text-center text-muted-foreground">
            There are no Japanese words on this page.
          </AnnouncedText>
        )}
        {words?.map((word) => (
          <WordRow key={`${word.place}-${word.offset}`} word={word} onChoose={handleChoose} />
        ))}
      </ScrollView>
    </View>
  );
}
