import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  Animated,
  BackHandler,
  Dimensions,
  Easing,
  Linking,
  Platform,
  ScrollView,
  GestureResponderEvent,
  LayoutChangeEvent,
} from "react-native";
import { useLocalSearchParams, useNavigation } from "expo-router";
import { useFocusEffect } from "@react-navigation/native";
import { useColorScheme } from "nativewind";
import { useAtom } from "jotai";
import { CustomHeaderScreen, useWebBackdrop } from "@/components/CustomHeaderScreen";
import { DictionaryPopup } from "@/components/DictionaryPopup";
import { FuriganaPinSheet } from "@/components/FuriganaPinSheet";
import { PAGE_WORDS_TITLE, PageWords } from "@/components/PageWords";
import { PhasedLoadingOverlay } from "@/components/PhasedLoadingOverlay";
import { Separator } from "@/components/ui/separator";
import { Pressable } from "@/components/ui/pressable";
import { SwitchRow } from "@/components/ui/switch-row";
import { Text } from "@/components/ui/text";
import { useDatabase } from "@/db/provider";
import { useSync } from "@/db/sync-provider";
import { useUserDb } from "@/db/user-provider";
import { useSentenceExplanation } from "@/hooks/useSentenceExplanation";
import { useAuth } from "@/lib/auth";
import {
  BookText,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  List,
  SlidersHorizontal,
  Trash2,
  User,
  Undo2,
} from "@/lib/icons";
import { useSafeGoBack } from "@/lib/navigation";
import { bookmarkSetVersion } from "@/lib/bookmark-set-version";
import { useBookmarkStore } from "@/stores/bookmarks";
import { useListsStore } from "@/stores/lists";
import { readerHighlightEntryIds } from "@/lib/reader-highlight-lists";
import {
  readerBookmarkHighlightsAtom,
  readerHighlightExcludedListIdsAtom,
  readerCounterFuriganaAtom,
  readerFuriganaRuleLevelsAtom,
  readerNameFuriganaAtom,
  readerPageAnimationsAtom,
  readerSourceFuriganaAtom,
  type FuriganaMatchLevel,
  type ReaderFuriganaRule,
} from "@/stores/settings";
import {
  type JapaneseReaderSettingsDraft,
  type ReaderSelectionTooltip,
  type ReaderBookmarkMembership,
  getSelectionToolbarPosition,
  useJapaneseReader,
} from "@tradersamwise/jiten-reader-react-native";
import { ReaderView } from "@tradersamwise/jiten-reader-react-native/reader-view";
import { createJitenReaderBookSource } from "./book-source";
import { createJitenFuriganaPins } from "./furigana-pins";
import { announce } from "@/lib/announce";
import { useIsScreenReaderOn } from "@/lib/screen-reader";
import { alert, confirm } from "@/lib/confirm";
import { describeLoadFailure } from "@/lib/describe-failure";
import { tellNotSaved } from "@/lib/not-saved";
import { useFeature } from "@/stores/flags";
import { describeMissingText, setBookSaved } from "@/lib/saved-books";
import { useSidePadding } from "@/lib/use-container-width";

const TOOLBAR_GAP = 24;
const TOOLBAR_DRAWER_GAP = 8;
const TOOLBAR_SIDE_MARGIN = 8;
const ADVANCED_FADE_MS = 180;
const HEADER_ICON = 24;
/** In percent of the book, for a screen reader. */
const JUMP_STEP = 5;
const LOOKUP_MODE_NAMES = { auto: "automatic", word: "words", name: "names" };

/** Of what is drawn but not seen, once it has faded: no screen reader and no Tab key finds it. */
const unseen = (isUnseen: boolean) => ({
  "aria-hidden": isUnseen,
  style: Platform.select({
    web: {
      visibility: isUnseen ? "hidden" : "inherit",
      transitionProperty: "visibility",
      transitionDuration: `${ADVANCED_FADE_MS}ms`,
    } as object,
  }),
});

/**
 * As high as the icons and as the texts that the header has in turn, whatever the size of text. Were
 * it lower with the settings open, the book would get another size, and be laid out anew twice.
 */
function HeaderRoom() {
  return (
    <View aria-hidden pointerEvents="none" className="w-0 overflow-hidden" testID="header-room">
      <View className="flex-row items-center">
        <View className="py-2">
          <View style={{ height: HEADER_ICON }} />
        </View>
        <View className="py-2">
          <Text className="text-sm font-semibold" numberOfLines={1}>
            {/* A browser gives a line of a usual space no height. */}
            {"\u00A0"}
          </Text>
        </View>
      </View>
    </View>
  );
}

const EXTERNAL_DICTS = [
  {
    label: "Midori",
    url: (q: string) => `midori://search?text=${q}`,
    store: "https://apps.apple.com/app/midori-japanese-dictionary/id385231773",
  },
  {
    label: "Shirabe Jisho",
    url: (q: string) => `shirabelookup://search?w=${q}`,
    store: "https://apps.apple.com/app/shirabe-jisho/id1005203380",
  },
  {
    label: "DaKanji",
    url: (q: string) => `dakanji://dictionary?search=${q}`,
    store: "https://apps.apple.com/app/dakanji/id1548746810",
  },
  {
    label: "imiwa?",
    url: (q: string) => `imiwa://analyser?text=${q}`,
    store: "https://apps.apple.com/app/imiwa-japanese-dictionary/id288499125",
  },
  {
    label: "Google Translate",
    url: () => "googletranslate://",
    store: "https://apps.apple.com/app/google-translate/id414706506",
  },
];

function buildExplainPrompt({
  selectedText,
  bookTitle,
}: {
  selectedText: string;
  bookTitle?: string | null;
}) {
  return [
    bookTitle ? `Context: this Japanese text is from the book "${bookTitle}".` : null,
    "Explain this Japanese passage in English.",
    "",
    selectedText,
  ]
    .filter(Boolean)
    .join("\n");
}

function HighlightToolbar({
  tooltip,
  readerHeight,
  bottomBoundaryY,
  isDark,
  copied,
  onCopy,
  onCopyText,
  onExplain,
  bookTitle,
}: {
  tooltip: ReaderSelectionTooltip;
  readerHeight: number;
  bottomBoundaryY: number;
  isDark: boolean;
  copied: boolean;
  onCopy: () => void;
  onCopyText: (text: string) => void;
  onExplain: (text: string) => void;
  bookTitle?: string | null;
}) {
  const [openInExpanded, setOpenInExpanded] = useState(false);
  const [toolbarWidth, setToolbarWidth] = useState(0);
  const screen = Dimensions.get("window");
  const extraRows = openInExpanded ? EXTERNAL_DICTS.length + 3 : 0;
  const toolbarH = 32 + extraRows * 34 + (extraRows > 0 ? 18 : 0);
  const estimatedToolbarWidth = openInExpanded ? 260 : 206;
  const { top, left } = getSelectionToolbarPosition({
    anchorX: tooltip.x,
    anchorY: tooltip.y,
    readerTop: 0,
    screenWidth: screen.width,
    screenHeight: readerHeight,
    toolbarWidth: toolbarWidth || estimatedToolbarWidth,
    toolbarHeight: toolbarH,
    toolbarGap: TOOLBAR_GAP,
    bottomBoundaryY,
    bottomSafeGap: TOOLBAR_DRAWER_GAP,
    sideMargin: TOOLBAR_SIDE_MARGIN,
  });
  const bg = isDark ? "rgba(255,255,255,0.9)" : "rgba(0,0,0,0.85)";
  const fg = isDark ? "#000" : "#fff";

  function handleToolbarLayout(e: LayoutChangeEvent) {
    const nextWidth = Math.round(e.nativeEvent.layout.width);
    setToolbarWidth((prev) => (prev === nextWidth ? prev : nextWidth));
  }

  async function handleExplainOpen(app: "claude" | "chatgpt") {
    const prompt = buildExplainPrompt({ selectedText: tooltip.text, bookTitle });
    onCopyText(prompt);
    if (app === "claude") {
      await Linking.openURL("claude://").catch(() =>
        Linking.openURL("https://apps.apple.com/app/claude-by-anthropic/id6473753684"),
      );
      return;
    }
    await Linking.openURL("chatgpt://").catch(() =>
      Linking.openURL("https://apps.apple.com/app/chatgpt/id6448311069"),
    );
  }

  const directOpenActions = EXTERNAL_DICTS.map((d) => ({
    key: d.label,
    label: d.label,
    onPress: () => {
      // One search field, which a drag over two paragraphs would give two lines.
      const encoded = encodeURIComponent(tooltip.text.replace(/\s*\n\s*/g, ""));
      Linking.openURL(d.url(encoded)).catch(() => {
        Linking.openURL(d.store);
      });
    },
  }));

  const copyOpenActions = [
    {
      key: "claude-copy-open",
      label: "Claude",
      onPress: () => {
        void handleExplainOpen("claude");
      },
    },
    {
      key: "chatgpt-copy-open",
      label: "ChatGPT",
      onPress: () => {
        void handleExplainOpen("chatgpt");
      },
    },
  ];

  return (
    <View
      style={{
        position: "absolute",
        zIndex: 50,
        top,
        left,
      }}
      pointerEvents="box-none"
    >
      <View
        onLayout={handleToolbarLayout}
        style={{
          backgroundColor: bg,
          borderRadius: 16,
          shadowColor: "#000",
          shadowOffset: { width: 0, height: 2 },
          shadowOpacity: 0.25,
          shadowRadius: 4,
          elevation: 5,
          paddingVertical: 6,
          paddingHorizontal: 4,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
          <Pressable onPress={onCopy} style={{ paddingHorizontal: 10, paddingVertical: 2 }}>
            <Text style={{ color: fg, fontSize: 13, fontWeight: "600" }}>
              {copied ? "Copied!" : "Copy"}
            </Text>
          </Pressable>
          <View style={{ width: 1, height: 16, backgroundColor: fg, opacity: 0.3 }} />
          <Pressable
            onPress={() => onExplain(tooltip.text)}
            style={{ paddingHorizontal: 10, paddingVertical: 2 }}
          >
            <Text style={{ color: fg, fontSize: 13, fontWeight: "600" }}>Explain</Text>
          </Pressable>
          {Platform.OS === "ios" && (
            <>
              <View style={{ width: 1, height: 16, backgroundColor: fg, opacity: 0.3 }} />
              <Pressable
                onPress={() => {
                  setOpenInExpanded(!openInExpanded);
                }}
                aria-expanded={openInExpanded}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  paddingHorizontal: 8,
                  paddingVertical: 2,
                }}
              >
                <Text style={{ color: fg, fontSize: 13, fontWeight: "600" }}>Open in</Text>
                <ChevronDown
                  size={14}
                  color={fg}
                  style={{
                    marginLeft: 2,
                    transform: [{ rotate: openInExpanded ? "180deg" : "0deg" }],
                  }}
                />
              </Pressable>
            </>
          )}
        </View>
        {openInExpanded && (
          <View
            style={{
              marginTop: 6,
              paddingHorizontal: 4,
              gap: 6,
            }}
          >
            {directOpenActions.map((action) => (
              <Pressable
                key={action.key}
                onPress={action.onPress}
                style={{
                  backgroundColor: fg,
                  paddingHorizontal: 8,
                  paddingVertical: 3,
                  borderRadius: 10,
                  alignSelf: "flex-start",
                }}
              >
                <Text style={{ color: bg, fontSize: 11, fontWeight: "600" }}>{action.label}</Text>
              </Pressable>
            ))}
            <View style={{ marginTop: 2 }}>
              <Text style={{ color: fg, fontSize: 10, fontWeight: "700", opacity: 0.7 }}>
                Copy + Open
              </Text>
            </View>
            {copyOpenActions.map((action) => (
              <Pressable
                key={action.key}
                onPress={action.onPress}
                style={{
                  backgroundColor: fg,
                  paddingHorizontal: 8,
                  paddingVertical: 3,
                  borderRadius: 10,
                  alignSelf: "flex-start",
                }}
              >
                <Text style={{ color: bg, fontSize: 11, fontWeight: "600" }}>{action.label}</Text>
              </Pressable>
            ))}
          </View>
        )}
      </View>
    </View>
  );
}

function JumpSlider({
  initialPercent,
  isDark,
  onJump,
  onDismiss,
}: {
  initialPercent: number;
  isDark: boolean;
  onJump: (percent: number) => void;
  onDismiss: () => void;
}) {
  const [percent, setPercent] = useState(initialPercent);
  const trackRef = useRef<View>(null);
  const trackWidthRef = useRef(0);
  const trackXRef = useRef(0);

  const pctFromTouch = (pageX: number) => {
    const x = pageX - trackXRef.current;
    const clamped = Math.max(0, Math.min(x, trackWidthRef.current));
    return trackWidthRef.current > 0
      ? Math.round(((trackWidthRef.current - clamped) / trackWidthRef.current) * 100)
      : 0;
  };

  const handleTouchStart = (e: GestureResponderEvent) => {
    setPercent(pctFromTouch(e.nativeEvent.pageX));
  };

  const handleTouchMove = (e: GestureResponderEvent) => {
    setPercent(pctFromTouch(e.nativeEvent.pageX));
  };

  const handleTouchEnd = (e: GestureResponderEvent) => {
    const pct = pctFromTouch(e.nativeEvent.pageX);
    setPercent(pct);
    onJump(pct);
  };

  const step = (by: number) => setPercent((now) => Math.max(0, Math.min(100, now + by)));
  const jump = () => onJump(percent);
  const actions: Record<string, () => void> = {
    increment: () => step(JUMP_STEP),
    decrement: () => step(-JUMP_STEP),
    activate: jump,
  };
  // The book goes on to the left, as its pages do.
  const keys: Record<string, () => void> = {
    ArrowLeft: actions.increment,
    ArrowRight: actions.decrement,
    ArrowUp: actions.increment,
    ArrowDown: actions.decrement,
    Home: () => setPercent(0),
    End: () => setPercent(100),
    Enter: jump,
    Escape: onDismiss,
  };
  const handleKeyDown = (e: KeyboardEvent) => {
    const press = keys[e.key];
    if (!press) return;
    // Enter would go on to the button in the book, which has the focus again, and open this anew.
    e.preventDefault();
    if (!(e.repeat && press === jump)) press();
  };
  // The button that opens it is in the book's own page, which it covers.
  useEffect(() => {
    if (Platform.OS === "web") (trackRef.current as unknown as HTMLElement).focus();
  }, []);

  const bg = isDark ? "#1c1c1e" : "#f2f2f7";
  const trackBg = isDark ? "#3a3a3c" : "#d1d1d6";
  const fillColor = isDark ? "#0a84ff" : "#007aff";
  const textColor = isDark ? "#fff" : "#000";

  return (
    <View
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 200,
        justifyContent: "flex-end",
      }}
    >
      <Pressable
        style={{ position: "absolute", width: "100%", height: "100%", top: 0 }}
        accessibilityLabel="Close"
        onPress={onDismiss}
      />
      <View
        style={{
          backgroundColor: bg,
          paddingHorizontal: 20,
          paddingTop: 12,
          paddingBottom: 32,
          borderTopLeftRadius: 16,
          borderTopRightRadius: 16,
          shadowColor: "#000",
          shadowOffset: { width: 0, height: -2 },
          shadowOpacity: 0.2,
          shadowRadius: 8,
          elevation: 10,
        }}
      >
        <Text
          style={{
            color: textColor,
            fontSize: 18,
            fontWeight: "600",
            textAlign: "center",
            marginBottom: 12,
            fontVariant: ["tabular-nums"],
          }}
        >
          {percent}%
        </Text>
        <View
          ref={trackRef}
          onLayout={() => {
            trackRef.current?.measureInWindow((x, _y, width) => {
              trackXRef.current = x;
              trackWidthRef.current = width;
            });
          }}
          style={{ height: 36, justifyContent: "center" }}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="Place in the book"
          accessibilityHint="Double-tap to go there"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-valuetext={`${percent}%`}
          // iOS has events of its own for these, and would list them by name.
          accessibilityActions={
            Platform.OS === "android" ? Object.keys(actions).map((name) => ({ name })) : undefined
          }
          onAccessibilityTap={jump}
          {...(Platform.OS === "web" && { tabIndex: 0, onKeyDown: handleKeyDown })}
          onAccessibilityAction={(e) => actions[e.nativeEvent.actionName]?.()}
          onStartShouldSetResponder={() => true}
          onMoveShouldSetResponder={() => true}
          onResponderGrant={handleTouchStart}
          onResponderMove={handleTouchMove}
          onResponderRelease={handleTouchEnd}
        >
          <View
            style={{
              height: 6,
              borderRadius: 3,
              backgroundColor: trackBg,
              overflow: "hidden",
              flexDirection: "row-reverse",
            }}
          >
            <View
              style={{
                height: 6,
                borderRadius: 3,
                backgroundColor: fillColor,
                width: `${percent}%`,
              }}
            />
          </View>
          <View
            style={{
              position: "absolute",
              right: `${percent}%`,
              marginRight: -14,
              width: 28,
              height: 28,
              borderRadius: 14,
              backgroundColor: "#fff",
              shadowColor: "#000",
              shadowOffset: { width: 0, height: 1 },
              shadowOpacity: 0.3,
              shadowRadius: 3,
              elevation: 4,
            }}
          />
        </View>
      </View>
    </View>
  );
}

/** The page's own foot has room for it, between the button for the next page and the percentage. */
const FOOT = { height: 44, arrow: 48, percentage: 64 };

/** To where the book was read before the slider was moved. */
function WayBack({ percent, onPress }: { percent: string; onPress: () => void }) {
  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        bottom: 0,
        left: FOOT.arrow,
        right: "50%",
        height: FOOT.height,
        paddingRight: FOOT.percentage / 2,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Pressable
        onPress={onPress}
        accessibilityLabel={`Back to ${percent}%`}
        className="h-full flex-row items-center justify-center gap-1 px-2"
      >
        <Undo2 size={14} className="text-muted-foreground" />
        <Text className="text-[13px] text-muted-foreground" numberOfLines={1}>
          {percent}%
        </Text>
      </Pressable>
    </View>
  );
}

const END_SHOWN_MS = 3000;

/** Shown for a moment, each time that somebody tries to go on from the last page. */
function EndOfBook({ times }: { times: number }) {
  const [timesGone, setTimesGone] = useState(times);
  useEffect(() => {
    if (times === 0) return;
    announce("End of the book");
    const timer = setTimeout(() => setTimesGone(times), END_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [times]);
  if (times === 0 || times === timesGone) return null;
  return (
    <View
      pointerEvents="none"
      aria-hidden
      style={{ position: "absolute", bottom: FOOT.height, left: 0, right: 0, alignItems: "center" }}
    >
      <View className="rounded-full border border-border bg-muted px-4 py-2">
        <Text className="text-sm text-foreground">End of the book</Text>
      </View>
    </View>
  );
}

const isDialogOpen = () => document.querySelector("[aria-modal=true]") !== null;
/** The card that opened the book can have it still, in the library that is hidden now. */
const isFocusInView = () =>
  document.activeElement !== document.body && !!document.activeElement?.getClientRects().length;

/** The page can be sent strings by others too, such as an extension of the browser. */
function parseMessage(data: string): { type?: string; key?: string } {
  try {
    return JSON.parse(data) ?? {};
  } catch {
    return {};
  }
}

export default function BookReaderScreen() {
  const { bookId } = useLocalSearchParams<{ bookId: string }>();
  const goBack = useSafeGoBack("/reader");
  const navigation = useNavigation();
  const { colorScheme } = useColorScheme();
  const isDark = colorScheme === "dark";
  const userDb = useUserDb();
  const { dictDb, extendedDb } = useDatabase();
  const { markDirty, triggerSync, lastPullAt, syncStatus } = useSync();
  const canSync = syncStatus !== "disabled";
  const hasSyosetu = useFeature("syosetu");
  const { getToken } = useAuth();
  const { webBgStyle } = useWebBackdrop(15);
  const [readerHeight, setReaderHeight] = useState(Dimensions.get("window").height);
  const [lookupPopupTop, setLookupPopupTop] = useState(Dimensions.get("window").height);

  const [sourceFuriganaEnabled, setSourceFuriganaEnabled] = useAtom(readerSourceFuriganaAtom);
  const [readerBookmarkHighlights, setReaderBookmarkHighlights] = useAtom(
    readerBookmarkHighlightsAtom,
  );
  const [readerHighlightExcludedListIds, setReaderHighlightExcludedListIds] = useAtom(
    readerHighlightExcludedListIdsAtom,
  );
  const allLists = useListsStore((state) => state.lists);
  const areListsLoaded = useListsStore((state) => state.listsLoaded);
  const highlightableLists = useMemo(
    () => allLists.filter((list) => !list.isDefault && !list.id.startsWith("_")),
    [allLists],
  );
  // The reader marks words, and a list can be of kanji alone.
  const hasWordsToMark = highlightableLists.some(
    ({ entryCount = 0, kanjiCount = 0 }) => entryCount > kanjiCount,
  );
  const [readerCounterFurigana, setReaderCounterFurigana] = useAtom(readerCounterFuriganaAtom);
  const [readerNameFurigana, setReaderNameFurigana] = useAtom(readerNameFuriganaAtom);
  const [furiganaRuleLevels, setFuriganaRuleLevels] = useAtom(readerFuriganaRuleLevelsAtom);
  const [pageAnimations, setPageAnimations] = useAtom(readerPageAnimationsAtom);
  const bookmarkedIds = useBookmarkStore((s) => s.bookmarkedIds);
  const listIdsByKey = useBookmarkStore((s) => s.listIdsByKey);

  const bookmarkMembership = useMemo<ReaderBookmarkMembership>(() => {
    const entryIds = readerHighlightEntryIds(
      bookmarkedIds,
      listIdsByKey,
      readerHighlightExcludedListIds,
    );
    const version = bookmarkSetVersion(entryIds);
    return {
      version,
      hasEntryId: (entryId) => entryIds.has(entryId),
    };
  }, [bookmarkedIds, listIdsByKey, readerHighlightExcludedListIds]);

  const [showSettings, setShowSettings] = useState(false);
  const settingsSide = useSidePadding("page", "px-4");
  const [showAdvancedReadingPatterns, setShowAdvancedReadingPatterns] = useState(false);
  const [advancedReadingPatternsHeight, setAdvancedReadingPatternsHeight] = useState(0);
  const [advancedReadingPatternsAnim] = useState(() => new Animated.Value(0));
  const [draftSettings, setDraftSettings] = useState<JapaneseReaderSettingsDraft>({
    fontSize: 22,
    pageAnimations,
    sourceFuriganaEnabled,
    readerCounterFurigana,
    readerNameFurigana,
    readerBookmarkHighlights,
    furiganaRuleLevels,
  });

  useEffect(() => {
    Animated.timing(advancedReadingPatternsAnim, {
      toValue: showAdvancedReadingPatterns ? 1 : 0,
      duration: ADVANCED_FADE_MS,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
  }, [advancedReadingPatternsAnim, showAdvancedReadingPatterns]);

  // A new one whenever a sync brings rows, or fails and may have: this book may have been read on another device.
  const bookSource = useMemo(
    () => (userDb ? createJitenReaderBookSource(userDb, markDirty) : null),
    [markDirty, userDb, lastPullAt],
  );

  const furiganaPinStore = useMemo(
    () => (userDb ? createJitenFuriganaPins(userDb, markDirty) : undefined),
    [markDirty, userDb],
  );

  const readerBackend = useMemo(
    () => ({
      dictDb,
      extendedDb,
      bookmarks: bookmarkMembership,
      furiganaPins: furiganaPinStore,
    }),
    [bookmarkMembership, dictDb, extendedDb, furiganaPinStore],
  );

  const readerSettings = useMemo(
    () => ({
      pageAnimations,
      sourceFuriganaEnabled,
      readerCounterFurigana,
      readerNameFurigana,
      readerBookmarkHighlights,
      furiganaRuleLevels,
    }),
    [
      furiganaRuleLevels,
      pageAnimations,
      readerBookmarkHighlights,
      readerCounterFurigana,
      readerNameFurigana,
      sourceFuriganaEnabled,
    ],
  );

  const readerSettingsActions = useMemo(
    () => ({
      setPageAnimations,
      setSourceFuriganaEnabled,
      setReaderCounterFurigana,
      setReaderNameFurigana,
      setReaderBookmarkHighlights,
      setFuriganaRuleLevels,
    }),
    [
      setFuriganaRuleLevels,
      setPageAnimations,
      setReaderBookmarkHighlights,
      setReaderCounterFurigana,
      setReaderNameFurigana,
      setSourceFuriganaEnabled,
    ],
  );

  const tellPartFailed = useCallback((part: "next" | "previous", err: unknown) => {
    const what = part === "next" ? "The next part of the book" : "The part before this page";
    const failure = describeLoadFailure(err, what);
    if (failure) alert("Page not turned", `${failure}\n\nTurn the page again to retry.`);
  }, []);

  const reader = useJapaneseReader({
    bookId: bookId ?? "",
    bookSource,
    backend: readerBackend,
    settings: readerSettings,
    settingsActions: readerSettingsActions,
    isDark,
    onPartFailed: tellPartFailed,
  });

  const {
    book,
    missingBook,
    lookupMode,
    cycleLookupMode,
    readerViewRef,
    readerViewProps,
    loadingState,
    lookupResults,
    lookupLoading,
    lookupError,
    lookupQuery,
    showLookupPopup,
    closeLookupPopup,
    copyTooltip,
    copied,
    handleCopy,
    showJumpSlider,
    dismissJumpSlider,
    jumpPercent,
    jumpToPercent,
    wayBack,
    goWayBack,
    timesPastEnd,
    createSettingsDraft,
    applySettingsDraft,
    patchBook,
    hasSourceFurigana,
    furiganaPinTarget,
    closeFuriganaPinSheet,
    setFuriganaPin,
    clearFuriganaPin,
    clearAllFuriganaPins,
    furiganaPins,
    pageWords,
    openPageWords,
    closePageWords,
    tapPageWord,
  } = reader;
  const isScreenReaderOn = useIsScreenReaderOn();

  useEffect(() => {
    if (wayBack !== null)
      return announce(`A button at the foot of the page goes back to ${wayBack}%`);
  }, [wayBack]);

  const {
    explanation: sentenceExplanation,
    explain: handleExplainText,
    close: closeExplanation,
  } = useSentenceExplanation({ getToken, bookTitle: book?.title ?? null });

  const isPopupOpen = showLookupPopup || copyTooltip !== null;
  const closePopup = useCallback(() => {
    if (!isPopupOpen) return;
    closeExplanation();
    closeLookupPopup();
  }, [closeExplanation, closeLookupPopup, isPopupOpen]);

  // Once the book has another size, the word that the toolbar is beside is somewhere else.
  const bookSizeRef = useRef("");
  const [leftBehind, setLeftBehind] = useState<ReaderSelectionTooltip | null>(null);
  const handleBookLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    // Hidden, as behind the page of a word on the website. It comes back as it was.
    if (width === 0 || height === 0) return;
    const nextHeight = Math.ceil(height);
    setReaderHeight(nextHeight);
    const size = `${Math.round(width)}x${nextHeight}`;
    if (size !== bookSizeRef.current) setLeftBehind(copyTooltip);
    bookSizeRef.current = size;
  };

  // Not from behind another tab, which it would take the user out of.
  useFocusEffect(
    useCallback(() => {
      if (!missingBook) return;
      goBack();
      if (!userDb || !bookId) return;
      describeMissingText(userDb, bookId, { canSync, hasSyosetu })
        .then((message) => message && alert("Text missing", message))
        .catch((err) => console.warn("[reader] could not tell what the book lacks:", err));
    }, [goBack, missingBook, userDb, bookId, canSync, hasSyosetu]),
  );

  const handleChooseFuriganaReading = useCallback(
    (reading: string) => {
      const run = furiganaPinTarget?.run;
      closeFuriganaPinSheet();
      if (!run) return;
      const since = Date.now();
      setFuriganaPin(run, reading).catch((err) =>
        tellNotSaved("Reading not saved", "Nothing was changed. Please try again.", err, since),
      );
    },
    [closeFuriganaPinSheet, furiganaPinTarget?.run, setFuriganaPin],
  );

  /**
   * Asked for, because this is the one destructive row in the reader and it
   * sits inside a Cancel/Apply sheet that cannot undo it.
   */
  const handleClearAllFuriganaPins = useCallback(async () => {
    const ok = await confirm(
      "Clear pinned readings",
      "Every reading you pinned in this book goes back to the dictionary's.",
    );
    if (!ok) return;
    const since = Date.now();
    try {
      await clearAllFuriganaPins();
    } catch (err) {
      tellNotSaved("Readings not cleared", "Nothing was changed. Please try again.", err, since);
    }
  }, [clearAllFuriganaPins]);

  const handleRemoveFuriganaPin = useCallback(() => {
    const run = furiganaPinTarget?.run;
    closeFuriganaPinSheet();
    if (!run) return;
    const since = Date.now();
    clearFuriganaPin(run).catch((err) =>
      tellNotSaved("Reading not removed", "Nothing was changed. Please try again.", err, since),
    );
  }, [clearFuriganaPin, closeFuriganaPinSheet, furiganaPinTarget?.run]);

  const openSettings = useCallback(() => {
    closePopup();
    closePageWords();
    setDraftSettings(createSettingsDraft());
    setShowSettings(true);
  }, [closePageWords, closePopup, createSettingsDraft]);

  const saveSettings = useCallback(() => {
    setShowSettings(false);
    applySettingsDraft(draftSettings);
  }, [applySettingsDraft, draftSettings]);

  const cancelSettings = useCallback(() => {
    setShowSettings(false);
    setDraftSettings(createSettingsDraft());
  }, [createSettingsDraft]);

  // Android's back button, which would leave the book.
  const isListOpen = pageWords !== null;
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== "android" || !isListOpen) return;
      const back = BackHandler.addEventListener("hardwareBackPress", () => {
        if (isPopupOpen) closePopup();
        else closePageWords();
        return true;
      });
      return () => back.remove();
    }, [closePageWords, closePopup, isListOpen, isPopupOpen]),
  );

  // The button that opened them is gone. To the title, where Enter sets nothing off.
  const settingsTitleRef = useRef<View>(null);
  useEffect(() => {
    if (Platform.OS !== "web" || !showSettings) return;
    (settingsTitleRef.current as unknown as HTMLElement).focus();
    return () => readerViewRef.current?.focus();
  }, [readerViewRef, showSettings]);

  /** Escape, pressed in the book or beside it. Dialogs and the slider take it themselves. */
  const handleEscape = useCallback(() => {
    if (showSettings) cancelSettings();
    else closePopup();
  }, [cancelSettings, closePopup, showSettings]);
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== "web") return;
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape" && !e.defaultPrevented && !isDialogOpen()) handleEscape();
      };
      document.addEventListener("keydown", handleKeyDown);
      return () => document.removeEventListener("keydown", handleKeyDown);
    }, [handleEscape]),
  );

  const passToReader = readerViewProps?.onMessage;
  const handleBookMessage = useCallback(
    (data: string) => {
      passToReader?.(data);
      const { type, key } = parseMessage(data);
      if (type === "key") {
        if (key === "Escape") handleEscape();
        else closePopup();
      } else if (type === "ready" && Platform.OS === "web") {
        // Its keys turn the pages. Not from a control that someone has gone to.
        const isTaken = isDialogOpen() || isFocusInView();
        if (navigation.isFocused() && !isTaken) readerViewRef.current?.focus();
      }
    },
    [closePopup, handleEscape, navigation, passToReader, readerViewRef],
  );

  const toggleSettings = useCallback(() => {
    if (showSettings) {
      saveSettings();
      return;
    }
    openSettings();
  }, [openSettings, saveSettings, showSettings]);

  const matchLevelOptions: [FuriganaMatchLevel, string][] = [
    ["n5", "N5"],
    ["n4", "N4"],
    ["n3", "N3"],
    ["n2", "N2"],
    ["n1", "N1"],
    ["nonJouyou", "Other"],
  ];

  const furiganaRules: [ReaderFuriganaRule, string, string][] = [
    ["matchAnyKanji", "By kanji", "Words with a kanji of these levels."],
    ["matchWordLevel", "By word", "Words of these levels."],
    [
      "matchIrregularReading",
      "Special readings",
      "Words of these levels that are not read as their kanji usually are, such as 今日 (きょう).",
    ],
  ];

  const readingPatternRules: [ReaderFuriganaRule, string][] = [
    ["matchMostlyKunyomi", "Mostly kunyomi"],
    ["matchMostlyOnyomi", "Mostly onyomi"],
    ["matchMixedOnKun", "Mixed on/kun"],
  ];

  const formatSelectedLevels = useCallback(
    (rule: ReaderFuriganaRule) => {
      const labels = matchLevelOptions
        .filter(([level]) => draftSettings.furiganaRuleLevels[rule][level])
        .map(([, label]) => label);
      return labels.length > 0 ? labels.join(" ") : "Off";
    },
    [draftSettings.furiganaRuleLevels],
  );

  const handleToggleSaved = useCallback(async () => {
    if (!userDb || !book) return;
    const newSaved = book.saved === 1 ? 0 : 1;
    await setBookSaved(userDb, book.id, newSaved);
    patchBook({ saved: newSaved });
    triggerSync();
  }, [book, patchBook, triggerSync, userDb]);

  const handleCopyText = useCallback(
    (text: string) => {
      readerViewRef.current?.postMessage(JSON.stringify({ type: "copyToClipboard", text }));
    },
    [readerViewRef],
  );

  const handleLookupPopupTopChange = useCallback((top: number) => {
    if (top <= 0) return;
    setLookupPopupTop((prev) => (Math.abs(prev - top) < 1 ? prev : top));
  }, []);

  const toolbarBottomBoundaryY = showLookupPopup ? lookupPopupTop : readerHeight;

  const visibleSentenceExplanation =
    sentenceExplanation.status !== "idle" &&
    sentenceExplanation.selectedText !== copyTooltip?.text.trim()
      ? ({ status: "idle" } as const)
      : sentenceExplanation;

  return (
    <CustomHeaderScreen webTop={15}>
      <View
        className="flex-row items-center px-2 pb-2 border-b border-border bg-background"
        style={webBgStyle}
      >
        <HeaderRoom />
        {showSettings ? (
          <>
            <Pressable onPress={cancelSettings} className="px-3 py-2">
              <Text className="text-sm font-semibold text-primary">Cancel</Text>
            </Pressable>
            <View ref={settingsTitleRef} tabIndex={-1} className="flex-1 web:outline-none">
              <Text className="text-base font-medium text-foreground text-center" numberOfLines={1}>
                Reader Settings
              </Text>
            </View>
            <Pressable onPress={saveSettings} className="px-3 py-2">
              <Text className="text-sm font-semibold text-primary">Save</Text>
            </Pressable>
          </>
        ) : (
          <>
            <Pressable onPress={() => goBack()} className="p-2" accessibilityLabel="Back">
              <ChevronLeft size={HEADER_ICON} className="text-foreground" />
            </Pressable>
            <Text className="flex-1 text-base font-medium text-foreground" numberOfLines={1}>
              {book?.title ?? ""}
            </Text>
            {book && book.source !== "import" && (
              <Pressable
                onPress={handleToggleSaved}
                className="p-2"
                accessibilityLabel={book.saved === 1 ? "Remove from library" : "Save to library"}
              >
                {book.saved === 1 ? (
                  <Trash2 size={20} className="text-muted-foreground" />
                ) : (
                  <Download size={20} className="text-muted-foreground" />
                )}
              </Pressable>
            )}
            {book && extendedDb && (
              <Pressable
                onPress={cycleLookupMode}
                className="min-w-[40px] items-center px-2 py-1"
                accessibilityLabel={`Look up: ${LOOKUP_MODE_NAMES[lookupMode]}`}
              >
                {lookupMode === "name" ? (
                  <User size={20} className="text-primary" />
                ) : lookupMode === "word" ? (
                  <BookText size={20} className="text-primary" />
                ) : (
                  <Text className="text-sm font-semibold text-primary">Auto</Text>
                )}
              </Pressable>
            )}
            {isScreenReaderOn && readerViewProps && (
              <Pressable
                onPress={() => {
                  closePopup();
                  dismissJumpSlider();
                  if (pageWords) closePageWords();
                  else openPageWords();
                }}
                className="p-2"
                disabled={loadingState.visible}
                accessibilityLabel={PAGE_WORDS_TITLE}
                aria-expanded={pageWords !== null}
              >
                <List size={20} className="text-foreground" />
              </Pressable>
            )}
            {book && (
              <Pressable
                onPress={toggleSettings}
                className="p-2"
                accessibilityLabel="Reader settings"
              >
                <SlidersHorizontal size={20} className="text-foreground" />
              </Pressable>
            )}
          </>
        )}
      </View>

      <View className="flex-1" style={{ backgroundColor: isDark ? "#18181b" : "#fafaf9" }}>
        {readerViewProps ? (
          <>
            <View style={{ flex: 1 }} onLayout={handleBookLayout}>
              {/* Not read out behind what covers it. */}
              <View
                style={{ flex: 1 }}
                collapsable={false}
                aria-hidden={showSettings || showJumpSlider || (pageWords !== null && !isPopupOpen)}
              >
                <ReaderView
                  ref={readerViewRef}
                  {...readerViewProps}
                  onMessage={handleBookMessage}
                />
              </View>
              {showSettings && (
                <ScrollView
                  className="absolute left-0 right-0 top-0 py-3 border-b border-border bg-background gap-3"
                  style={{ zIndex: 1000, elevation: 20, maxHeight: "100%" }}
                  contentContainerStyle={{
                    gap: 12,
                    paddingBottom: 16,
                    paddingHorizontal: settingsSide,
                  }}
                  showsVerticalScrollIndicator={false}
                >
                  <View className="flex-row items-center justify-center gap-4">
                    <Pressable
                      onPress={() =>
                        setDraftSettings((prev) => ({
                          ...prev,
                          fontSize: Math.max(14, prev.fontSize - 1),
                        }))
                      }
                      disabled={draftSettings.fontSize <= 14}
                      accessibilityLabel="Smaller text"
                      className={`min-h-10 min-w-10 items-center justify-center rounded-lg border border-border ${draftSettings.fontSize <= 14 ? "opacity-30" : ""}`}
                    >
                      <Text className="text-lg text-foreground">A-</Text>
                    </Pressable>
                    <Text className="text-base text-foreground min-w-8 text-center">
                      {draftSettings.fontSize}
                    </Text>
                    <Pressable
                      onPress={() =>
                        setDraftSettings((prev) => ({
                          ...prev,
                          fontSize: Math.min(32, prev.fontSize + 1),
                        }))
                      }
                      disabled={draftSettings.fontSize >= 32}
                      accessibilityLabel="Larger text"
                      className={`min-h-10 min-w-10 items-center justify-center rounded-lg border border-border ${draftSettings.fontSize >= 32 ? "opacity-30" : ""}`}
                    >
                      <Text className="text-lg text-foreground">A+</Text>
                    </Pressable>
                  </View>

                  <Separator className="opacity-40" />

                  {furiganaPins.size > 0 ? (
                    <View className="rounded-2xl border border-border/70 bg-muted/20 px-3 py-3">
                      <View className="flex-row items-center justify-between gap-3">
                        <View className="flex-1">
                          <Text className="text-sm font-medium text-foreground">
                            Pinned readings
                          </Text>
                          <Text className="text-[11px] text-muted-foreground">
                            {furiganaPins.size} in this book
                          </Text>
                        </View>
                        <Pressable
                          onPress={() => void handleClearAllFuriganaPins()}
                          className="rounded-lg border border-border px-3 py-2"
                        >
                          <Text className="text-xs text-destructive">Clear all</Text>
                        </Pressable>
                      </View>
                    </View>
                  ) : null}

                  <View className="gap-2">
                    <Text className="text-xs text-muted-foreground text-center uppercase tracking-wide">
                      Show Furigana
                    </Text>
                    <Text className="text-xs text-muted-foreground text-center">
                      A word gets furigana if one of these fits.
                    </Text>
                    {furiganaRules.map(([rule, label, about]) => (
                      <View
                        key={rule}
                        className="rounded-2xl border border-border/70 bg-muted/20 px-3 py-3 gap-2"
                      >
                        <View className="flex-row items-center justify-between gap-3">
                          <Text className="text-sm font-medium text-foreground">{label}</Text>
                          <Text className="text-[11px] text-muted-foreground">
                            {formatSelectedLevels(rule)}
                          </Text>
                        </View>
                        <Text className="text-xs text-muted-foreground">{about}</Text>
                        <View className="flex-row flex-wrap gap-1.5">
                          {matchLevelOptions.map(([level, levelLabel]) => (
                            <Pressable
                              key={`${rule}-${level}`}
                              accessibilityLabel={`${label}, ${levelLabel}`}
                              selected={draftSettings.furiganaRuleLevels[rule][level]}
                              onPress={() =>
                                setDraftSettings((prev) => ({
                                  ...prev,
                                  furiganaRuleLevels: {
                                    ...prev.furiganaRuleLevels,
                                    [rule]: {
                                      ...prev.furiganaRuleLevels[rule],
                                      [level]: !prev.furiganaRuleLevels[rule][level],
                                    },
                                  },
                                }))
                              }
                              className={`px-3 py-1.5 rounded-full border ${
                                draftSettings.furiganaRuleLevels[rule][level]
                                  ? "bg-foreground border-foreground"
                                  : "bg-background/40 border-border"
                              }`}
                            >
                              <Text
                                className={`text-xs font-medium ${
                                  draftSettings.furiganaRuleLevels[rule][level]
                                    ? "text-background"
                                    : "text-muted-foreground"
                                }`}
                              >
                                {levelLabel}
                              </Text>
                            </Pressable>
                          ))}
                        </View>
                      </View>
                    ))}
                  </View>

                  <View className="rounded-2xl border border-border/70 bg-muted/20 px-3 py-3">
                    <SwitchRow
                      label="Counters"
                      hint="Show furigana for counters."
                      value={draftSettings.readerCounterFurigana}
                      onValueChange={(value) =>
                        setDraftSettings((prev) => ({ ...prev, readerCounterFurigana: value }))
                      }
                      className="gap-3"
                      labelClassName="font-medium"
                    />
                  </View>

                  <View className="rounded-2xl border border-border/70 bg-muted/20 px-3 py-3">
                    <SwitchRow
                      label="Names"
                      hint="Show furigana for names."
                      value={draftSettings.readerNameFurigana}
                      onValueChange={(value) =>
                        setDraftSettings((prev) => ({ ...prev, readerNameFurigana: value }))
                      }
                      className="gap-3"
                      labelClassName="font-medium"
                    />
                  </View>

                  <View className="gap-2">
                    <Pressable
                      onPress={() => setShowAdvancedReadingPatterns((prev) => !prev)}
                      aria-expanded={showAdvancedReadingPatterns}
                      className="px-1 py-1 flex-row items-center gap-1.5"
                    >
                      {showAdvancedReadingPatterns ? (
                        <ChevronDown size={16} className="text-muted-foreground" />
                      ) : (
                        <ChevronRight size={16} className="text-muted-foreground" />
                      )}
                      <Text className="text-sm font-medium text-muted-foreground">
                        Advanced furigana
                      </Text>
                    </Pressable>
                    <View className="relative">
                      <View
                        {...unseen(true)}
                        pointerEvents="none"
                        className="absolute inset-x-0 top-0 opacity-0 pb-1"
                        onLayout={(event) => {
                          const nextHeight = event.nativeEvent.layout.height;
                          if (nextHeight > 0 && nextHeight !== advancedReadingPatternsHeight) {
                            setAdvancedReadingPatternsHeight(nextHeight);
                          }
                        }}
                      >
                        {hasSourceFurigana && (
                          <View className="rounded-2xl border border-border/70 bg-muted/20 px-3 py-3 mb-2">
                            <SwitchRow
                              label="Source furigana"
                              hint="Use furigana already embedded in the book."
                              value={draftSettings.sourceFuriganaEnabled}
                              onValueChange={(value) =>
                                setDraftSettings((prev) => ({
                                  ...prev,
                                  sourceFuriganaEnabled: value,
                                }))
                              }
                              className="gap-3"
                              labelClassName="font-medium"
                            />
                          </View>
                        )}
                        {readingPatternRules.map(([rule, label]) => (
                          <View
                            key={`${rule}-measure`}
                            className="rounded-2xl border border-border/70 bg-muted/20 px-3 py-3 gap-2"
                          >
                            <View className="flex-row items-center justify-between gap-3">
                              <Text className="text-sm font-medium text-foreground">{label}</Text>
                              <Text className="text-[11px] text-muted-foreground">
                                {formatSelectedLevels(rule)}
                              </Text>
                            </View>
                            <View className="flex-row flex-wrap gap-1.5">
                              {matchLevelOptions.map(([level, levelLabel]) => (
                                <Pressable
                                  key={`${rule}-${level}`}
                                  accessibilityLabel={`${label}, ${levelLabel}`}
                                  selected={draftSettings.furiganaRuleLevels[rule][level]}
                                  onPress={() =>
                                    setDraftSettings((prev) => ({
                                      ...prev,
                                      furiganaRuleLevels: {
                                        ...prev.furiganaRuleLevels,
                                        [rule]: {
                                          ...prev.furiganaRuleLevels[rule],
                                          [level]: !prev.furiganaRuleLevels[rule][level],
                                        },
                                      },
                                    }))
                                  }
                                  className={`px-3 py-1.5 rounded-full border ${
                                    draftSettings.furiganaRuleLevels[rule][level]
                                      ? "bg-foreground border-foreground"
                                      : "bg-background/40 border-border"
                                  }`}
                                >
                                  <Text
                                    className={`text-xs font-medium ${
                                      draftSettings.furiganaRuleLevels[rule][level]
                                        ? "text-background"
                                        : "text-muted-foreground"
                                    }`}
                                  >
                                    {levelLabel}
                                  </Text>
                                </Pressable>
                              ))}
                            </View>
                          </View>
                        ))}
                      </View>
                      <Animated.View
                        style={{
                          height: advancedReadingPatternsAnim.interpolate({
                            inputRange: [0, 1],
                            outputRange: [0, advancedReadingPatternsHeight + 16],
                          }),
                          opacity: advancedReadingPatternsAnim.interpolate({
                            inputRange: [0, 1],
                            outputRange: [0, 1],
                          }),
                          overflow: "hidden",
                        }}
                      >
                        <View
                          {...unseen(!showAdvancedReadingPatterns)}
                          className="gap-2 pb-3"
                          pointerEvents={showAdvancedReadingPatterns ? "auto" : "none"}
                        >
                          {hasSourceFurigana && (
                            <View className="rounded-2xl border border-border/70 bg-muted/20 px-3 py-3">
                              <SwitchRow
                                label="Source furigana"
                                hint="Use furigana already embedded in the book."
                                value={draftSettings.sourceFuriganaEnabled}
                                onValueChange={(value) =>
                                  setDraftSettings((prev) => ({
                                    ...prev,
                                    sourceFuriganaEnabled: value,
                                  }))
                                }
                                className="gap-3"
                                labelClassName="font-medium"
                              />
                            </View>
                          )}
                          {readingPatternRules.map(([rule, label]) => (
                            <View
                              key={rule}
                              className="rounded-2xl border border-border/70 bg-muted/20 px-3 py-3 gap-2"
                            >
                              <View className="flex-row items-center justify-between gap-3">
                                <Text className="text-sm font-medium text-foreground">{label}</Text>
                                <Text className="text-[11px] text-muted-foreground">
                                  {formatSelectedLevels(rule)}
                                </Text>
                              </View>
                              <View className="flex-row flex-wrap gap-1.5">
                                {matchLevelOptions.map(([level, levelLabel]) => (
                                  <Pressable
                                    key={`${rule}-${level}`}
                                    accessibilityLabel={`${label}, ${levelLabel}`}
                                    selected={draftSettings.furiganaRuleLevels[rule][level]}
                                    onPress={() =>
                                      setDraftSettings((prev) => ({
                                        ...prev,
                                        furiganaRuleLevels: {
                                          ...prev.furiganaRuleLevels,
                                          [rule]: {
                                            ...prev.furiganaRuleLevels[rule],
                                            [level]: !prev.furiganaRuleLevels[rule][level],
                                          },
                                        },
                                      }))
                                    }
                                    className={`px-3 py-1.5 rounded-full border ${
                                      draftSettings.furiganaRuleLevels[rule][level]
                                        ? "bg-foreground border-foreground"
                                        : "bg-background/40 border-border"
                                    }`}
                                  >
                                    <Text
                                      className={`text-xs font-medium ${
                                        draftSettings.furiganaRuleLevels[rule][level]
                                          ? "text-background"
                                          : "text-muted-foreground"
                                      }`}
                                    >
                                      {levelLabel}
                                    </Text>
                                  </Pressable>
                                ))}
                              </View>
                            </View>
                          ))}
                        </View>
                      </Animated.View>
                    </View>
                  </View>

                  <Separator className="opacity-40" />

                  <View className="rounded-2xl border border-border/70 bg-muted/20 px-3 py-3">
                    <SwitchRow
                      label="Bookmarked words"
                      hint="Highlight bookmarked words in the reader."
                      value={draftSettings.readerBookmarkHighlights}
                      onValueChange={(value) =>
                        setDraftSettings((prev) => ({ ...prev, readerBookmarkHighlights: value }))
                      }
                      className="gap-3"
                      labelClassName="font-medium"
                    />
                    {draftSettings.readerBookmarkHighlights &&
                      areListsLoaded &&
                      !hasWordsToMark && (
                        <Text className="mt-3 text-xs text-muted-foreground">
                          No words to mark yet: only those in your own lists are marked, not those
                          in the default lists.
                        </Text>
                      )}
                    {draftSettings.readerBookmarkHighlights && hasWordsToMark && (
                      <View className="mt-3 gap-2">
                        <Text className="text-xs text-muted-foreground">
                          Every list at once marks about a third of a page. Tap a list to leave it
                          out.
                        </Text>
                        <View className="flex-row flex-wrap gap-2">
                          {highlightableLists.map((list) => {
                            const isOn = !readerHighlightExcludedListIds.includes(list.id);
                            return (
                              <Pressable
                                key={list.id}
                                selected={isOn}
                                onPress={() =>
                                  setReaderHighlightExcludedListIds((prev) =>
                                    prev.includes(list.id)
                                      ? prev.filter((id) => id !== list.id)
                                      : [...prev, list.id],
                                  )
                                }
                                className={`rounded-full border px-3 py-1 ${
                                  isOn
                                    ? "border-primary bg-primary/15"
                                    : "border-border bg-muted/30"
                                }`}
                              >
                                <Text
                                  className={`text-xs ${
                                    isOn ? "text-primary" : "text-muted-foreground"
                                  }`}
                                >
                                  {list.name}
                                </Text>
                              </Pressable>
                            );
                          })}
                        </View>
                      </View>
                    )}
                  </View>

                  <View className="rounded-2xl border border-border/70 bg-muted/20 px-3 py-3">
                    <SwitchRow
                      label="Page animations"
                      hint="Animate page turns in the reader."
                      value={draftSettings.pageAnimations}
                      onValueChange={(value) =>
                        setDraftSettings((prev) => ({ ...prev, pageAnimations: value }))
                      }
                      className="gap-3"
                      labelClassName="font-medium"
                    />
                  </View>
                </ScrollView>
              )}
            </View>

            {copyTooltip && copyTooltip !== leftBehind && (
              <HighlightToolbar
                tooltip={copyTooltip}
                readerHeight={readerHeight}
                bottomBoundaryY={toolbarBottomBoundaryY}
                isDark={isDark}
                copied={copied}
                onCopy={handleCopy}
                onCopyText={handleCopyText}
                onExplain={handleExplainText}
                bookTitle={book?.title}
              />
            )}

            {wayBack !== null && !showSettings && !showJumpSlider && (
              <WayBack
                percent={wayBack}
                onPress={() => {
                  void goWayBack();
                  readerViewRef.current?.focus();
                }}
              />
            )}
            <EndOfBook times={timesPastEnd} />

            {showJumpSlider && (
              <JumpSlider
                initialPercent={jumpPercent}
                isDark={isDark}
                onJump={(percent) => {
                  void jumpToPercent(percent);
                  readerViewRef.current?.focus();
                }}
                onDismiss={() => {
                  dismissJumpSlider();
                  readerViewRef.current?.focus();
                }}
              />
            )}

            <FuriganaPinSheet
              visible={furiganaPinTarget !== null}
              run={furiganaPinTarget?.run ?? ""}
              candidates={furiganaPinTarget?.candidates ?? []}
              loading={furiganaPinTarget?.candidates == null}
              pinnedReading={furiganaPinTarget?.pinnedReading ?? null}
              onChoose={handleChooseFuriganaReading}
              onRemove={handleRemoveFuriganaPin}
              onClose={closeFuriganaPinSheet}
            />

            {pageWords && (
              <PageWords
                list={pageWords}
                isAway={isPopupOpen}
                onChoose={tapPageWord}
                onRetry={openPageWords}
                onClose={closePageWords}
              />
            )}

            <DictionaryPopup
              visible={showLookupPopup}
              loading={lookupLoading}
              errorMessage={lookupError}
              query={lookupQuery}
              explanation={visibleSentenceExplanation}
              onClose={closePopup}
              onPanelTopChange={handleLookupPopupTopChange}
              results={lookupResults}
            />
          </>
        ) : null}

        <PhasedLoadingOverlay
          key={`reader-load-${loadingState.runId}`}
          visible={loadingState.visible}
          isDark={isDark}
          title={loadingState.title}
          detail={loadingState.detail}
          currentStep={loadingState.currentStep}
          totalSteps={loadingState.totalSteps}
          stepDurationMs={loadingState.stepDurationMs}
        />
      </View>
    </CustomHeaderScreen>
  );
}
