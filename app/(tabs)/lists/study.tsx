import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  View,
  ActionSheetIOS,
  KeyboardAvoidingView,
  Platform,
  Modal,
  TextInput,
  ActivityIndicator,
  AppState,
  useWindowDimensions,
  type PlatformIOSStatic,
  ScrollView,
} from "react-native";
import { useFocusEffect, useLocalSearchParams, useNavigation, usePathname } from "expo-router";
import { useSafeGoBack, useTabRouter } from "@/lib/navigation";
import {
  COLUMN_WIDTHS,
  useContainerWidth,
  useIsTablet,
  remOfClasses,
} from "@/lib/use-container-width";
import { MnemonicText } from "@/components/MnemonicText";
import { PrimitiveChips } from "@/components/PrimitiveChips";
import { useMnemonicData } from "@/hooks/useMnemonicData";
import { withBuiltInLists } from "@/components/BuiltInLists";
import { MnemonicClozeInput } from "@/components/MnemonicClozeInput";
import { shouldAskAsCloze } from "@/lib/rtk-cloze";
import { cardsIn, rtkReviewScope, singleList, type ListScope } from "@/lib/list-scope";
import { isRtkReviewList } from "@/lib/rtk-review";
import { isClosedUserDbConnectionError } from "@/db/db-errors";
import type { WrappedUserDb } from "@/db/user-db";
import { SRS_CARD_SELECT } from "@/db/srs-card-columns";
import { INITIAL_INTERVAL, resolveNewPerSession, UNLIMITED } from "@/stores/simple-srs";
import { countCards, loadSimpleQueuePools } from "@/db/simple-queue";
import { addMissingCards, dropSpareCards, readLiveCard } from "@/db/missing-cards";
import { allowMoreNewWords, readNewWordsLeft } from "@/db/new-words";
import {
  BACK_FONT_SIZES,
  backLineHeight,
  linesOfMeaning,
  accentOf,
  fitWord,
  getFaceText,
  sidesOfWord,
  typedSidesOfWord,
  getKanjiFaceText,
  resolveKeywordFace,
  withoutKeyword,
  shownFaces,
  sortFaces,
} from "@/lib/card-faces";
import { pointerTap, pressBesideGesture } from "@/lib/beside-gesture";
import { measureInViewport, viewportPosition } from "@/lib/viewport-position";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  CustomHeaderScreen,
  HeaderPlaceholder,
  NavigatingOverlay,
  useWebBackdrop,
} from "@/components/CustomHeaderScreen";
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  withSequence,
  interpolate,
  runOnJS,
  Easing,
} from "react-native-reanimated";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { Pressable } from "@/components/ui/pressable";
import { focusField, TapArea } from "@/components/ui/tap-area";
import { RATING_COLORS } from "@/components/rating-colors";
import { letterClass } from "@/components/typing-colors";
import { Text } from "@/components/ui/text";
import { announce } from "@/lib/announce";
import { announceAnswer } from "@/lib/announce-answer";
import {
  countCard,
  fsrsStepsLeft,
  noteStepsLeft,
  simpleStepsLeft,
  sumUpOrder,
  sumUpSession,
  type SessionCards,
} from "@/lib/session-progress";
import { spokenEntry, spokenKanji } from "@/lib/spoken-entry";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBackground } from "@/components/ui/dialog";
import { Card } from "@/components/ui/card";
import { FlashcardSettingsModal } from "@/components/FlashcardSettingsModal";
import { SessionCount } from "@/components/SessionCount";
import { StudyStatisticsModal } from "@/components/StudyStatisticsModal";
import { X, Settings, Info, Check, ChevronLeft, ChevronRight, Mic, Flag } from "@/lib/icons";
import { useVoiceRecognition } from "@/lib/voice-recognition";
import { isHeardAs } from "@/lib/heard-word";
import { isSaidLike } from "@/db/same-sound";
import { PitchAccent, splitMorae } from "@/components/PitchAccent";
import { playEntryAudio } from "@/lib/audio";
import { usePrepareRecordings } from "@/hooks/usePrepareRecordings";
import {
  getTargetReading,
  getDisplayText,
  getAcceptedReadings,
  getKanjiColor,
  type CharStatus,
} from "@/lib/typing-utils";
import { evaluateTypingInput } from "@/lib/typing-core";
import { useAnswerPause } from "@/hooks/useAnswerPause";
import { useRecount } from "@/hooks/useRecount";
import { useDatabase } from "@/db/provider";
import { useUserDb } from "@/db/user-provider";
import { isElsewhereError, startsEdit } from "@/db/web-lock";
import { alert, confirm } from "@/lib/confirm";
import { describeLoadFailure } from "@/lib/describe-failure";
import { LoadFailed } from "@/components/LoadFailed";
import { describeAnswers, type GivenAnswer } from "@/lib/describe-answers";
import { describeCount } from "@/lib/describe-count";
import { getUserDrizzle } from "@/db/drizzle";
import { readTwinReadings } from "@/db/same-meaning";
import { getEntries } from "@/db/search";
import { reviewCard, Rating, getFsrsInstance, previewIntervals } from "@/stores/srs";
import { formatInterval as formatDueInterval } from "@/lib/format-interval";
import { japaneseFontStyle } from "@/lib/japanese-font";
import { nextSimpleReview, endOfLogicalDayISO, getEndOfLogicalDay } from "@/stores/simple-srs";
import { useAtomValue } from "jotai";
import { useFeature } from "@/stores/flags";
import { useListsStore, readList } from "@/stores/lists";
import {
  flashcardFlipAnimationAtom,
  flashcardSwipeAnimationAtom,
  flashcardButtonAnimationAtom,
  dayResetHourAtom,
} from "@/stores/settings";
import { markForReview, removeMark, unmarkForReview } from "@/lib/review-marks";
import { isEphemeralListId, listFlaggedIn } from "@/lib/smart-review";
import { getDayStartISO, getLogicalToday, sqlDayExpr } from "@/lib/day-boundary";
import {
  shouldCheckConfusion,
  findConfusedWords,
  findMeaningConfusion,
  type ConfusedWordResult,
} from "@/lib/confused-words";
import { spellingOf } from "@/lib/word-spelling";
import {
  deletePracticeEvent,
  logPracticeEvent,
  logSessionSummary,
  recordConfusion,
  takeBackConfusion,
  type PracticeMode,
  type RecordedConfusion,
} from "@/lib/practice-logger";
import {
  answerInPlace,
  undoInPlace,
  nextSequentialCards,
  readOrderProgress,
  startOver,
  type SequentialRow,
  type PlacedAnswer,
} from "@/lib/study-place";
import { dropFocus, isComposing, isStudyKey, keepFocusOffClicked } from "@/lib/study-keys";
import { getSimilarKanjiAsync, getKanjiBatchAsync } from "@/db/kanji-search";
import { useSync } from "@/db/sync-provider";
import { listItemKey } from "@/db/types";
import type { DictEntry, KanjiCharacter, CardFace, SrsCardRow, FlashcardMode } from "@/db/types";
import type { Card as FsrsCard, Grade } from "ts-fsrs";

const CONFUSION_COOLDOWN_HOURS = 24;

/** Words a sequential list loads at a time, besides those failed before. */
const SEQUENTIAL_BATCH = 10;

const CARD_PEEK = 24;
const CARD_GAP = 16;
/** Of the card in view, whose neighbours show at the edges of the page. */
const cardWidthIn = (pageWidth: number) => pageWidth - 2 * (16 + CARD_PEEK + CARD_GAP);
/** Beside a word as wide as its card. */
const WORD_MARGIN = 12;
/** Of the number of a pitch accent, in characters of its word. */
const PITCH_TYPE_WIDTH = 1.5;
const SWIPE_THRESHOLD = 50;
const SWIPE_VELOCITY = 500;
const SLIDE_DURATION = 250;
const FLIP_DURATION = 300;

interface FloatingRating {
  key: number;
  label: string;
  className: string;
  x: number;
  y: number;
}

// ─── Floating rating label (floats up from button and fades) ───
function RatingFloat({
  label,
  className,
  screenX,
  screenY,
  onDone,
}: {
  label: string;
  className: string;
  screenX: number;
  screenY: number;
  onDone: () => void;
}) {
  const translateY = useSharedValue(0);
  const opacity = useSharedValue(1);

  useEffect(() => {
    translateY.value = withTiming(-60, { duration: 800, easing: Easing.out(Easing.quad) });
    opacity.value = withTiming(0, { duration: 800, easing: Easing.in(Easing.quad) });
    const timer = setTimeout(onDone, 900);
    return () => clearTimeout(timer);
  }, []);

  const style = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
    opacity: opacity.value,
  }));

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        {
          position: viewportPosition,
          top: screenY - 8,
          left: screenX - 40,
          width: 80,
          alignItems: "center",
          zIndex: 100,
        },
        style,
      ]}
    >
      <Text className={className} style={{ fontWeight: "800", fontSize: 18 }}>
        {label}
      </Text>
    </Animated.View>
  );
}

function generateId(): string {
  return Date.now().toString(36) + Math.random().toString(36).substring(2, 9);
}

/** What rating an earlier card again costs, as the schedule of each answer builds on those before. */
const describeTakenBack = (answers: number) =>
  answers === 1
    ? "The answer after this one is taken back as well."
    : `The ${answers} answers after this one are taken back as well.`;

const TWIN_TYPED = "Also right. Another word with this meaning is asked.";

// --- Self-contained typing input component ---
function TypingInput({
  entry,
  inputRef,
  onComplete,
  frontFaceIsKanji,
  twinReadings,
}: {
  entry: DictEntry;
  inputRef: React.RefObject<TextInput | null>;
  onComplete: (wasCorrect: boolean) => void;
  frontFaceIsKanji: boolean;
  /** Of the words that the front asks for just as well. */
  twinReadings?: string[];
}) {
  const [typedRomaji, setTypedRomaji] = useState("");
  const [readingRevealed, setReadingRevealed] = useState(false);
  const [done, setDone] = useState(false);
  const [isKanaInput, setIsKanaInput] = useState(false);
  /** The input, while it is a whole reading that could still go on. */
  const [waitingFor, setWaitingFor] = useState<string | null>(null);
  /** Whether a twin was typed last. */
  const [isTwinTold, setIsTwinTold] = useState(false);

  const displayText = getDisplayText(entry);
  const evaluate = (raw: string, isKana: boolean) =>
    evaluateTypingInput({
      raw,
      target: getTargetReading(entry),
      acceptedReadings: getAcceptedReadings(entry),
      isKanaInput: isKana,
      twinReadings,
    });
  // Another reading than the first is shown once the learner types it
  const { reading: targetReading, statuses: charStatuses } = evaluate(typedRomaji, isKanaInput);
  const targetChars = [...targetReading];
  const displayChars = [...displayText];
  const displayDiffersFromReading = displayText !== targetReading;

  useEffect(() => {
    const t = setTimeout(() => inputRef.current?.focus(), 100);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (Platform.OS !== "web") return;

    function handleClearWord(e: KeyboardEvent) {
      if (done || e.key !== "Backspace" || (!e.metaKey && !e.ctrlKey) || isComposing(e)) return;
      if (document.activeElement !== (inputRef.current as unknown as HTMLElement | null)) return;

      e.preventDefault();
      e.stopPropagation();
      setTypedRomaji("");
    }

    document.addEventListener("keydown", handleClearWord, true);
    return () => document.removeEventListener("keydown", handleClearWord, true);
  }, [done]);

  // Pitch accent data
  const pitch = entry.pitchAccents.find((pa) => pa.reading === targetReading);
  const morae = pitch ? splitMorae(targetReading) : [];
  const moraCharOffsets: number[] = [];
  if (pitch) {
    let offset = 0;
    for (const mora of morae) {
      moraCharOffsets.push(offset);
      offset += mora.length;
    }
  }

  const coloredMoraRenderer = (mora: string, moraIndex: number) => {
    const start = moraCharOffsets[moraIndex] ?? 0;
    return (
      <View className="flex-row">
        {[...mora].map((char, ci) => {
          const charIdx = start + ci;
          return (
            <Text key={ci} className={`text-sm ${letterClass(charStatuses[charIdx])}`}>
              {char}
            </Text>
          );
        })}
      </View>
    );
  };

  function handleInput(raw: string) {
    if (done) return;

    // Detect kana keyboard
    let kanaInput = isKanaInput;
    if (raw.length > 0) {
      const lastCode = raw.charCodeAt(raw.length - 1);
      kanaInput = lastCode >= 0x3040 && lastCode <= 0x30ff;
      setIsKanaInput(kanaInput);
    }

    setTypedRomaji(raw);
    setIsTwinTold(false);

    const {
      statuses,
      flickPending: isFlickPending,
      isCorrect,
      waiting,
      overrun,
      twin,
    } = evaluate(raw, kanaInput);
    setWaitingFor(waiting || twin === "whole" ? raw : null);

    // Reveal the reading on mistype (but not if flick-pending)
    if (!isFlickPending && statuses.some((s) => s === "wrong")) setReadingRevealed(true);

    if (isCorrect) {
      finish(true);
      return;
    }

    if (overrun) finish(false);
  }

  function finish(wasCorrect: boolean) {
    setDone(true);
    setWaitingFor(null);
    inputRef.current?.blur();
    onComplete(wasCorrect);
  }

  /** Is no answer: the card goes on asking, and nothing is stored. */
  function tellTwin() {
    setTypedRomaji("");
    setWaitingFor(null);
    setIsTwinTold(true);
    announce(TWIN_TYPED);
  }

  /** Takes a whole reading, of the word or of a twin, that could go on. False if there is none. */
  function takeWaitingAnswer(): boolean {
    if (done) return false;
    const { waiting, twin } = evaluate(typedRomaji, isKanaInput);
    if (waiting) finish(true);
    else if (twin === "whole") tellTwin();
    return waiting || twin === "whole";
  }
  useAnswerPause(waitingFor, takeWaitingAnswer);

  function handleSubmitEditing() {
    if (done || takeWaitingAnswer()) return;
    // Meant for the twin, which the pause has taken just before: no wish for a hint.
    if (isTwinTold && typedRomaji === "") return setIsTwinTold(false);
    if (evaluate(typedRomaji, isKanaInput).twin === "either") return tellTwin();
    if (!readingRevealed) {
      // First Enter: reveal the reading as a hint
      setReadingRevealed(true);
    } else {
      // Second Enter: give up
      finish(false);
    }
  }

  return (
    <Pressable
      pressedBy="pointer"
      onPress={() => inputRef.current?.focus()}
      className="items-center"
    >
      {/* Furigana row (only when front face is kanji and display differs from reading) */}
      {frontFaceIsKanji &&
        displayDiffersFromReading &&
        (readingRevealed ? (
          pitch ? (
            <PitchAccent
              accent={pitch}
              renderMora={coloredMoraRenderer}
              lineColor={
                charStatuses[0] === "correct"
                  ? "#22c55e"
                  : charStatuses[0] === "wrong"
                    ? "#ef4444"
                    : charStatuses[0] === "pending"
                      ? "#86efac"
                      : "#a1a1aa"
              }
            />
          ) : (
            <View className="flex-row">
              {targetChars.map((char, i) => (
                <Text key={i} className={`text-sm ${letterClass(charStatuses[i])}`}>
                  {char}
                </Text>
              ))}
            </View>
          )
        ) : (
          // Keeps the room of the reading, and lets no screen reader have it.
          <View aria-hidden pointerEvents="none" style={{ opacity: 0 }}>
            {pitch ? (
              <PitchAccent accent={pitch} />
            ) : (
              <Text className="text-sm">{targetReading}</Text>
            )}
          </View>
        ))}

      {/* Display text with color coding */}
      {frontFaceIsKanji ? (
        <View className="flex-row">
          {displayChars.map((char, i) => {
            const color = getKanjiColor(displayChars, charStatuses, targetChars.length, i);
            const colorClass = letterClass(color, "text-foreground");
            return (
              <Text key={i} className={`text-3xl font-bold ${colorClass}`}>
                {char}
              </Text>
            );
          })}
        </View>
      ) : (
        // The letters found so far, and a line for each that is missing: the reading is what is asked.
        <View aria-hidden={!readingRevealed} className="flex-row justify-center">
          {targetChars.map((char, i) => (
            <Text key={i} className={`text-2xl font-bold ${letterClass(charStatuses[i])}`}>
              {readingRevealed || charStatuses[i] === "correct" ? char : "＿"}
            </Text>
          ))}
        </View>
      )}

      {/* Visible TextInput -- triggers virtual keyboard on mobile */}
      <TextInput
        ref={inputRef}
        className="mt-4 w-48 min-h-10 rounded-lg border border-border bg-background px-3 py-0 text-center text-foreground text-lg placeholder:text-muted-foreground"
        value={typedRomaji}
        onChangeText={handleInput}
        onSubmitEditing={handleSubmitEditing}
        autoCapitalize="none"
        autoCorrect={false}
        blurOnSubmit={false}
        placeholder="Type reading..."
        accessibilityLabel="Reading"
      />
      {isTwinTold && (
        <Text className="mt-2 text-center text-sm text-muted-foreground">{TWIN_TYPED}</Text>
      )}
    </Pressable>
  );
}

const IS_WEB = Platform.OS === "web";

/** Of a rating button, without the sign for the Enter key that may stand beside it. */
const ratingName = (rating: string, interval?: string | false | null) =>
  interval ? `${rating}, ${interval}` : rating;

/** Of a side of the card. A browser still reads out what is only transparent, and Tab finds it. */
function seen(opacity: 0 | 1) {
  "worklet";
  return IS_WEB
    ? { opacity, visibility: opacity ? ("visible" as const) : ("hidden" as const) }
    : { opacity };
}

const BASE_FONT_SIZE = 84;
const MAX_ENGLISH_FONT_SIZE = 18;
/** Less where the window or the keyboard leaves less. */
const CARD_HEIGHT = 400;
const MAX_KEYWORD_FONT_SIZE = 34;
interface FaceStyle {
  fontSize: number;
  lineHeight: number;
  textAlign: "center";
}

function scaledFontStyle(count: number, face: CardFace): FaceStyle {
  const scale = 1 / (1 + (count - 1) * 0.5);
  const typeFactor =
    face === "english" || face === "keyword"
      ? 0.5
      : face === "kana"
        ? 0.8
        : face === "mnemonic"
          ? 0.22
          : 1;
  let size = Math.round(BASE_FONT_SIZE * scale * typeFactor);
  if (face === "english") size = Math.min(size, MAX_ENGLISH_FONT_SIZE);
  if (face === "keyword") size = Math.min(size, MAX_KEYWORD_FONT_SIZE);
  if (face === "mnemonic") size = Math.min(size, 18);
  return faceStyle(size);
}

const faceStyle = (fontSize: number): FaceStyle => ({
  fontSize,
  lineHeight: Math.round(fontSize * 1.3),
  textAlign: "center",
  ...japaneseFontStyle(fontSize),
});

// --- Self-contained card view: owns flip animation, stats, content rendering ---
interface StudyCardViewProps {
  item: QueueItem;
  /** Of the card, which has less in a low window or above a keyboard. */
  height: number;
  /** The one in view, and so the only one for the keys and screen readers. */
  isCurrent: boolean;
  /** What a screen reader on a phone can do with it besides turning it, by name. */
  otherActions: Record<string, () => void>;
  status: CardStatus;
  initialFlipped: boolean;
  disableFlipAnimation: boolean;
  frontFaces: CardFace[];
  backFaces: CardFace[];
  flashcardMode: FlashcardMode;
  /** Of the list, so that a card sliding in has the front it will be typed under. */
  typingMode: boolean;
  /** Of the other words of the list that have the meaning of this one. */
  twinReadings?: string[];
  // Voice (only active for cursor card)
  voiceStatus: "idle" | "correct" | "wrong";
  voiceHeard: string | null;
  isListening: boolean;
  voiceMode: boolean;
  mnemonicCloze: boolean;
  // Mark for review (omit to hide the flag button, e.g. when studying marked cards)
  isMarkedForReview?: boolean;
  onMarkForReview?: () => void;
  // Callbacks
  onFlip: () => void;
  onTypingComplete: (wasCorrect: boolean, askedAsCloze: boolean) => void;
  onInfoPress: () => void;
}

interface StudyCardViewHandle {
  toggle: () => void;
  putCursorInField: () => void;
}

const StudyCardView = React.memo(
  React.forwardRef<StudyCardViewHandle, StudyCardViewProps>(function StudyCardView(
    {
      item,
      height,
      isCurrent,
      otherActions,
      status,
      initialFlipped,
      disableFlipAnimation,
      frontFaces,
      backFaces,
      flashcardMode,
      voiceStatus,
      voiceHeard,
      isListening,
      typingMode,
      twinReadings,
      voiceMode,
      mnemonicCloze,
      isMarkedForReview,
      onMarkForReview,
      onFlip,
      onTypingComplete,
      onInfoPress,
    },
    ref,
  ) {
    const screenWidth = useContainerWidth();
    const { fontScale = 1 } = useWindowDimensions();
    const mnemonicData = useMnemonicData(item.kind === "kanji" ? item.kanji.literal : null);
    // The notes load a tick after the card mounts, so this falls back to the
    // course's keyword rather than hiding the face until they arrive.
    const { course } = useDatabase();
    const hasRtk = useFeature("rtk");
    const keywordText =
      item.kind === "kanji" && hasRtk
        ? resolveKeywordFace(
            mnemonicData.primaryKeywords[0],
            course?.frames.get(item.kanji.literal)?.keyword,
          )
        : "";
    function canRenderFace(face: CardFace): boolean {
      if (face === "keyword") return !!keywordText;
      if (face !== "mnemonic") return true;
      if (item.kind !== "kanji") return false;
      return !!mnemonicData.mnemonic;
    }
    const shownFront = shownFaces(frontFaces, canRenderFace);
    const shownBack = shownFaces(backFaces, canRenderFace, ["keyword", "english", "kanji"]);
    const sides =
      item.kind === "entry"
        ? (typingMode ? typedSidesOfWord : sidesOfWord)(item.entry, shownFront, shownBack)
        : { front: shownFront, above: shownFront, below: shownBack };
    // Per-card flip animation
    const flipProgress = useSharedValue(initialFlipped ? 1 : 0);
    const [flipped, setFlipped] = useState(initialFlipped);
    /** Of what is on the back. With large text it can be higher than the card. */
    const [backHeight, setBackHeight] = useState(0);
    const backRef = useRef<ScrollView>(null);
    useEffect(() => {
      if (flipped) backRef.current?.scrollTo({ y: 0, animated: false });
    }, [flipped]);
    const prevInitialFlipped = useRef(initialFlipped);

    // React to parent changing flip state (voice recognition flip, or re-rate reset)
    // Skip if card already matches (e.g. toggle() already flipped us)
    useEffect(() => {
      if (initialFlipped !== prevInitialFlipped.current) {
        prevInitialFlipped.current = initialFlipped;
        if (initialFlipped === flipped) return; // already in sync
        if (initialFlipped && !flipped) {
          // Parent wants us to flip (e.g. voice recognition correct)
          setFlipped(true);
          tellAnswer();
          if (disableFlipAnimation) {
            flipProgress.value = 1;
          } else {
            flipProgress.value = 0;
            flipProgress.value = withTiming(1, {
              duration: FLIP_DURATION,
              easing: Easing.inOut(Easing.ease),
            });
          }
        } else {
          // Reset (e.g. re-rate unflips future cards)
          setFlipped(initialFlipped);
          flipProgress.value = initialFlipped ? 1 : 0;
        }
      }
    }, [initialFlipped]);

    /** A screen reader stays on the button that turned the card, and the answer lies beside it. */
    function tellAnswer() {
      const answer =
        item.kind === "entry" ? spokenEntry(item.entry) : spokenKanji(item.kanji, keywordText);
      // Said aloud, it was right: a wrong one does not turn the card.
      takeBackAnswer.current =
        voiceStatus === "correct" ? announceAnswer(true, answer, true) : announce(answer);
    }

    // Turned back, or beside the next card, its answer is not to be found in the page.
    const takeBackAnswer = useRef<(() => void) | null>(null);
    useEffect(() => {
      if (flipped && isCurrent) return () => takeBackAnswer.current?.();
    }, [flipped, isCurrent]);

    function toggle() {
      if (!flipped) tellAnswer();
      turn();
    }

    function turn() {
      const wasFlipped = flipped;
      setFlipped(!wasFlipped);
      if (disableFlipAnimation) {
        flipProgress.value = wasFlipped ? 0 : 1;
      } else {
        flipProgress.value = wasFlipped ? 1 : 0;
        flipProgress.value = withTiming(wasFlipped ? 0 : 1, {
          duration: FLIP_DURATION,
          easing: Easing.inOut(Easing.ease),
        });
      }
      if (!wasFlipped) onFlip();
    }

    /** Of the field of the card, if it has one. */
    const inputRef = useRef<TextInput>(null);
    const putCursorInField = () => focusField(inputRef.current);
    React.useImperativeHandle(ref, () => ({ toggle, putCursorInField }));

    const frontFaceStyle = useAnimatedStyle(() => {
      const rotateX = interpolate(flipProgress.value, [0, 0.5], [0, 90]);
      const opacity = flipProgress.value < 0.5 ? 1 : 0;
      return {
        backfaceVisibility: "hidden" as const,
        transform: [{ perspective: 1000 }, { rotateY: `${rotateX}deg` }],
        ...seen(opacity),
      };
    });

    const backFaceStyle = useAnimatedStyle(() => {
      const rotateX = interpolate(flipProgress.value, [0.5, 1], [-90, 0]);
      const opacity = flipProgress.value >= 0.5 ? 1 : 0;
      return {
        backfaceVisibility: "hidden" as const,
        transform: [{ perspective: 1000 }, { rotateY: `${rotateX}deg` }],
        ...seen(opacity),
      };
    });

    // Stats & checks
    const stats = getCardStats(item.srsCard, flashcardMode);
    const checkCount = getCheckCount(item.srsCard, flashcardMode);

    const wordWidth = cardWidthIn(screenWidth) - 2 * WORD_MARGIN;

    // Render kana face with pitch accent visualization when available
    function renderFaceContent(
      face: CardFace,
      style: FaceStyle,
      opts?: { numberOfLines?: number; adjustsFontSizeToFit?: boolean; minimumFontScale?: number },
    ) {
      if (face === "mnemonic") {
        if (!canRenderFace(face)) return null;
        return (
          <View className="items-center gap-2">
            <MnemonicText
              mnemonic={mnemonicData.mnemonic}
              selfKeyword={mnemonicData.self}
              primitives={mnemonicData.primitives}
              className="text-base text-foreground text-center px-4"
              numberOfLines={opts?.numberOfLines}
            />
            <PrimitiveChips primitives={mnemonicData.primitives} className="px-4" />
          </View>
        );
      }
      const text =
        face === "keyword"
          ? keywordText
          : item.kind === "entry"
            ? getFaceText(item.entry, face)
            : getKanjiFaceText(item.kanji, face);

      const accent = face === "kana" && item.kind === "entry" ? accentOf(item.entry) : null;
      if (accent) {
        const moraCount = splitMorae(accent.reading).length;
        // Cap font size so all morae fit: card text area ≈ 45% of screen width
        const availableWidth = screenWidth * 0.45;
        const maxFontForFit = Math.floor(availableWidth / moraCount);
        // A mora such as きゅ is two characters wide, and [0] can stand behind them, smaller.
        const characters = [...accent.reading].length + PITCH_TYPE_WIDTH;
        // Each is a text of its own, which no phone shrinks when its text is set to be large.
        const widest = Math.floor(wordWidth / fontScale / characters);
        const MAX_PITCH_KANA = 36;
        const fontSize = Math.min(style.fontSize, maxFontForFit, widest, MAX_PITCH_KANA);
        const lineHeight = Math.round(fontSize * 1.3);
        return (
          <PitchAccent
            accent={accent}
            fontSize={fontSize}
            renderMora={(mora) => (
              <Text style={{ fontSize, lineHeight }} className="text-foreground">
                {mora}
              </Text>
            )}
          />
        );
      }

      // The back has small words, and wraps them.
      const isWord = opts?.adjustsFontSizeToFit === true;
      const fit = isWord ? fitWord(text, style.fontSize, wordWidth) : null;
      return (
        <Text
          style={fit && fit.size < style.fontSize ? faceStyle(fit.size) : style}
          className="text-foreground"
          // One more, as no line may begin with a ー or a ョ, which goes there with the one before.
          numberOfLines={fit && fit.lines > 1 ? fit.lines + 1 : opts?.numberOfLines}
          adjustsFontSizeToFit={opts?.adjustsFontSizeToFit}
          minimumFontScale={opts?.minimumFontScale}
        >
          {text}
        </Text>
      );
    }

    // --- Front content ---
    function renderFront() {
      const isTyping = typingMode && isCurrent && status === "pending" && item.kind === "entry";
      const clozeKeyword = mnemonicData.primaryKeywords[0] ?? null;
      // Only where there is something to blank: no story, or a story that never
      // names the keyword, falls through to the ordinary front.
      const isCloze = shouldAskAsCloze({
        enabled: mnemonicCloze,
        pending: status === "pending",
        isKanji: item.kind === "kanji",
        story: mnemonicData.mnemonic,
        keyword: clozeKeyword,
      });
      const handleTypingComplete = (wasCorrect: boolean) => {
        const answer =
          item.kind === "entry"
            ? spokenEntry(item.entry)
            : spokenKanji(item.kanji, clozeKeyword ?? keywordText);
        takeBackAnswer.current = announceAnswer(wasCorrect, answer, true);
        turn();
        onTypingComplete(wasCorrect, isCloze);
      };

      const renderableFront = sides.front;
      // What is actually on the front, not what was chosen: when the fallback
      // fires, typing mode would otherwise show the reading beside a kanji
      // prompt — the answer, next to the question.
      const frontIsKanji =
        item.kind === "entry" &&
        renderableFront[0] === "kanji" &&
        getDisplayText(item.entry) !== getTargetReading(item.entry);
      const primaryFront = renderableFront[0];
      const frontCount = renderableFront.length;
      const secondaryFaces = renderableFront.slice(1).map((face, i) => (
        <View key={`front-${i}`} style={{ marginTop: 4 }}>
          {renderFaceContent(face, scaledFontStyle(frontCount, face), {
            numberOfLines: face === "english" ? 3 : face === "keyword" ? 2 : 1,
            adjustsFontSizeToFit: face !== "english" && face !== "mnemonic" && face !== "keyword",
            minimumFontScale: 0.5,
          })}
        </View>
      ));

      return (
        <View className="items-center justify-center flex-1">
          {isCloze && clozeKeyword && mnemonicData.mnemonic ? (
            <MnemonicClozeInput
              key={item.kind === "kanji" ? item.kanji.literal : ""}
              keyword={clozeKeyword}
              story={mnemonicData.mnemonic}
              primitives={mnemonicData.primitives}
              inputRef={inputRef}
              onComplete={handleTypingComplete}
            />
          ) : isTyping && frontIsKanji && item.kind === "entry" ? (
            <TapArea onTap={putCursorInField}>
              <TypingInput
                key={item.entry.id}
                entry={item.entry}
                inputRef={inputRef}
                frontFaceIsKanji
                onComplete={handleTypingComplete}
              />
            </TapArea>
          ) : (
            <>
              {primaryFront &&
                renderFaceContent(primaryFront, scaledFontStyle(frontCount, primaryFront), {
                  numberOfLines:
                    primaryFront === "english" ? 3 : primaryFront === "keyword" ? 2 : 1,
                  adjustsFontSizeToFit:
                    primaryFront !== "english" &&
                    primaryFront !== "mnemonic" &&
                    primaryFront !== "keyword",
                  minimumFontScale: 0.5,
                })}
              {isTyping && item.kind === "entry" && (
                <View className="mt-6 items-center w-full px-4">
                  <TapArea onTap={putCursorInField}>
                    <TypingInput
                      key={item.entry.id}
                      entry={item.entry}
                      inputRef={inputRef}
                      frontFaceIsKanji={false}
                      twinReadings={renderableFront.includes("kanji") ? undefined : twinReadings}
                      onComplete={handleTypingComplete}
                    />
                  </TapArea>
                </View>
              )}
            </>
          )}
          {secondaryFaces}
          {!isTyping && voiceMode && item.kind === "entry" && (
            <View className="mt-6 items-center">
              {voiceStatus === "correct" ? (
                <Text className="text-lg font-bold text-success">Correct!</Text>
              ) : voiceStatus === "wrong" ? (
                <>
                  <Text className="text-lg font-bold text-destructive">Try again</Text>
                  {voiceHeard && (
                    <Text className="text-sm text-muted-foreground mt-1">Heard: {voiceHeard}</Text>
                  )}
                </>
              ) : (
                <>
                  <Mic
                    size={24}
                    className={isListening ? "text-primary" : "text-muted-foreground"}
                  />
                  <Text className="text-sm text-muted-foreground mt-1">Say the reading...</Text>
                </>
              )}
            </View>
          )}
        </View>
      );
    }

    // --- Back content ---
    function renderBack() {
      // Back face uses fixed smaller sizes — no adjustsFontSizeToFit needed
      function backFontStyle(face: CardFace) {
        const fontSize = BACK_FONT_SIZES[face];
        return { fontSize, lineHeight: backLineHeight(face), textAlign: "center" as const };
      }

      const { above: renderableBackFront, below: renderableBack } = sides;
      const numberOfLines = linesOfMeaning({
        question: renderableBackFront,
        answer: renderableBack,
        height,
        fontScale,
        rem: remOfClasses(),
      });
      const spelling = item.kind === "entry" ? spellingOf(item.entry) : null;
      /** The kana of a word in kana have its kanji beside them, small, as in a list: いる 要る is not いる 居る. */
      function renderBackFace(face: CardFace, opts?: Parameters<typeof renderFaceContent>[2]) {
        const content = renderFaceContent(face, backFontStyle(face), opts);
        if (face !== "kana" || !spelling?.isKana || !spelling.beside) return content;
        return (
          // Not on the baseline: PitchAccent does not show there.
          <View className="flex-row flex-wrap items-center justify-center gap-x-2">
            {content}
            <Text className="text-sm text-muted-foreground">{spelling.beside}</Text>
          </View>
        );
      }
      const questionLines = (face: CardFace) =>
        face === "english" ? { numberOfLines } : undefined;
      return (
        // As high as the card inside its border, so that what fits is where it was without it.
        <ScrollView
          // A swipe over it is still the row's: what scrolls does not take that over from around it.
          style={[
            { alignSelf: "stretch" },
            Platform.OS === "web" && ({ touchAction: "pan-y" } as object),
          ]}
          contentContainerClassName="grow items-center justify-center"
          contentContainerStyle={{ paddingHorizontal: 16 }}
          ref={backRef}
          // Before it is turned up, a finger on Android would scroll it unseen.
          scrollEnabled={flipped && backHeight > height - 2}
          onContentSizeChange={(_, contentHeight) => setBackHeight(contentHeight)}
        >
          {renderableBackFront[0] &&
            renderBackFace(renderableBackFront[0], questionLines(renderableBackFront[0]))}
          {renderableBackFront.slice(1).map((face, i) => (
            <View key={`front-${i}`} style={{ marginTop: 4 }}>
              {renderBackFace(face, questionLines(face))}
            </View>
          ))}
          <View className="mt-6 items-center">
            <View className="h-px w-48 bg-muted-foreground/30 mb-4" />
            {renderableBack[0] && renderBackFace(renderableBack[0])}
            {renderableBack.slice(1).map((face, i) => (
              <View key={`back-${i}`} style={{ marginTop: 4 }}>
                {renderBackFace(face)}
              </View>
            ))}
          </View>
        </ScrollView>
      );
    }

    function renderOverlays() {
      return (
        <>
          {stats && (
            <View style={{ position: "absolute", top: 10, left: 12, zIndex: 1 }}>
              <Text className="text-xs text-muted-foreground">{stats}</Text>
            </View>
          )}
          <View
            style={{ position: "absolute", top: 8, right: 8, zIndex: 1 }}
            className="flex-row items-center"
          >
            {Array.from({ length: checkCount }, (_, ci) => (
              <Check key={ci} size={14} className="text-success" style={{ marginRight: -4 }} />
            ))}
            {onMarkForReview && (
              <GestureDetector gesture={pointerTap(onMarkForReview)}>
                <View style={{ marginVertical: -8, marginLeft: 2, marginRight: -8 }}>
                  <Pressable
                    pressedBy="keys"
                    aria-label="Flag for review"
                    selected={!!isMarkedForReview}
                    tabIndex={isCurrent ? 0 : -1}
                    style={{ padding: 8 }}
                    {...pressBesideGesture(onMarkForReview)}
                  >
                    <Flag
                      size={16}
                      className={
                        isMarkedForReview
                          ? "text-amber-500 fill-amber-500"
                          : "text-muted-foreground"
                      }
                    />
                  </Pressable>
                </View>
              </GestureDetector>
            )}
            <GestureDetector gesture={pointerTap(onInfoPress)}>
              <View style={{ marginVertical: -8, marginLeft: 2, marginRight: -8 }}>
                <Pressable
                  pressedBy="keys"
                  aria-label="Details"
                  tabIndex={isCurrent ? 0 : -1}
                  style={{ padding: 8 }}
                  {...pressBesideGesture(onInfoPress)}
                >
                  <Info size={18} className="text-muted-foreground" />
                </Pressable>
              </View>
            </GestureDetector>
          </View>
        </>
      );
    }

    // Beside the text and the other buttons, never around them: a button holds no other control.
    const turnButton = isCurrent && (
      <Pressable
        pressedBy="keys"
        aria-label={flipped ? "Show question" : "Show answer"}
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: "100%",
          height: "100%",
          borderRadius: 12,
          // The edge of the row would cut off an outline around the card.
          outlineOffset: -2,
        }}
        {...pressBesideGesture(toggle, otherActions)}
      />
    );

    return (
      <View style={{ flex: 1, position: "relative" }} aria-hidden={!isCurrent}>
        {/* On a phone below the text, or a finger would find nothing else. */}
        {Platform.OS !== "web" && turnButton}
        <Animated.View style={[frontFaceStyle, { flex: 1 }]}>
          <Card
            className="flex-1 items-center justify-center bg-secondary dark:bg-neutral-900"
            style={{ overflow: "hidden" }}
          >
            {renderOverlays()}
            {renderFront()}
          </Card>
        </Animated.View>
        <Animated.View
          style={[backFaceStyle, { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }]}
        >
          <Card
            className="flex-1 items-center justify-center bg-secondary dark:bg-neutral-900"
            style={{ overflow: "hidden", padding: 0 }}
          >
            {renderOverlays()}
            {renderBack()}
          </Card>
        </Animated.View>
        {Platform.OS === "web" && turnButton}
      </View>
    );
  }),
);

type QueueItem = (
  | { kind: "entry"; entry: DictEntry }
  | { kind: "kanji"; kanji: KanjiCharacter }
) & {
  srsCard?: SrsCardRow;
  /** In a sequential list, the list entry it stands for. */
  listEntryId?: string;
};

function getQueueItemId(item: QueueItem): string {
  return item.kind === "entry" ? `e:${item.entry.id}` : `k:${item.kanji.literal}`;
}

/** Too short to have read a card, and longer than between the taps of a double tap. */
const STRAY_TAP_MS = 300;
const DAY_MS = 86_400_000;
/** One press of "Review Now" brings the cards due this soon after the first. */
const REVIEW_AHEAD_MS = 20 * 60_000;
/** Until cards that could not be read are read again. */
const READ_AGAIN_MS = 5_000;

interface SrsSnapshot {
  due: string;
  stability: number;
  difficulty: number;
  elapsedDays: number;
  scheduledDays: number;
  reps: number;
  lapses: number;
  state: number;
  lastReview: string | null;
  simpleStage: number | null;
  simpleN: number | null;
  simpleInterval: number | null;
  simpleRelearning: number | null;
  simpleRun: number | null;
  learningSteps: number;
}

/** What the summary of a session is made from. */
const newSession = () => ({
  id: generateId(),
  startedAt: new Date().toISOString(),
  answered: 0,
  correct: 0,
});

type CardStatus = "pending" | "revealed" | "rated";

/** What there is to go on with after a session. */
interface Ahead {
  /** Whether another load would find a card, as on the next day, or of many failed cards. */
  isMore: boolean;
  /** How many new cards the button brings that lifts the limit, with those still within it. */
  moreNew: number;
  isUnknown?: boolean;
}
const NOTHING_AHEAD: Ahead = { isMore: false, moreNew: 0 };
/** If it cannot be counted, another load can tell, or say why not. */
const UNKNOWN_AHEAD: Ahead = { isMore: true, moreNew: 0, isUnknown: true };
/** The end of a session has no buttons until it is counted, so a slow count is taken for a failed one. */
const LONGEST_COUNT_MS = 2000;

/** A card in a learning step, which comes back as the step ends. */
interface CardReturn {
  id: string;
  due: Date;
}

interface StudyCard {
  item: QueueItem;
  status: CardStatus;
  flipped: boolean;
  rating?: "pass" | "fail" | "easy" | "hard";
  snapshot?: SrsSnapshot | null;
  reviewLogId?: string | null;
  practiceEventId?: string | null;
  /** The flag that a Hard answer set by itself. */
  markId?: string | null;
  confusionCheck?: Promise<ConfusionCheck | null>;
  /** What the answer did to the place in a sequential list. */
  placed?: PlacedAnswer | null;
  reQueueOf?: number;
  /** Failures from "Add to review" that this showing stands for, newest last. */
  added?: AddedFailure[];
}

/** What looking for lookalikes after a failed answer has stored. */
interface ConfusionCheck {
  previousCheck: string | null;
  recorded: RecordedConfusion[];
}

/** What going back needs to take an "Add to review" away again. */
interface AddedFailure {
  /** The last card answered by then: undoing that one undoes this. */
  after: number;
  /** The word as it was already waiting in the session, if it was. */
  before: QueueItem | null;
  card: SrsCardRow;
  reviewLogId: string | null;
  returnDue: Date | null;
  completed: boolean;
}

function captureSnapshot(card: SrsCardRow): SrsSnapshot {
  return {
    due: card.due,
    stability: card.stability,
    difficulty: card.difficulty,
    elapsedDays: card.elapsedDays,
    scheduledDays: card.scheduledDays,
    reps: card.reps,
    lapses: card.lapses,
    state: card.state,
    lastReview: card.lastReview,
    simpleStage: card.simpleStage,
    simpleN: card.simpleN,
    simpleInterval: card.simpleInterval,
    simpleRelearning: card.simpleRelearning,
    simpleRun: card.simpleRun,
    learningSteps: card.learningSteps,
  };
}

/** To tell whether a card is as it was. */
const scheduleOf = (card: SrsCardRow) => JSON.stringify(captureSnapshot(card));

function getCheckCount(srsCard: SrsCardRow | undefined, mode: FlashcardMode): number {
  if (!srsCard) return 0;

  if (mode === "simple_srs") {
    if (srsCard.simpleStage == null) return 0;
    if (srsCard.simpleStage === 1) return 3; // graduated
    // The real count, now that it is persisted — this used to be guessed from
    // the interval, because the count died with the screen.
    return srsCard.simpleRun ?? 0;
  }

  if (mode === "srs") {
    if (srsCard.state === 0) return 0; // new
    if (srsCard.state === 2) return 3; // review (graduated)
    if (srsCard.state === 3) return 1; // relearning
    // state 1 (learning): use reps count
    return Math.min(srsCard.reps, 2) || 1;
  }

  return 0; // add_order -- no SRS checks
}

function formatInterval(days: number): string {
  if (days < 1) return `${Math.round(days * 24)}h`;
  if (days < 30) return `${Math.round(days)}d`;
  if (days < 365) return `${(days / 30).toFixed(1)}mo`;
  return `${(days / 365).toFixed(1)}y`;
}

function getCardStats(srsCard: SrsCardRow | undefined, mode: FlashcardMode): string | null {
  if (!srsCard || mode === "add_order") return null;
  const isNew = mode === "srs" ? srsCard.state === 0 : srsCard.simpleStage == null;
  if (isNew) return null;
  const { simpleStage, simpleInterval, scheduledDays, lapses } = srsCard;
  // In its first steps a card has no interval yet; the simple mode then holds the one to begin with.
  const hasInterval = simpleStage === 1 || (simpleInterval ?? 0) > INITIAL_INTERVAL;
  const days = mode === "srs" ? scheduledDays : hasInterval && simpleInterval;
  const stats = [
    days ? formatInterval(days) : null,
    lapses > 0 ? `${lapses} lapse${lapses > 1 ? "s" : ""}` : null,
  ];
  return stats.filter(Boolean).join(" \u00B7 ") || null;
}

const SLOW_LOAD_MS = 2_000;

/** It can wait without end, such as for another window that has the database, so it has a way out. */
function LoadingSession({ onClose }: { onClose: () => void }) {
  const [isSlow, setIsSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setIsSlow(true), SLOW_LOAD_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <CustomHeaderScreen>
      {isSlow ? (
        <View className="flex-row items-center px-4 py-2">
          <Pressable onPress={onClose} className="p-2" accessibilityLabel="Close">
            <X size={24} className="text-foreground" />
          </Pressable>
        </View>
      ) : (
        <HeaderPlaceholder py="py-2" spacerHeight={40} />
      )}
      <View className="flex-1 items-center justify-center">
        <ActivityIndicator size="large" />
        <Text className="mt-4 text-muted-foreground">Loading study session...</Text>
      </View>
    </CustomHeaderScreen>
  );
}

// Lightweight shell -- defers mounting the heavy study UI until after nav animation
function StudyScreenShell() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setReady(true), 100);
    return () => clearTimeout(t);
  }, []);

  if (!ready) {
    return (
      <CustomHeaderScreen>
        <HeaderPlaceholder py="py-2" spacerHeight={40} />
        <View className="flex-1 items-center justify-center">
          <ActivityIndicator size="large" />
        </View>
      </CustomHeaderScreen>
    );
  }

  return <StudyScreen />;
}

function StudyScreen() {
  const { listId } = useLocalSearchParams<{ listId: string }>();
  const tabRouter = useTabRouter();
  const navigation = useNavigation();
  /**
   * The same screen is mounted in the Lists stack and the Learn stack, and the
   * fallback has to name the one it was opened from. Frozen at mount on
   * purpose: usePathname() follows the ACTIVE tab, so a live read sent the
   * lists session's X to /learn/rtk after a visit to the Learn tab.
   */
  const pathname = usePathname();
  const fromLearn = useRef(pathname.startsWith("/learn")).current;
  const navigateBack = useSafeGoBack(fromLearn ? "/learn/rtk" : "/lists");
  const insets = useSafeAreaInsets();
  const clampedWidth = useContainerWidth();
  const isTablet = useIsTablet();
  const [cardHeight, setCardHeight] = useState(CARD_HEIGHT);
  const { webBgStyle } = useWebBackdrop();
  const { dictDb, recordings, course } = useDatabase();
  const userDb = useUserDb();
  const drizzleDb = useMemo(() => (userDb ? getUserDrizzle(userDb) : null), [userDb]);
  const { markDirty, noteClock, lastSyncAt } = useSync();
  const sessionDirtyRef = useRef(false);
  const storeList = useListsStore((s) => s.lists.find((l) => l.id === listId));
  const setLists = useListsStore((s) => s.setLists);
  const [localList, setLocalList] = useState<typeof storeList>(undefined);
  const list = storeList ?? localList;
  const hasRtk = useFeature("rtk");
  const isCloze = hasRtk && !!list?.mnemonicCloze;
  const flipAnimationEnabled = useAtomValue(flashcardFlipAnimationAtom);
  const swipeAnimationEnabled = useAtomValue(flashcardSwipeAnimationAtom);
  const buttonAnimationEnabled = useAtomValue(flashcardButtonAnimationAtom);
  const dayResetHour = useAtomValue(dayResetHourAtom);
  // Draws the screen again: on a new study day an answer may do something else than its button says.
  const recount = useRecount(dayResetHour);
  /** The words that show a flag, and since when: one flagged before the reset hour keeps it. */
  const [flagged, setFlagged] = useState<Map<string, string>>(new Map());

  // --- Single array + cursor (replaces queue/currentIndex/history/historyIndex/revealed) ---
  const [cards, setCards] = useState<StudyCard[]>([]);
  const cardsRef = useRef<StudyCard[]>([]);
  cardsRef.current = cards;
  const [cursor, setCursor] = useState(0);

  // Derived state
  const currentCard = cards[cursor];
  const displayItem = currentCard?.item;
  usePrepareRecordings(
    !!list?.autoPlayAudio,
    [displayItem, cards[cursor + 1]?.item].map((item) =>
      item?.kind === "entry" ? item.entry.id : undefined,
    ),
  );
  const revealed = currentCard?.flipped ?? false;
  const isBrowsingHistory = currentCard?.status === "rated";

  const [loading, setLoading] = useState(true);
  /** Why there is no card to show. */
  const [loadFailure, setLoadFailure] = useState<string | null>(null);
  const [navigating, setNavigating] = useState(false);
  type SessionPhase = "studying" | "done" | "waiting";
  const [sessionPhase, setSessionPhase] = useState<SessionPhase>("studying");
  /** Whether a card is on the page, and not a word of why there is none. */
  const isAsking = sessionPhase === "studying" && !loading && !loadFailure;
  /**
   * Cards whose entry or kanji the installed dictionary does not have. They
   * cannot be shown, so a reload skips them rather than letting them fill the
   * queue's slots and seed a session with nothing in it.
   */
  const unresolvableIdsRef = useRef<Set<string>>(new Set());
  const [unresolvableCount, setUnresolvableCount] = useState(0);
  /** In order: whether any word was passed since the beginning of the list. */
  const [canStartOver, setCanStartOver] = useState(false);
  /**
   * Unseen cards this session has answered, which spend its allowance. Ids, not
   * a count: re-rating a card re-applies the same answer, and the deque keeps
   * the pre-answer row, so a counter spent a slot every walk-back.
   */
  const newAnsweredAtRef = useRef<Map<string, number>>(new Map());
  /** Every answer since the session began that was not taken back. Its summary may be stored already. */
  const givenRef = useRef<GivenAnswer[]>([]);
  /** In a list studied in order, how far it was when its cards were loaded. */
  const [orderProgress, setOrderProgress] = useState({ total: 0, studied: 0 });
  /** What there is to go on with, for the page at the end of a session. Null until it is counted. */
  const [ahead, setAhead] = useState<Ahead | null>(null);
  const [settingsVisible, setSettingsVisible] = useState(false);
  const [statsVisible, setStatsVisible] = useState(false);
  const [menuVisible, setMenuVisible] = useState(false);
  const [menuKey, setMenuKey] = useState(0);
  const isMenuDialogOpen = settingsVisible || statsVisible;
  /** The dialog keeps the focus from the field that a new option brings, until it is gone. */
  const areOptionsSavedRef = useRef(false);
  useEffect(() => {
    // A save that loads the cards anew takes the dialog away before it is dismissed.
    if (settingsVisible) areOptionsSavedRef.current = false;
  }, [settingsVisible]);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isLongPressRef = useRef(false);
  const [longPressActive, setLongPressActive] = useState(false);
  // Floating rating labels
  const [floatingRatings, setFloatingRatings] = useState<FloatingRating[]>([]);
  const floatingKeyRef = useRef(0);
  const failButtonRef = useRef<View>(null);
  const hardButtonRef = useRef<View>(null);
  const passButtonRef = useRef<View>(null);
  const easyButtonRef = useRef<View>(null);
  const revealTimeRef = useRef(0);
  const sessionRef = useRef(newSession());
  const cursorCardRef = useRef<StudyCardViewHandle>(null);
  /** SRS: what the top of the session counts, due and new. */
  const countedRef = useRef<SessionCards>(new Map());
  /** The answer being stored, during which another tap is not a second answer. */
  const answeringRef = useRef<Promise<void> | null>(null);
  /** When the card in view came up. */
  const shownAtRef = useRef(0);

  // Dynamic deque: pools of cards to feed into the active deque (both simple SRS and FSRS)
  const duePoolRef = useRef<QueueItem[]>([]);
  const newPoolRef = useRef<QueueItem[]>([]);

  // FSRS learning timers: cardId → { timer, dueDate }
  const pendingTimersRef = useRef(
    new Map<string, { timer: ReturnType<typeof setTimeout>; due: Date }>(),
  );
  const returningRef = useRef(new Map<string, symbol>());
  /** Raised by each load of the queue, so that one overtaken or left sets no timers. */
  const loadsRef = useRef(0);
  /** Whether the cards on the page have a schedule. In a mode of the other kind they cannot be rated. */
  const areScheduledRef = useRef<boolean | null>(null);
  const isLoadingQueueRef = useRef(false);
  const dictDbRef = useRef(dictDb);
  dictDbRef.current = dictDb;
  const [pendingTimerCount, setPendingTimerCount] = useState(0);
  const [nextTimerDue, setNextTimerDue] = useState<Date | null>(null);
  const [countdownText, setCountdownText] = useState("");

  // Confused words detection
  const [confusedWordsVisible, setConfusedWordsVisible] = useState(false);
  const [confusedResults, setConfusedResults] = useState<ConfusedWordResult[]>([]);
  const [confusedFailedEntry, setConfusedFailedEntry] = useState<DictEntry | null>(null);

  // Pre-selected rating from typing/voice completion
  const [preSelectedRating, setPreSelectedRating] = useState<"pass" | "fail" | null>(null);
  const [listMissing, setListMissing] = useState(false);
  // Set by the card itself: cloze mode can be on for a list and still fall back
  // to an ordinary front for a frame with no story to blank.
  const askedAsClozeRef = useRef(false);

  /** Which lists this session draws from. A review of the whole course spans 56. */
  const scope: ListScope = useMemo(
    () => (isRtkReviewList(listId) ? rtkReviewScope() : singleList(listId ?? "")),
    [listId],
  );
  /** Of the words of these lists that share their whole meaning with others there, the readings of those. */
  const [twinReadings, setTwinReadings] = useState<ReadonlyMap<number, string[]>>(new Map());
  const twinsReadForRef = useRef<ListScope | null>(null);
  const isTypingList = !!list?.typingMode;
  // Once a session: a list may have ten thousand words.
  useEffect(() => {
    if (!isTypingList || !dictDb || !userDb || twinsReadForRef.current === scope) return;
    twinsReadForRef.current = scope;
    setTwinReadings(new Map());
    async function readTwins(dict: NonNullable<typeof dictDb>, user: NonNullable<typeof userDb>) {
      const rows = await user.getAllAsync<{ entry_id: number }>(
        `SELECT DISTINCT entry_id FROM list_entries WHERE ${scope.clause} AND kanji_literal IS NULL AND deleted_at IS NULL`,
        [...scope.args],
      );
      const read = await readTwinReadings(
        dict,
        rows.map((row) => row.entry_id),
      );
      if (twinsReadForRef.current === scope) setTwinReadings(read);
    }
    readTwins(dictDb, userDb).catch((err) => {
      // The cards can be asked without: a twin then counts as a wrong letter.
      console.warn("could not look for words with the same meaning:", err);
      if (twinsReadForRef.current === scope) twinsReadForRef.current = null;
    });
  }, [isTypingList, dictDb, userDb, scope]);
  /**
   * A list still in simple_srs never writes `state`, so its answered cards sit
   * at state 0 forever. Across one list that is its own business; across a
   * scope it would pull them into the FSRS new pool and start a second,
   * parallel history on the same row.
   */
  const unseenInFsrs = scope.multi ? "state = 0 AND simple_stage IS NULL" : "state = 0";
  /**
   * How this session schedules. A scoped session is FSRS whatever the settings
   * row says: add_order walks one list's `position` and writes `study_position`
   * back to it, and simple_srs counts per list — both are per-list by
   * construction, and letting the queue and the rating disagree about which
   * they are is the kind of split that writes the wrong column.
   */
  const sessionMode: FlashcardMode = scope.multi ? "srs" : (list?.flashcardMode ?? "add_order");

  /** How the card the learner just answered was actually asked. */
  const askedMode = useCallback((): PracticeMode => {
    if (askedAsClozeRef.current) return "rtk_cloze";
    if (list?.typingMode) return "typing_flashcard";
    if (list?.voiceMode) return "voice";
    return "flashcard";
  }, [list?.typingMode, list?.voiceMode]);

  // Voice recognition state
  const [voiceHeard, setVoiceHeard] = useState<string | null>(null);
  const [voiceStatus, setVoiceStatus] = useState<"idle" | "correct" | "wrong">("idle");
  const voiceAutoAdvanceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const voiceWrongTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Counted up by each transcript, and as the screen stops to listen to this card. */
  const hearingRef = useRef(0);

  // Carousel animation shared values
  const translateX = useSharedValue(0);
  const gestureStartX = useSharedValue(0);

  // Voice recognition: enabled when voice mode is on, card is pending, not browsing history
  const voiceEnabled = !!list?.voiceMode && !revealed && !isBrowsingHistory && isAsking;

  const voiceCallbackRef = useRef<(transcript: string) => void>(() => {});

  const { isListening } = useVoiceRecognition({
    isOn: !!list?.voiceMode,
    enabled: voiceEnabled,
    onResult: (transcript: string) => void voiceCallbackRef.current(transcript),
  });

  useEffect(() => () => void hearingRef.current++, [voiceEnabled, cursor]);

  // Clean up voice/typing timers on unmount
  useEffect(() => {
    return () => {
      if (voiceAutoAdvanceRef.current) clearTimeout(voiceAutoAdvanceRef.current);
      if (voiceWrongTimerRef.current) clearTimeout(voiceWrongTimerRef.current);
    };
  }, []);

  // Reset voice/typing state when cursor changes
  useEffect(() => {
    setVoiceStatus("idle");
    setVoiceHeard(null);
    setPreSelectedRating(null);
    askedAsClozeRef.current = false;
    if (voiceAutoAdvanceRef.current) {
      clearTimeout(voiceAutoAdvanceRef.current);
      voiceAutoAdvanceRef.current = null;
    }
    if (voiceWrongTimerRef.current) {
      clearTimeout(voiceWrongTimerRef.current);
      voiceWrongTimerRef.current = null;
    }
  }, [cursor]);

  // It comes up again as the menu or a dialog closes, whose second click may land on a rating button.
  useEffect(() => {
    shownAtRef.current = Date.now();
  }, [cursor, displayItem, menuVisible, settingsVisible, statsVisible, confusedWordsVisible]);

  const summaryModeRef = useRef(askedMode);
  summaryModeRef.current = () => (isCloze ? "rtk_cloze" : askedMode());

  /** Once for the answers given so far, whether the session is done or was left. */
  async function storeSummary() {
    const session = sessionRef.current;
    const practiceMode = summaryModeRef.current();
    // The last answer may still be on its way to the database. Without one, waiting
    // even for nothing would be too late when the database is about to be closed.
    if (answeringRef.current) await answeringRef.current;
    if (session.answered <= 0 || !drizzleDb || !listId) return;
    const { id: sessionId, startedAt, answered: totalItems, correct: correctCount } = session;
    const durationMs = Date.now() - new Date(startedAt).getTime();
    session.answered = 0;
    session.correct = 0;
    try {
      await logSessionSummary(drizzleDb, {
        sessionId,
        listId: listFlaggedIn(list) ?? listId,
        practiceMode,
        startedAt,
        durationMs,
        totalItems,
        correctCount,
      });
      markDirty();
    } catch (err) {
      // Tried again when the screen is left, unless another session was begun.
      session.answered += totalItems;
      session.correct += correctCount;
      console.error("could not store the session's summary:", err);
    }
  }

  useEffect(() => {
    if (sessionPhase !== "done") return;
    // Those left end their step after the study day, and the session is over.
    clearAllTimers();
    storeSummary();
  }, [sessionPhase]);

  // The Lists page comes into view before an answer still being saved is in its bar.
  useEffect(
    () => () => {
      if (!userDb) return;
      answeringRef.current
        ?.then(() => useListsStore.getState().loadProgress(userDb))
        .catch((err) => {
          if (!isClosedUserDbConnectionError(err))
            console.warn("could not read how far the lists are studied:", err);
        });
    },
    [userDb],
  );

  // Clear learning timers on unmount, and let a load under way set no more
  useEffect(() => {
    return () => {
      loadsRef.current++;
      clearAllTimers();
    };
  }, []);

  // AppState: on resume, check if any pending learning cards are now due
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        const now = Date.now();
        for (const [cardId, { timer, due }] of pendingTimersRef.current) {
          if (due.getTime() <= now) {
            clearTimeout(timer);
            pendingTimersRef.current.delete(cardId);
            insertPendingCards([{ id: cardId, due }]);
          }
        }
        updateTimerState();
      }
    });
    return () => sub.remove();
  }, []);

  // Countdown timer for pending learning cards
  useEffect(() => {
    if (!nextTimerDue) {
      setCountdownText("");
      return;
    }
    const tick = () => {
      const diff = Math.max(0, nextTimerDue.getTime() - Date.now());
      const totalSecs = Math.ceil(diff / 1000);
      const mins = Math.floor(totalSecs / 60);
      const secs = totalSecs % 60;
      setCountdownText(mins > 0 ? `${mins}m ${secs}s` : `${secs}s`);
    };
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [nextTimerDue]);

  // Web: a click, and coming to this page, leave the keys to the card
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== "web") return;
      dropFocus();
      document.addEventListener("mousedown", keepFocusOffClicked, true);
      return () => document.removeEventListener("mousedown", keepFocusOffClicked, true);
    }, []),
  );

  // Web: keyboard shortcuts for reveal / rating
  useEffect(() => {
    if (Platform.OS !== "web") return;
    function handleKeyDown(e: KeyboardEvent) {
      const isInView = navigation.isFocused() && isAsking && !navigating;
      const isTurned = cardsRef.current[cursor]?.flipped ?? false;
      if (!isStudyKey(e, { isInView, isTurned })) return;

      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        if (isBrowsingHistory || e.repeat) return;
        if (!isTurned) {
          cursorCardRef.current?.toggle();
        } else if (preSelectedRating === "fail") {
          rate(() => handleFail());
        } else {
          rate(() => handlePass(false));
        }
        return;
      }
      if (!isBrowsingHistory && !e.repeat) {
        if (e.key === "1") {
          e.preventDefault();
          rate(() => handleFail());
        }
        if (e.key === "2") {
          e.preventDefault();
          rate(() => handlePass(false));
        }
        if (e.key === "3") {
          e.preventDefault();
          rate(() => handlePass(true));
        }
      }
    }
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  });

  const [listReads, readListAgain] = useReducer((count: number) => count + 1, 0);
  function tryAgain() {
    setLoadFailure(null);
    setLoading(true);
    if (list) reloadQueue();
    else readListAgain();
  }

  // Fetch list from DB if not in store (e.g. direct navigation, hot-reload)
  useEffect(() => {
    if (storeList || !userDb || !listId) return;
    let isCurrent = true;
    readList(userDb, listId)
      .then((parsed) => {
        if (!isCurrent) return;
        if (parsed) {
          setLocalList(parsed);
          // Don't pollute the lists index with ephemeral _smart_/_marked_ lists,
          // and guard against re-running this effect double-appending the same row.
          if (!isEphemeralListId(parsed.id) && !isRtkReviewList(parsed.id)) {
            const current = useListsStore.getState().lists;
            if (!current.some((l) => l.id === parsed.id)) {
              setLists([...current, parsed]);
            }
          }
        } else {
          // No row, so loadQueue will never run and `loading` would never
          // clear: the learner would sit on a spinner for good.
          setListMissing(true);
        }
      })
      .catch((err) => {
        if (!isCurrent) return;
        console.error("could not read the list:", err);
        const message = describeLoadFailure(err);
        setLoadFailure(message);
        if (message) setLoading(false);
      });
    return () => {
      isCurrent = false;
    };
  }, [userDb, listId, storeList, listReads]);

  // Start with today's marks for this list
  useEffect(() => {
    if (!userDb || !listId) return;
    const today = getLogicalToday(dayResetHour);
    const dayExpr = sqlDayExpr("marked_at", dayResetHour);
    userDb
      .getAllAsync<{ entry_id: number; kanji_literal: string | null; marked_at: string }>(
        `SELECT entry_id, kanji_literal, marked_at FROM review_marks WHERE ${dayExpr} = ? AND ${scope.clause}`,
        [today, ...scope.args],
      )
      .then((rows) => {
        setFlagged(
          new Map(rows.map((r) => [`${r.entry_id}-${r.kanji_literal ?? ""}`, r.marked_at])),
        );
      })
      .catch(() => {});
  }, [userDb, listId, dayResetHour, scope]);

  const hasDictionary = dictDb !== null;
  useEffect(() => {
    if (!dictDb || !userDb || !list) return;
    // A different list or scope is a new session; "Continue Studying" is not,
    // and must keep this so it does not hand out another full allowance of new cards.
    newAnsweredAtRef.current.clear();
    unresolvableIdsRef.current.clear();
    setUnresolvableCount(0);
    clearAllTimers();
    startSession();
    loadQueue();
    // Of the list and database this session was on.
    return () => {
      storeSummary();
    };
  }, [hasDictionary, userDb, list?.id, scope]);

  // The full dictionary takes the place of the small one in the first session of a new user, which
  // goes on with the cards it has. At its end, or while it waits, the words it lacked come at once.
  const servedByRef = useRef(dictDb);
  const haveWordsComeRef = useRef(false);
  /** Whether the cards of the next load are a session of their own. */
  const isNewSessionRef = useRef(false);
  useEffect(() => {
    const before = servedByRef.current;
    servedByRef.current = dictDb;
    if (!before || !dictDb || before === dictDb) return;
    // In order they are only counted, and at the end.
    const hadLacking = unresolvableIdsRef.current.size > 0 || unresolvableCount > 0;
    unresolvableIdsRef.current.clear();
    // Their count stays until a load says it anew, or they would seem to have been studied.
    haveWordsComeRef.current = hadLacking;
    if (isLoadingQueueRef.current || loadFailure) loadQueue();
    else goOnWithNewWords();
  }, [dictDb]);
  useEffect(goOnWithNewWords, [sessionPhase]);

  /** Only at the end or while it waits. If none may be asked today, the page stays as it is. */
  function goOnWithNewWords() {
    if (!haveWordsComeRef.current || sessionPhase === "studying") return;
    if (isLoadingQueueRef.current) return;
    isNewSessionRef.current = sessionPhase === "done";
    loadQueue();
  }

  /** The queue has cards to ask, now or later today. */
  function beginAsking(phase: "studying" | "waiting" = "studying") {
    if (isNewSessionRef.current) startSession();
    isNewSessionRef.current = false;
    setSessionPhase(phase);
  }

  // An effect, so that the queue is that of the mode and settings just saved
  // and not of the render whose button was tapped.
  const [queueReloads, reloadQueue] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (queueReloads > 0) loadQueue();
  }, [queueReloads]);

  // The same cards may have been answered on a screen in another tab meanwhile.
  const [returns, noteReturn] = useReducer((count: number) => count + 1, 0);
  useFocusEffect(useCallback(() => noteReturn(), []));
  useEffect(() => {
    if (returns > 0) reloadIfAnsweredElsewhere();
  }, [returns]);

  async function reloadIfAnsweredElsewhere() {
    while (answeringRef.current) await answeringRef.current;
    // They are still to come if they could not be read before.
    if (haveWordsComeRef.current && sessionPhase !== "studying") return goOnWithNewWords();
    // A finished list may have been begun again there, or have got more words.
    if (sessionMode === "add_order" && sessionPhase === "done") {
      isNewSessionRef.current = true;
      return reloadQueue();
    }
    const waiting = cardsRef.current.filter((card) => card.status !== "rated");
    const held = new Map(
      [...waiting.map((card) => card.item), ...duePoolRef.current, ...newPoolRef.current].flatMap(
        ({ srsCard }) => (srsCard ? [[srsCard.id, scheduleOf(srsCard)]] : []),
      ),
    );
    if (!userDb || held.size === 0) return;
    try {
      const rows = await userDb.getAllAsync<SrsCardRow>(
        `${srsSelectClause} FROM srs_cards WHERE id IN (SELECT value FROM json_each(?))`,
        [JSON.stringify([...held.keys()])],
      );
      if (rows.some((row) => held.get(row.id) !== scheduleOf(row))) reloadQueue();
    } catch (err) {
      console.warn("could not look for answers given elsewhere:", err);
    }
  }

  const srsSelectClause = SRS_CARD_SELECT;

  /** Resolve SRS card rows into QueueItems with full dict entries */
  async function resolveCards(srsRows: SrsCardRow[]): Promise<QueueItem[]> {
    if (!dictDb || srsRows.length === 0) return [];
    const wordCards = srsRows.filter((r) => r.kanjiLiteral == null);
    const kanjiCards = srsRows.filter((r) => r.kanjiLiteral != null);
    const [wordEntries, kanjiEntries] = await Promise.all([
      wordCards.length > 0
        ? getEntries(
            dictDb,
            wordCards.map((r) => r.entryId),
          )
        : Promise.resolve([]),
      kanjiCards.length > 0
        ? getKanjiBatchAsync(
            dictDb,
            kanjiCards.map((r) => r.kanjiLiteral!),
          )
        : Promise.resolve([]),
    ]);
    const entryMap = new Map(wordEntries.map((e: DictEntry) => [e.id, e]));
    const kanjiMap = new Map(kanjiEntries.map((k: KanjiCharacter) => [k.literal, k]));
    const items: QueueItem[] = [];
    for (const card of srsRows) {
      if (card.kanjiLiteral != null) {
        const k = kanjiMap.get(card.kanjiLiteral);
        if (k) items.push({ kind: "kanji", kanji: k, srsCard: card });
      } else {
        const e = entryMap.get(card.entryId);
        if (e) items.push({ kind: "entry", entry: e, srsCard: card });
      }
    }
    // Not if another dictionary is there by now, which may have them.
    if (items.length < srsRows.length && dictDb === dictDbRef.current) {
      const resolved = new Set(items.map((item) => item.srsCard!.id));
      for (const card of srsRows) {
        if (!resolved.has(card.id)) unresolvableIdsRef.current.add(card.id);
      }
      setUnresolvableCount(unresolvableIdsRef.current.size);
    }
    return items;
  }

  /** The words of a sequential list as cards, with null for those the dictionary lacks. */
  async function resolveWords(rows: SequentialRow[]): Promise<(QueueItem | null)[]> {
    if (!dictDb) return rows.map(() => null);
    const wordIds = rows.filter((r) => r.kanji_literal == null).map((r) => r.entry_id);
    const literals = rows.map((r) => r.kanji_literal).filter((literal) => literal != null);
    const [entries, kanji] = await Promise.all([
      wordIds.length > 0 ? getEntries(dictDb, wordIds) : [],
      literals.length > 0 ? getKanjiBatchAsync(dictDb, literals) : [],
    ]);
    const entryMap = new Map(entries.map((entry) => [entry.id, entry]));
    const kanjiMap = new Map(kanji.map((k) => [k.literal, k]));
    return rows.map((row): QueueItem | null => {
      const listEntryId = row.id;
      if (row.kanji_literal != null) {
        const found = kanjiMap.get(row.kanji_literal);
        return found ? { kind: "kanji", kanji: found, listEntryId } : null;
      }
      const found = entryMap.get(row.entry_id);
      return found ? { kind: "entry", entry: found, listEntryId } : null;
    });
  }

  const getScheduler = () =>
    getFsrsInstance(list?.learningSteps ?? undefined, list?.relearningSteps ?? undefined);
  const stepsLeftOf = (card: SrsSnapshot | SrsCardRow) =>
    sessionMode === "srs" ? fsrsStepsLeft(card, getScheduler()) : simpleStepsLeft(card);

  /** Begins to count anew, by the cards that a load of the queue found. */
  function countSession(dueItems: QueueItem[], newItems: QueueItem[]) {
    countedRef.current = new Map();
    // A flagged-card review is built fresh, so its cards only look as if they were new.
    const isChosen = !!listId && isEphemeralListId(listId);
    for (const [items, kind] of [
      [dueItems, "due"],
      [newItems, "new"],
    ] as const)
      for (const { srsCard } of items)
        countCard(
          countedRef.current,
          srsCard!.id,
          isChosen ? "chosen" : kind,
          stepsLeftOf(srsCard!),
        );
  }

  /**
   * Dynamic deque refill: when pending cards in the active deque drop below
   * the threshold, pull more from the due pool (priority) then new pool.
   * Returns the updated cards array (caller should setCards + cardsRef).
   */
  function refillDeque(currentCards: StudyCard[], cursorPos: number): StudyCard[] {
    const pendingCount = currentCards.slice(cursorPos).filter((c) => c.status === "pending").length;
    const DEQUE_MIN = 10;
    if (pendingCount >= DEQUE_MIN) return currentCards;

    const needed = DEQUE_MIN - pendingCount;
    const pulled: QueueItem[] = [];

    // Pull from due pool first, then new pool
    while (pulled.length < needed && duePoolRef.current.length > 0) {
      pulled.push(duePoolRef.current.shift()!);
    }
    while (pulled.length < needed && newPoolRef.current.length > 0) {
      pulled.push(newPoolRef.current.shift()!);
    }

    if (pulled.length === 0) return currentCards;

    const newStudyCards = pulled.map((item) => ({
      item,
      status: "pending" as CardStatus,
      flipped: false,
    }));
    return [...currentCards, ...newStudyCards];
  }

  /**
   * Advance cursor: refill deque from pools, then move cursor.
   * For FSRS: if deque is empty but learning timers are pending, show waiting screen.
   * For simple SRS: if deque is empty and pools are empty, show done screen.
   */
  function advanceDeque(currentCards: StudyCard[], cursorPos: number) {
    const refilled = refillDeque(currentCards, cursorPos + 1);
    cardsRef.current = refilled;
    setCards(refilled);

    // Find next pending card after current position
    const nextPending = refilled.findIndex((c, i) => i > cursorPos && c.status === "pending");
    if (nextPending >= 0) {
      moveCursor(nextPending);
    } else if (sessionMode === "srs" && isCardReturning()) {
      // FSRS: learning cards still on timers — show waiting screen
      updateTimerState(); // A new study day may have more of them.
      setSessionPhase("waiting");
    } else {
      setSessionPhase("done");
    }
  }

  /** When the cards on their timers come back, as far as the session waits for them: today. */
  function returnsToday(): CardReturn[] {
    const dayEnd = getEndOfLogicalDay(dayResetHour);
    return [...pendingTimersRef.current]
      .map(([id, { due }]) => ({ id, due }))
      .filter(({ due }) => due < dayEnd);
  }

  function updateTimerState() {
    const returns = returnsToday();
    setPendingTimerCount(returns.length);
    setNextTimerDue(
      returns.length > 0 ? new Date(Math.min(...returns.map(({ due }) => due.getTime()))) : null,
    );
  }

  /** Whether a learning card comes back today, or is being read to come back. */
  const isCardReturning = () => returnsToday().length + returningRef.current.size > 0;

  function cancelCardReturn(cardId: string) {
    returningRef.current.delete(cardId);
    const pending = pendingTimersRef.current.get(cardId);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingTimersRef.current.delete(cardId);
    updateTimerState();
  }

  /** Has a learning card come back as its step ends, if the session still goes on by then. */
  function scheduleCardReturn(cardId: string, dueDate: Date, leastDelay = 0) {
    cancelCardReturn(cardId);

    const delay = Math.max(leastDelay, dueDate.getTime() - Date.now());
    if (delay >= DAY_MS) return; // No step is as long, and a timer can hold 24 days at most.
    if (delay <= 0) {
      // Already due — insert immediately
      insertPendingCards([{ id: cardId, due: dueDate }]);
      return;
    }
    const timer = setTimeout(() => {
      pendingTimersRef.current.delete(cardId);
      insertPendingCards([{ id: cardId, due: dueDate }]);
      updateTimerState();
    }, delay);
    pendingTimersRef.current.set(cardId, { timer, due: dueDate });
    updateTimerState();
  }

  /**
   * Brings learning cards back, behind the card in view or, if none is left, into view. False if
   * they could not be read, and wait again.
   */
  async function insertPendingCards(returns: CardReturn[]): Promise<boolean> {
    if (!userDb || !dictDb) return true;
    // Undoing its answer or loading another queue takes a card off this list.
    const returning = Symbol("returning");
    for (const { id } of returns) returningRef.current.set(id, returning);
    let items: QueueItem[] = [];
    let rows: SrsCardRow[] = [];
    const stillReturning = () =>
      returns.filter(({ id }) => returningRef.current.get(id) === returning);
    try {
      do {
        // An answer being stored is about to change the rows and the cards.
        while (answeringRef.current) await answeringRef.current;
        rows = await userDb.getAllAsync<SrsCardRow>(
          `${srsSelectClause} FROM srs_cards
            WHERE id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL`,
          [JSON.stringify(returns.map(({ id }) => id))],
        );
        items = await resolveCards(rows);
      } while (answeringRef.current);
    } catch (err) {
      const unread = stillReturning();
      if (unread.length === 0) return true;
      console.error("could not bring cards back:", err);
      for (const { id, due } of unread) scheduleCardReturn(id, due, READ_AGAIN_MS);
      return false;
    }
    const awaited = stillReturning();
    if (awaited.length === 0) return true;

    // Not from `cursor`: the timer was set in the render that rated the card,
    // and every answer since has moved it on.
    const updated = [...cardsRef.current];
    const inView = updated.findIndex((card) => card.status !== "rated");
    const back: StudyCard[] = [];
    for (const { id, due } of awaited) {
      returningRef.current.delete(id);
      const row = rows.find((row) => row.id === id);
      // Answered on another screen meanwhile: it is learned, or in a step that ends later.
      if (row && Date.parse(row.due) !== due.getTime() && Date.parse(row.due) > Date.now()) {
        if (row.state !== 2) scheduleCardReturn(id, new Date(row.due));
        continue;
      }
      const item = items.find((item) => item.srsCard!.id === id);
      if (!item) continue;
      const reQueueOf = updated.map((card) => card.item.srsCard?.id).lastIndexOf(id);
      back.push({ item, status: "pending", flipped: false, reQueueOf });
    }
    if (back.length === 0) {
      if (inView === -1 && !isCardReturning()) setSessionPhase("done");
      return true;
    }
    const at = inView === -1 ? updated.length : inView + 1;
    updated.splice(at, 0, ...back);
    cardsRef.current = updated;
    setCards(updated);
    if (inView === -1) moveCursor(at);
    // If we were at checkpoint/done, go back to studying
    setSessionPhase("studying");
    return true;
  }

  /** Brings the next waiting card, and those due soon after it, or each would need a press. */
  async function reviewPendingNow() {
    // A second tap would bring the cards that are to wait longer.
    if (returningRef.current.size > 0) return;
    const waiting = returnsToday().sort((a, b) => a.due.getTime() - b.due.getTime());
    if (waiting.length === 0) return;
    const until = waiting[0].due.getTime() + REVIEW_AHEAD_MS;
    const returns = waiting.filter(({ due }) => due.getTime() <= until);
    for (const { id } of returns) cancelCardReturn(id);
    if (!(await insertPendingCards(returns)))
      alert("Cards not loaded", "The waiting cards could not be loaded. Try again.");
  }

  function clearAllTimers() {
    for (const [, { timer }] of pendingTimersRef.current) {
      clearTimeout(timer);
    }
    pendingTimersRef.current.clear();
    returningRef.current.clear();
    setPendingTimerCount(0);
    setNextTimerDue(null);
  }

  // Also as a new study day begins, and after answers that were given elsewhere.
  useEffect(() => {
    if (sessionPhase !== "done" || sessionMode === "add_order") return setAhead(null);
    if (!userDb || !listId) return setAhead(NOTHING_AHEAD);
    if (loading) return; // which may end here again, with other words
    let isCurrent = true;
    const timer = setTimeout(() => {
      isCurrent = false; // or its buttons would still come under a finger
      setAhead((shown) => shown ?? UNKNOWN_AHEAD);
    }, LONGEST_COUNT_MS);
    lookAhead(userDb, listId)
      .catch((err) => {
        console.error("could not look for more cards:", err);
        return UNKNOWN_AHEAD;
      })
      .then((found) => {
        clearTimeout(timer);
        if (isCurrent) setAhead(found);
      });
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [sessionPhase, sessionMode, userDb, listId, loading, recount, returns, lastSyncAt]);

  /** Goes on after the end of a session. */
  function continueStudying() {
    setSessionPhase("studying");
    startSession();
    reloadQueue();
  }

  async function studyMoreNewWords() {
    if (!userDb || !listId) return;
    if (sessionMode === "simple_srs") {
      // As if the list was opened again, which is a session of its own.
      newAnsweredAtRef.current.clear();
      continueStudying();
      return;
    }
    try {
      await allowMoreNewWords(userDb, listId, dayResetHour, ahead?.moreNew ?? 0);
      continueStudying();
    } catch (err) {
      console.error("could not add new words:", err);
      alert("Not added", "The new cards could not be added. Try again.");
    }
  }

  async function beginAgain() {
    if (!drizzleDb || !listId) return;
    try {
      if (await startOver(drizzleDb, listId, resolveWords)) markDirty();
    } catch (err) {
      if (isElsewhereError(err)) return; // the user is told of that already
      console.error("could not begin the list again:", err);
      alert("List not started over", "The list could not be started over. Please try again.");
      return;
    }
    continueStudying();
  }

  function startSession() {
    sessionRef.current = newSession();
    givenRef.current = [];
  }

  /** What a session in FSRS has to ask again: the cards in their steps until tomorrow, and those to review. */
  async function readFsrsDue(user: WrappedUserDb) {
    const nowISO = new Date().toISOString();
    const learningRows = await readCards(
      user,
      "state IN (1, 3) AND due < ? AND deleted_at IS NULL ORDER BY due ASC",
      new Date(Date.now() + DAY_MS).toISOString(),
    );
    const reviewRows = await readCards(
      user,
      "state = 2 AND due < ? AND deleted_at IS NULL ORDER BY due ASC",
      endOfLogicalDayISO(dayResetHour),
    );
    return { nowISO, learningRows, reviewRows };
  }

  const readCards = (user: WrappedUserDb, which: string, ...more: string[]) => {
    const { clause, args } = cardsIn(scope);
    return user.getAllAsync<SrsCardRow>(
      `${srsSelectClause} FROM srs_cards WHERE ${clause} AND ${which}`,
      [...args, ...more],
    );
  };

  const readNewLeft = async (user: WrappedUserDb, id: string) =>
    // The kanji course is reviewed as a whole, without the limits of its lessons.
    scope.multi ? { left: Infinity, perDay: 0 } : readNewWordsLeft(user, id, dayResetHour);

  /** What another load would find, now or later today, and the new cards it would leave. */
  async function lookAhead(user: WrappedUserDb, id: string): Promise<Ahead> {
    const lacking = unresolvableIdsRef.current;
    await repairCards(user, id);
    if (sessionMode === "simple_srs") {
      const { newCap, dueRows, newRows } = await readSimplePools(user, id);
      const unseen = await countCards(user, cardsIn(scope), "simple_stage IS NULL", lacking);
      return {
        isMore: dueRows.length + newRows.length > 0,
        moreNew: unseen > newRows.length ? Math.min(newCap, unseen) : 0,
      };
    }
    const { learningRows, reviewRows } = await readFsrsDue(user);
    const today = learningRows.filter(({ due }) => due < endOfLogicalDayISO(dayResetHour));
    const isDue = [...today, ...reviewRows].some((card) => !lacking.has(card.id));
    const unseen = await countCards(user, cardsIn(scope), unseenInFsrs, lacking);
    const { left, perDay } = await readNewLeft(user, id);
    return {
      isMore: isDue || Math.min(unseen, left) > 0,
      moreNew: unseen > left ? Math.min(Math.max(perDay, left), unseen) : 0,
    };
  }

  /** What a session in simple SRS may still ask. */
  async function readSimplePools(user: WrappedUserDb, id: string) {
    // A flagged or smart review is assembled on purpose and is all-new,
    // so a cap would show ten of it and call that a session (-1 is
    // SQLite's own "no limit"). Everywhere else the cap is the point:
    // the whole list at once is why nothing could ever reach three
    // correct answers.
    //
    // Read from the row, not from `list`: the settings modal reloads the
    // queue from its own close handler, which closes over the pre-save
    // value, and depending on it here instead would race that reload.
    let newCap: number = UNLIMITED;
    if (!isEphemeralListId(id)) {
      const capRow = await user.getFirstAsync<{ new_per_session: number | null }>(
        "SELECT new_per_session FROM lists WHERE id = ?",
        [id],
      );
      newCap = resolveNewPerSession(capRow?.new_per_session);
    }
    // A screen left open overnight: what was new yesterday is not of today's allowance.
    const today = Date.parse(getDayStartISO(getLogicalToday(dayResetHour), dayResetHour));
    for (const [id, at] of newAnsweredAtRef.current)
      if (at < today) newAnsweredAtRef.current.delete(id);
    // "Continue Studying" asks this again, so the allowance is what is
    // LEFT of the cap rather than a fresh one — otherwise ten taps
    // introduce a hundred new cards. It counts cards the session has
    // answered, not cards it has loaded: a reload re-queries the unseen
    // cards still sitting unanswered in the pool, and counting those
    // again left a session unable to offer new cards it still owed.
    const newAllowance =
      newCap === UNLIMITED ? UNLIMITED : Math.max(0, newCap - newAnsweredAtRef.current.size);
    const pools = await loadSimpleQueuePools({
      query: (sql, args) => user.getAllAsync<SrsCardRow>(sql, args),
      scope: cardsIn(scope),
      dayResetHour,
      newCap,
      newAllowance,
      excludeIds: unresolvableIdsRef.current,
    });
    return { newCap, ...pools };
  }

  /** Makes it one card for each word. Those that there are can be studied without it. */
  async function repairCards(user: WrappedUserDb, id: string) {
    await dropSpareCards(user, scope).catch((err) =>
      console.warn("could not drop the spare cards:", err),
    );
    // A single-list act: under a scope there is no one list to stamp the new cards with.
    if (scope.multi) return;
    await addMissingCards(user, id).catch((err) =>
      console.warn("could not add the missing cards:", err),
    );
  }

  async function loadQueue() {
    if (!dictDb || !userDb || !list || !listId) return;
    setLoading(true);
    setLoadFailure(null);
    const load = ++loadsRef.current;
    // Overtaken by another load, or about to be, as another dictionary is there.
    const isStale = () => load !== loadsRef.current || dictDb !== dictDbRef.current;
    // If it fails, the page goes on with the cards that it has, and with those that it waits for.
    const replaceCards = () => {
      haveWordsComeRef.current = false;
      areScheduledRef.current = sessionMode !== "add_order";
      clearAllTimers();
      setUnresolvableCount(unresolvableIdsRef.current.size);
      translateX.value = 0; // A card that came back during the load has moved it.
    };
    isLoadingQueueRef.current = true;
    /** Whether the database has to come back first. */
    let isPutOff = false;
    revealTimeRef.current = 0;
    try {
      if (sessionMode !== "add_order") await repairCards(userDb, listId);

      if (sessionMode === "add_order") {
        let lacking = 0;
        const items = await nextSequentialCards(
          getUserDrizzle(userDb),
          listId,
          SEQUENTIAL_BATCH,
          async (rows) => {
            const shown = await resolveWords(rows);
            lacking += shown.filter((item) => item === null).length;
            return shown;
          },
        );
        const progress = await readOrderProgress(getUserDrizzle(userDb), listId);
        if (isStale()) return;
        replaceCards();
        setCards(items.map((item) => ({ item, status: "pending" as CardStatus, flipped: false })));
        setCursor(0);
        setUnresolvableCount(items.length === 0 ? lacking : 0);
        setCanStartOver(progress.isBegun);
        setOrderProgress({ total: progress.total, studied: progress.total - progress.left });
        if (items.length === 0) setSessionPhase("done");
        else beginAsking();
      } else if (sessionMode === "simple_srs") {
        // Simple SRS mode
        {
          // Dynamic deque: load all due + all new into pools,
          // then seed the active deque with the first batch.
          const { dueRows, newRows } = await readSimplePools(userDb, listId);

          const dueItems = await resolveCards(dueRows);
          const newItems = await resolveCards(newRows);
          if (isStale()) return;
          replaceCards();
          if (dueItems.length > 0 || newItems.length > 0) {
            // Store in pools — refillDeque will pull from these
            duePoolRef.current = dueItems;
            newPoolRef.current = newItems;
            countSession(dueItems, newItems);

            // Seed the deque: refill from empty state pulls first ~10, out of the pools themselves
            const seeded = refillDeque([], 0);
            setCards(seeded);
            setCursor(0);
            beginAsking();
          } else {
            duePoolRef.current = [];
            newPoolRef.current = [];
            setCards([]);
            setCursor(0);
            setSessionPhase("done");
            return;
          }
        }
      } else {
        // FSRS mode — dynamic deque (same pattern as simple SRS)
        const dueCutoffISO = endOfLogicalDayISO(dayResetHour);

        {
          const { nowISO, learningRows, reviewRows } = await readFsrsDue(userDb);
          const newRows = await readCards(
            userDb,
            `${unseenInFsrs} AND deleted_at IS NULL ORDER BY created_at ASC`,
          );
          const allDueRows = [...learningRows.filter((row) => row.due <= nowISO), ...reviewRows];

          const dueItems = await resolveCards(allDueRows);
          const { left } = await readNewLeft(userDb, listId);
          const newItems: QueueItem[] = [];
          let taken = 0;
          // Again for those the dictionary lacks, or they would use up every day's.
          while (newItems.length < left && taken < newRows.length) {
            const next = newRows.slice(taken, taken + left - newItems.length);
            taken += next.length;
            newItems.push(...(await resolveCards(next)));
          }
          // Their step is not over yet. A timer brings them, and those of today are waited for.
          const laterItems = await resolveCards(learningRows.filter((row) => row.due > nowISO));
          const awaited = laterItems.filter((item) => item.srsCard!.due < dueCutoffISO);
          if (isStale()) return;
          replaceCards();
          if (dueItems.length > 0 || newItems.length > 0) {
            beginAsking();
          } else {
            if (awaited.length > 0) beginAsking("waiting");
            else setSessionPhase("done");
          }
          countSession([...dueItems, ...awaited], newItems);
          duePoolRef.current = dueItems;
          newPoolRef.current = newItems;
          cardsRef.current = refillDeque([], 0);
          setCards(cardsRef.current);
          setCursor(0);
          for (const { srsCard } of laterItems)
            scheduleCardReturn(srsCard!.id, new Date(srsCard!.due));
        }
      }
    } catch (err) {
      if (isStale()) return;
      console.error("loadQueue error:", err);
      const message = describeLoadFailure(err);
      const isGoingOn =
        areScheduledRef.current === (sessionMode !== "add_order") &&
        (sessionPhase !== "studying" || cardsRef.current.some((card) => card.status !== "rated"));
      if (!isGoingOn) setLoadFailure(message);
      else if (message) alert("Cards not loaded", message);
      isPutOff = !isGoingOn && !message;
    } finally {
      // Another one may have begun meanwhile, which then ends it.
      if (!isStale()) {
        isLoadingQueueRef.current = false;
        isNewSessionRef.current = false;
        setLoading(isPutOff);
      }
    }
  }

  function flashRating(which: "fail" | "pass" | "easy" | "hard") {
    if (!buttonAnimationEnabled) return;
    const label =
      which === "fail" ? "Fail" : which === "hard" ? "Hard" : which === "easy" ? "Easy!" : "Pass";
    const className =
      which === "fail"
        ? "text-destructive"
        : which === "hard"
          ? "text-warning"
          : which === "easy"
            ? "text-link"
            : "text-success";
    const button =
      which === "fail"
        ? failButtonRef.current
        : which === "hard"
          ? hardButtonRef.current
          : // With two buttons, Pass held down is the one for Easy.
            (which === "easy" && easyButtonRef.current) || passButtonRef.current;
    measureInViewport(button, (x, y, width) => {
      const key = ++floatingKeyRef.current;
      setFloatingRatings((prev) => [...prev, { key, label, className, x: x + width / 2, y: y }]);
    });
  }

  // --- moveCursor: replaces advance/goBack/goForward/advanceFrom ---
  function moveCursor(newCursor: number) {
    setCursor(newCursor);
    setPreSelectedRating(null);
    clearLongPress();
    revealTimeRef.current = 0;
    // Animate translateX
    const target = -(newCursor * slideDistance);
    if (!swipeAnimationEnabled) {
      translateX.value = target;
    } else {
      translateX.value = withTiming(target, slideConfig);
    }
  }

  const hasPrev = cursor > 0;
  const hasNext = currentCard?.status === "rated" && cursor < cards.length - 1;

  /** Counts an answer in the session and the statistics. Returns the event an undo deletes. */
  function recordAnswer(item: QueueItem, correct: boolean): string | null {
    sessionRef.current.answered++;
    if (correct) sessionRef.current.correct++;
    givenRef.current.push({ word: listItemKey(item), correct });
    if (!drizzleDb || !listId) return null;
    const id = generateId();
    const word =
      item.kind === "entry"
        ? { entryId: item.entry.id, kanjiLiteral: null }
        : { entryId: 0, kanjiLiteral: item.kanji.literal };
    logPracticeEvent(drizzleDb, {
      id,
      ...word,
      // The card's own list, not the screen's: a scoped session spans many.
      listId: listFlaggedIn(list, word) ?? item.srsCard?.listId ?? listId,
      practiceMode: askedMode(),
      resetHour: dayResetHour,
      correct,
      responseMs: revealTimeRef.current > 0 ? Date.now() - revealTimeRef.current : null,
      sessionId: sessionRef.current.id,
    }).catch(() => {});
    return id;
  }

  /** What each answer here made of its card, by the card and how it was before. */
  const answeredToRef = useRef(new Map<string, string>());
  const answerKey = (cardId: string, before: string) => `${cardId} ${before}`;

  /** For a tap or a key, whose second one may land when the next card, or this one again, is up. */
  function rate(handler: () => Promise<void>) {
    if (Math.abs(Date.now() - shownAtRef.current) < STRAY_TAP_MS) return;
    answer(handler);
  }

  function answer(rate: () => Promise<void>, retry = "Rate the card again.") {
    if (answeringRef.current) return;
    // Or the button that Tab went to would rate the next card before it was turned.
    const button = Platform.OS === "web" && navigation.isFocused() ? dropFocus() : null;
    answeringRef.current = rate()
      .catch((err) => {
        console.error("answer error:", err);
        // The same card is still up, and Enter must not do what another button says.
        button?.focus();
        // Another window has the database: the user is told of that already.
        if (isElsewhereError(err)) return;
        alert("Answer not saved", `Your answer could not be saved. ${retry}`);
      })
      .finally(() => {
        noteClock();
        answeringRef.current = null;
      });
  }

  /** The same list opened on another screen may have dropped a spare card this session holds. */
  async function withLiveCard(item: QueueItem): Promise<QueueItem> {
    if (!item.srsCard || !userDb) return item;
    const held = item.srsCard;
    const card = await startsEdit(readLiveCard(userDb, held));
    // The word was removed from the list, so there is nothing to schedule.
    if (!card || card.id === held.id) return item;
    const counted = countedRef.current.get(held.id);
    if (counted) {
      countedRef.current.delete(held.id);
      countedRef.current.set(card.id, counted);
    }
    return { ...item, srsCard: card };
  }

  async function handleFail(fromReRate = false) {
    if (!fromReRate && !isBrowsingHistory) flashRating("fail");
    // Cancel voice auto-advance if pending
    if (voiceAutoAdvanceRef.current) {
      clearTimeout(voiceAutoAdvanceRef.current);
      voiceAutoAdvanceRef.current = null;
    }
    if (!fromReRate && isBrowsingHistory) {
      await reRateCard("fail", false);
      return;
    }
    // Read from ref for fresh data (reRateCard may have updated cards before calling us)
    const liveCard = cardsRef.current[cursor];
    // Rated since this render, by a tap that landed before the next card was up.
    if (!liveCard || liveCard.status === "rated") return;

    const item = await withLiveCard(liveCard.item);
    const card = item.srsCard;
    const snapshot = card ? captureSnapshot(card) : null;
    let reviewLogId: string | null = null;

    let placed: PlacedAnswer | null = null;

    let reQueueItem = item;
    if (sessionMode === "add_order") {
      placed = await rateInPlace(item, false);
    } else if (sessionMode === "simple_srs" && card) {
      const rated = await rateSimpleSrsCard(card, "fail");
      reQueueItem = { ...item, srsCard: rated.card };
    } else if (sessionMode === "srs" && card) {
      reviewLogId = generateId();
      const result = await rateSrsCard(card, Rating.Again, reviewLogId);
      // Schedule learning timer instead of immediate re-queue
      if (result && (result.state === 1 || result.state === 3)) {
        scheduleCardReturn(card.id, result.due);
      }
    }

    // Mark dirty for sync on unmount
    if (!sessionDirtyRef.current) {
      sessionDirtyRef.current = true;
      markDirty();
    }

    // Update current card to rated + append re-queue copy (except FSRS — timer handles it)
    const updatedCards = [...cardsRef.current];
    updatedCards[cursor] = {
      ...updatedCards[cursor],
      item,
      status: "rated",
      rating: "fail",
      snapshot,
      reviewLogId,
      practiceEventId: recordAnswer(item, false),
      // Not awaited: its dialog comes up when it is done. Kanji are not checked.
      confusionCheck:
        card && sessionMode !== "add_order" && item.kind === "entry"
          ? checkForConfusedWords(item.entry, card).catch((err) => {
              console.warn("could not look for confused words:", err);
              return null;
            })
          : undefined,
      placed,
    };
    // Push failed card to end for re-review (non-FSRS only; FSRS uses timer)
    if (sessionMode !== "srs") {
      updatedCards.push({
        item: reQueueItem,
        status: "pending",
        flipped: false,
        reQueueOf: cursor,
      });
    }
    cardsRef.current = updatedCards;
    setCards(updatedCards);

    // Advance to next card
    if (isSrsMode) {
      advanceDeque(updatedCards, cursor);
    } else if (cursor + 1 >= updatedCards.length) {
      reloadQueue(); // add_order: load next batch
    } else {
      moveCursor(cursor + 1);
    }
  }

  async function handlePass(isLongPress: boolean, fromReRate = false) {
    if (!fromReRate && !isBrowsingHistory) flashRating(isLongPress ? "easy" : "pass");
    // Cancel voice auto-advance if pending
    if (voiceAutoAdvanceRef.current) {
      clearTimeout(voiceAutoAdvanceRef.current);
      voiceAutoAdvanceRef.current = null;
    }
    if (!fromReRate && isBrowsingHistory) {
      await reRateCard(isLongPress ? "easy" : "pass", isLongPress);
      return;
    }
    // Read from ref for fresh data (reRateCard may have updated cards before calling us)
    const liveCard = cardsRef.current[cursor];
    // Rated since this render, by a tap that landed before the next card was up.
    if (!liveCard || liveCard.status === "rated") return;

    const item = await withLiveCard(liveCard.item);
    const card = item.srsCard;
    const snapshot = card ? captureSnapshot(card) : null;
    let reviewLogId: string | null = null;
    let placed: PlacedAnswer | null = null;
    let shouldReQueue = false;
    let reQueueItem = item;

    if (sessionMode === "add_order") {
      placed = await rateInPlace(item, true);
    } else if (sessionMode === "simple_srs" && card) {
      const simpleAction = isLongPress ? "easy" : "pass";
      const rated = await rateSimpleSrsCard(card, simpleAction as "pass" | "easy");
      if (!rated.graduated) {
        shouldReQueue = true;
        reQueueItem = { ...item, srsCard: rated.card };
      }
    } else if (card) {
      const rating = isLongPress ? Rating.Easy : Rating.Good;
      reviewLogId = generateId();
      const result = await rateSrsCard(card, rating, reviewLogId);
      // Schedule learning timer if card stays in learning/relearning
      if (result && (result.state === 1 || result.state === 3)) {
        scheduleCardReturn(card.id, result.due);
      }
    }

    // Mark dirty for sync on unmount
    if (!sessionDirtyRef.current) {
      sessionDirtyRef.current = true;
      markDirty();
    }

    // Update current card to rated
    const ratingLabel: "pass" | "easy" = isLongPress ? "easy" : "pass";
    const updatedCards = [...cardsRef.current];
    updatedCards[cursor] = {
      ...updatedCards[cursor],
      item,
      status: "rated",
      rating: ratingLabel,
      snapshot,
      reviewLogId,
      practiceEventId: recordAnswer(item, true),
      placed,
    };
    if (shouldReQueue) {
      updatedCards.push({
        item: reQueueItem,
        status: "pending",
        flipped: false,
        reQueueOf: cursor,
      });
    }
    cardsRef.current = updatedCards;
    setCards(updatedCards);

    // Advance
    if (isSrsMode) {
      advanceDeque(updatedCards, cursor);
    } else if (cursor + 1 >= updatedCards.length) {
      reloadQueue(); // add_order: load next batch
    } else {
      moveCursor(cursor + 1);
    }
  }

  async function handleHard(fromReRate = false) {
    if (!fromReRate && !isBrowsingHistory) flashRating("hard");
    if (voiceAutoAdvanceRef.current) {
      clearTimeout(voiceAutoAdvanceRef.current);
      voiceAutoAdvanceRef.current = null;
    }
    if (!fromReRate && isBrowsingHistory) {
      await reRateCard("hard", false);
      return;
    }
    const liveCard = cardsRef.current[cursor];
    // Rated since this render, by a tap that landed before the next card was up.
    if (!liveCard || liveCard.status === "rated") return;

    const item = await withLiveCard(liveCard.item);
    const card = item.srsCard;
    const snapshot = card ? captureSnapshot(card) : null;
    let reviewLogId: string | null = null;
    let markId: string | null = null;

    if (card) {
      reviewLogId = generateId();
      const result = await rateSrsCard(card, Rating.Hard, reviewLogId);
      markId = result?.markId ?? null;
      if (result && (result.state === 1 || result.state === 3)) {
        scheduleCardReturn(card.id, result.due);
      }
    }

    if (!sessionDirtyRef.current) {
      sessionDirtyRef.current = true;
      markDirty();
    }

    const updatedCards = [...cardsRef.current];
    updatedCards[cursor] = {
      ...updatedCards[cursor],
      item,
      status: "rated",
      rating: "hard",
      snapshot,
      reviewLogId,
      markId,
      practiceEventId: recordAnswer(item, true),
    };
    cardsRef.current = updatedCards;
    setCards(updatedCards);

    advanceDeque(updatedCards, cursor);
  }

  async function handleEasy(fromReRate = false) {
    if (!fromReRate && !isBrowsingHistory) flashRating("easy");
    if (voiceAutoAdvanceRef.current) {
      clearTimeout(voiceAutoAdvanceRef.current);
      voiceAutoAdvanceRef.current = null;
    }
    if (!fromReRate && isBrowsingHistory) {
      await reRateCard("easy", true);
      return;
    }
    const liveCard = cardsRef.current[cursor];
    // Rated since this render, by a tap that landed before the next card was up.
    if (!liveCard || liveCard.status === "rated") return;

    const item = await withLiveCard(liveCard.item);
    const card = item.srsCard;
    const snapshot = card ? captureSnapshot(card) : null;
    let reviewLogId: string | null = null;

    if (card) {
      reviewLogId = generateId();
      const result = await rateSrsCard(card, Rating.Easy, reviewLogId);
      if (result && (result.state === 1 || result.state === 3)) {
        scheduleCardReturn(card.id, result.due);
      }
    }

    if (!sessionDirtyRef.current) {
      sessionDirtyRef.current = true;
      markDirty();
    }

    const updatedCards = [...cardsRef.current];
    updatedCards[cursor] = {
      ...updatedCards[cursor],
      item,
      status: "rated",
      rating: "easy",
      snapshot,
      reviewLogId,
      practiceEventId: recordAnswer(item, true),
    };
    cardsRef.current = updatedCards;
    setCards(updatedCards);

    advanceDeque(updatedCards, cursor);
  }

  /** Stores an answer in a sequential list, which has no cards to schedule. */
  async function rateInPlace(item: QueueItem, correct: boolean): Promise<PlacedAnswer | null> {
    if (!drizzleDb || !listId || !item.listEntryId) return null;
    return answerInPlace(drizzleDb, listId, item.listEntryId, correct);
  }

  async function rateSrsCard(
    card: SrsCardRow,
    rating: Grade,
    logId?: string,
  ): Promise<{ state: number; due: Date; markId: string | null } | undefined> {
    if (!userDb) return;

    const fsrsInstance = getScheduler();

    const fsrsCard: FsrsCard = {
      due: new Date(card.due),
      stability: card.stability,
      difficulty: card.difficulty,
      elapsed_days: card.elapsedDays,
      scheduled_days: card.scheduledDays,
      reps: card.reps,
      lapses: card.lapses,
      state: card.state,
      last_review: card.lastReview ? new Date(card.lastReview) : undefined,
      learning_steps: card.learningSteps,
    };

    const updated = reviewCard(fsrsCard, rating, dayResetHour, undefined, fsrsInstance);
    const now = new Date().toISOString();

    await userDb.runAsync(
      `UPDATE srs_cards SET
        due = ?, stability = ?, difficulty = ?,
        elapsed_days = ?, scheduled_days = ?,
        reps = ?, lapses = ?, state = ?,
        last_review = ?, learning_steps = ?, updated_at = ?
       WHERE id = ?`,
      [
        updated.due.toISOString(),
        updated.stability,
        updated.difficulty,
        updated.elapsed_days,
        updated.scheduled_days,
        updated.reps,
        updated.lapses,
        updated.state,
        updated.last_review?.toISOString() ?? now,
        updated.learning_steps,
        now,
        card.id,
      ],
    );
    answeredToRef.current.set(
      answerKey(card.id, scheduleOf(card)),
      scheduleOf({
        ...card,
        due: updated.due.toISOString(),
        stability: updated.stability,
        difficulty: updated.difficulty,
        elapsedDays: updated.elapsed_days,
        scheduledDays: updated.scheduled_days,
        reps: updated.reps,
        lapses: updated.lapses,
        state: updated.state,
        lastReview: updated.last_review?.toISOString() ?? now,
        learningSteps: updated.learning_steps,
      }),
    );
    const { state, learning_steps: learningSteps } = updated;
    const left = state === 2 ? 0 : stepsLeftOf({ ...card, state, learningSteps });
    // FSRS asks no more after a wrong answer to a new word than after a right one. The bar waits.
    const before = rating === Rating.Again ? (countedRef.current.get(card.id)?.left ?? 0) : 0;
    noteStepsLeft(countedRef.current, card.id, Math.max(left, before));

    await userDb.runAsync(
      `INSERT OR IGNORE INTO review_logs (id, card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        logId ?? generateId(),
        card.id,
        rating,
        card.state,
        card.due,
        card.stability,
        card.difficulty,
        card.elapsedDays,
        card.scheduledDays,
        now,
      ],
    );

    let markId: string | null = null;
    // Hard on review cards → auto-mark for review
    if (rating === Rating.Hard && card.state === 2) {
      // The answer is stored: a flag that fails must not have it given again.
      markId = await markForReview(
        drizzleDb!,
        card.entryId,
        card.kanjiLiteral,
        card.listId,
        dayResetHour,
      )
        .then((id) => {
          // Same key shape as the prefill and the badge — this wrote `k:`/`e:`,
          // so the flag never lit up from an automatic mark.
          const key = `${card.entryId}-${card.kanjiLiteral ?? ""}`;
          setFlagged((prev) =>
            prev.has(key) ? prev : new Map(prev).set(key, new Date().toISOString()),
          );
          return id;
        })
        .catch((err) => {
          console.warn("could not flag the card:", err);
          return null;
        });
    }

    return { state: updated.state, due: updated.due, markId };
  }

  /**
   * Rate a simple SRS card. `graduated` says whether it advances or re-queues;
   * `card` is the row as written, which a re-queued copy must carry — the stale
   * one still reads as new and resets the correct-in-a-row count every pass.
   */
  async function rateSimpleSrsCard(
    card: SrsCardRow,
    action: "pass" | "easy" | "fail",
  ): Promise<{ graduated: boolean; card: SrsCardRow }> {
    if (!userDb) return { graduated: true, card };
    const now = new Date().toISOString();
    const pass = action !== "fail";

    // The decision lives in stores/simple-srs.ts so it can be tested: the lapse
    // bug was in which flag this call site handed over, not in the arithmetic.
    // The correct-in-a-row count rides in `updates` and is persisted — it used
    // to live in a ref that died with the screen, so a card answered twice and
    // left came back to a count of zero and stayed due forever.
    const decision = nextSimpleReview(card, action);
    const updates = decision.updates;
    const graduated = decision.graduated;

    await userDb.runAsync(
      `UPDATE srs_cards SET simple_stage = ?, simple_n = ?, simple_interval = ?,
        simple_relearning = ?, simple_run = ?, reps = reps + 1, lapses = lapses + ?,
        updated_at = ? WHERE id = ?`,
      [
        updates.simpleStage,
        updates.simpleN,
        updates.simpleInterval,
        updates.simpleRelearning,
        updates.simpleRun,
        pass ? 0 : 1,
        now,
        card.id,
      ],
    );
    const rated = {
      ...card,
      ...updates,
      reps: card.reps + 1,
      lapses: card.lapses + (pass ? 0 : 1),
      updatedAt: now,
    };
    answeredToRef.current.set(answerKey(card.id, scheduleOf(card)), scheduleOf(rated));
    noteStepsLeft(countedRef.current, card.id, graduated ? 0 : stepsLeftOf(rated));
    // An unseen card's first answer is what spends the session's allowance.
    if (card.simpleStage == null) newAnsweredAtRef.current.set(card.id, Date.now());

    return { graduated, card: rated };
  }

  async function checkForConfusedWords(
    entry: DictEntry,
    card: SrsCardRow,
  ): Promise<ConfusionCheck | null> {
    if (!userDb || !dictDb || !listId) return null;
    if (list?.confusionDetection === false) return null;

    // Check cooldown against the DB: a re-queued copy's row predates this session's checks.
    const checked = await userDb.getFirstAsync<{ last_confusion_check: string | null }>(
      "SELECT last_confusion_check FROM srs_cards WHERE id = ?",
      [card.id],
    );
    if (checked?.last_confusion_check) {
      const lastCheck = new Date(checked.last_confusion_check).getTime();
      const cooldownMs = CONFUSION_COOLDOWN_HOURS * 60 * 60 * 1000;
      if (Date.now() - lastCheck < cooldownMs) return null;
    }

    // Use post-review reps/lapses (the +1 hasn't been written to the card object yet)
    if (!shouldCheckConfusion(card.reps + 1, card.lapses + 1)) return null;

    // Get all entry_ids in the list (excluding the failed one and kanji entries)
    const rows = await userDb.getAllAsync<{ entry_id: number }>(
      `SELECT entry_id FROM list_entries WHERE ${scope.clause} AND entry_id != ? AND kanji_literal IS NULL AND deleted_at IS NULL`,
      [...scope.args, entry.id],
    );
    const entryIds = rows.map((r: { entry_id: number }) => r.entry_id);
    if (entryIds.length === 0) return null;

    // Both looks for confusions need all of them, which are many in a big list.
    let loading: Promise<DictEntry[]> | undefined;
    const loadListEntries = () => (loading ??= getEntries(dictDb, entryIds));
    const results = await findConfusedWords(
      entry,
      entryIds,
      (literal, limit) => getSimilarKanjiAsync(dictDb, literal, limit),
      loadListEntries,
    );

    // Record the check timestamp regardless of results
    const now = new Date().toISOString();
    await userDb.runAsync("UPDATE srs_cards SET last_confusion_check = ? WHERE id = ?", [
      now,
      card.id,
    ]);

    const confusedIn = listFlaggedIn(list, card) ?? card.listId ?? listId;
    const recording: Promise<RecordedConfusion | null>[] = [];
    if (results.length > 0) {
      setConfusedFailedEntry(entry);
      setConfusedResults(results);
      setConfusedWordsVisible(true);

      // Persist confusion pairs
      for (const result of results) {
        recording.push(
          recordConfusion(
            drizzleDb!,
            { entryId: entry.id },
            { entryId: result.entry.id },
            "visual_kanji",
            dayResetHour,
            confusedIn,
            "flashcard",
          ).catch(() => null),
        );
      }
    }

    // Meaning-based confusion detection (no reps/lapses gate -- cheap and useful early)
    const listEntries = await loadListEntries().catch((err) => {
      // The check noted above still has to be known to whoever takes the answer back.
      console.warn("could not look for confused meanings:", err);
      return [];
    });
    const meaningResults = findMeaningConfusion(entry, listEntries);
    for (const mr of meaningResults) {
      recording.push(
        recordConfusion(
          drizzleDb!,
          { entryId: entry.id },
          { entryId: mr.entry.id },
          "meaning",
          dayResetHour,
          confusedIn,
          "flashcard",
        ).catch(() => null),
      );
    }
    const recorded = (await Promise.all(recording)).filter((record) => record !== null);
    return { previousCheck: checked?.last_confusion_check ?? null, recorded };
  }

  async function handleAddConfusedToReview(result: ConfusedWordResult) {
    while (answeringRef.current) await answeringRef.current;
    answer(async () => {
      try {
        await addConfusedToReview(result);
      } catch (err) {
        // Offered again: the tap took it off the screen.
        setConfusedResults((prev) => [result, ...prev]);
        setConfusedWordsVisible(true);
        throw err;
      }
    }, "Add the word again.");
  }

  async function addConfusedToReview(result: ConfusedWordResult) {
    if (!userDb || !listId) return;

    // Find the srs_card for this confused entry
    const cardRow = await startsEdit(
      userDb.getFirstAsync<SrsCardRow>(
        `${SRS_CARD_SELECT}
       FROM srs_cards WHERE ${scope.clause} AND entry_id = ? AND kanji_literal IS NULL AND deleted_at IS NULL
       ORDER BY due ASC`,
        [...scope.args, result.entry.id],
      ),
    );
    if (!cardRow) return;

    const cardId = cardRow.id;
    const isSameCard = (item: QueueItem) => item.srsCard?.id === cardId;
    const failure: AddedFailure = {
      after: -1,
      before: null,
      card: cardRow,
      reviewLogId: sessionMode === "srs" ? generateId() : null,
      returnDue:
        pendingTimersRef.current.has(cardId) || returningRef.current.has(cardId)
          ? new Date(cardRow.due)
          : null,
      completed: countedRef.current.get(cardId)?.left === 0,
    };

    // Fail it so it comes up soon
    let queuedCard = cardRow;
    if (sessionMode === "simple_srs") {
      queuedCard = (await rateSimpleSrsCard(cardRow, "fail")).card;
    } else if (sessionMode === "srs") {
      await rateSrsCard(cardRow, Rating.Again, failure.reviewLogId!);
      queuedCard = (await userDb.getFirstAsync<SrsCardRow>(
        `${SRS_CARD_SELECT} FROM srs_cards WHERE id = ?`,
        [cardId],
      ))!;
      cancelCardReturn(cardId);
    }

    // It replaces every copy still to be answered, in the deque or the pools:
    // those carry a correct-run from before this fail reset it, so answering one
    // would graduate the card on one pass and write it twice in one session.
    const live = cardsRef.current;
    const inView = live.findIndex((card) => card.status !== "rated");
    const waiting = live.find((card) => card.status !== "rated" && isSameCard(card.item));
    failure.after = (inView === -1 ? live.length : inView) - 1;
    failure.before =
      waiting?.item ??
      duePoolRef.current.find(isSameCard) ??
      newPoolRef.current.find(isSameCard) ??
      null;
    duePoolRef.current = duePoolRef.current.filter((item) => !isSameCard(item));
    newPoolRef.current = newPoolRef.current.filter((item) => !isSameCard(item));

    const added: StudyCard = {
      status: "pending",
      flipped: false,
      ...waiting,
      item: { kind: "entry", entry: result.entry as DictEntry, srsCard: queuedCard },
      added: [...(waiting?.added ?? []), failure],
    };
    const next =
      waiting && waiting === live[inView]
        ? live.map((card) => (card === waiting ? added : card))
        : [...live.filter((card) => card.status === "rated" || !isSameCard(card.item)), added];
    cardsRef.current = next;
    setCards(next);
  }

  function clearLongPress() {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    isLongPressRef.current = false;
    setLongPressActive(false);
  }

  /** Gives a card the schedule it had before an answer. */
  async function restoreCard(card: SrsCardRow, snap: SrsSnapshot, reviewLogId?: string | null) {
    if (!userDb) return;
    const now = new Date().toISOString();
    if (sessionMode === "srs") {
      // Restore FSRS fields
      await userDb.runAsync(
        `UPDATE srs_cards SET
          due = ?, stability = ?, difficulty = ?,
          elapsed_days = ?, scheduled_days = ?,
          reps = ?, lapses = ?, state = ?,
          last_review = ?, learning_steps = ?, updated_at = ?
         WHERE id = ?`,
        [
          snap.due,
          snap.stability,
          snap.difficulty,
          snap.elapsedDays,
          snap.scheduledDays,
          snap.reps,
          snap.lapses,
          snap.state,
          snap.lastReview,
          snap.learningSteps,
          now,
          card.id,
        ],
      );
      // Delete review log
      if (reviewLogId) {
        await userDb.runAsync("DELETE FROM review_logs WHERE id = ?", [reviewLogId]);
      }
      cancelCardReturn(card.id);
    } else if (sessionMode === "simple_srs") {
      // Restore simple SRS fields
      await userDb.runAsync(
        `UPDATE srs_cards SET simple_stage = ?, simple_n = ?, simple_interval = ?,
          simple_relearning = ?, simple_run = ?, reps = ?, lapses = ?,
          updated_at = ? WHERE id = ?`,
        [
          snap.simpleStage,
          snap.simpleN,
          snap.simpleInterval,
          snap.simpleRelearning,
          snap.simpleRun,
          snap.reps,
          snap.lapses,
          now,
          card.id,
        ],
      );
      // An undone answer is not an answer: refund the allowance it spent and
      // let the card be loaded again, or walking back five cards left the
      // session with no new cards while the database still called them unseen.
      if (snap.simpleStage == null) newAnsweredAtRef.current.delete(card.id);
    }
    noteStepsLeft(countedRef.current, card.id, stepsLeftOf(snap));
  }

  async function undoAddedFailure(failure: AddedFailure) {
    const { card } = failure;
    await restoreCard(card, captureSnapshot(card), failure.reviewLogId);
    if (failure.completed) noteStepsLeft(countedRef.current, card.id, 0);
    if (failure.returnDue) scheduleCardReturn(card.id, failure.returnDue);
  }

  // --- undoSingleCard: undo DB changes for a single StudyCard ---
  async function undoSingleCard(studyCard: StudyCard) {
    if (!userDb || !listId) return;
    const card = studyCard.item.srsCard;

    if (isSrsMode && card && studyCard.snapshot) {
      const check = await studyCard.confusionCheck;
      if (check && drizzleDb) {
        for (const record of check.recorded) await takeBackConfusion(drizzleDb, record);
        await userDb.runAsync("UPDATE srs_cards SET last_confusion_check = ? WHERE id = ?", [
          check.previousCheck,
          card.id,
        ]);
      }
      if (studyCard.markId && drizzleDb) {
        const markedAt = await removeMark(drizzleDb, studyCard.markId);
        const key = `${card.entryId}-${card.kanjiLiteral ?? ""}`;
        setFlagged((prev) => {
          const since = prev.get(key);
          // One it had before that answer stays.
          if (!markedAt || !since || since < markedAt) return prev;
          const next = new Map(prev);
          next.delete(key);
          return next;
        });
      }
      await restoreCard(card, studyCard.snapshot, studyCard.reviewLogId);
    } else if (drizzleDb && studyCard.placed) {
      await undoInPlace(drizzleDb, listId, studyCard.placed);
    }

    if (studyCard.practiceEventId && drizzleDb) {
      await deletePracticeEvent(drizzleDb, studyCard.practiceEventId);
    }
    sessionRef.current.answered--;
    if (studyCard.rating !== "fail") sessionRef.current.correct--;
    const word = listItemKey(studyCard.item);
    const last = givenRef.current.findLastIndex((answer) => answer.word === word);
    if (last >= 0) givenRef.current.splice(last, 1);
  }

  /**
   * Puts back card `index` without its answer, or takes it out. The showings that
   * answer led to go too; one owned by an earlier card keeps its place, or its
   * word would be out of the session for good.
   */
  function replaceUndone(index: number, card: StudyCard | null) {
    const next = cardsRef.current.filter(
      (other, i) => i <= index || other.reQueueOf == null || other.reQueueOf < index,
    );
    next.splice(index, 1, ...(card ? [card] : []));
    cardsRef.current = next;
    setCards(next);
  }

  /**
   * Whether going back here would undo a change made elsewhere: on another screen, or on a device
   * whose answers a sync brought. From how a card is now, each answer here has to lead back to how
   * the one before it left the card.
   */
  async function findChangedElsewhere(): Promise<"this" | "later" | null> {
    if (!userDb || !isSrsMode) return null;
    // In the order they are undone.
    const answers = cardsRef.current
      .slice(cursor)
      .reverse()
      .flatMap(({ status, item: { srsCard }, snapshot, added = [] }) => [
        ...(status === "rated" && srsCard && snapshot
          ? [{ id: srsCard.id, before: JSON.stringify(snapshot) }]
          : []),
        ...added
          .filter((failure) => failure.after >= cursor)
          .reverse()
          .map(({ card }) => ({ id: card.id, before: scheduleOf(card) })),
      ]);
    const rows = await startsEdit(
      userDb.getAllAsync<SrsCardRow>(
        `${srsSelectClause} FROM srs_cards WHERE id IN (SELECT value FROM json_each(?))`,
        [JSON.stringify(answers.map(({ id }) => id))],
      ),
    );
    const states = new Map(rows.map((row) => [row.id, scheduleOf(row)]));
    const changed = new Set<string>();
    for (const { id, before } of answers) {
      const state = states.get(id);
      // It is undone already if a write after that was refused, and this is another try.
      const isOurs = state === before || state === answeredToRef.current.get(answerKey(id, before));
      if (state !== undefined && !isOurs) changed.add(id);
      states.set(id, before);
    }
    if (changed.size === 0) return null;
    return changed.has(cardsRef.current[cursor].item.srsCard?.id ?? "") ? "this" : "later";
  }

  // --- reRateCard: replaces reRateFromHistory ---
  async function reRateCard(action: "pass" | "easy" | "fail" | "hard", isLongPress: boolean) {
    const card = cardsRef.current[cursor];
    // Not the card this render showed: a tap that landed before the next render.
    if (card !== cards[cursor] || card?.status !== "rated") return;

    const later = cardsRef.current.slice(cursor + 1).filter((c) => c.status === "rated").length;
    if (later > 0 && !(await confirm("Rate this card again?", describeTakenBack(later)))) return;
    // The session may have been loaded anew behind the question.
    if (cardsRef.current[cursor] !== card) return;

    const changedElsewhere = await findChangedElsewhere();
    if (changedElsewhere) {
      alert(
        "Rating not changed",
        changedElsewhere === "this"
          ? "This card has changed on another screen or device since."
          : "A card after this one has changed on another screen or device since, and going back would undo that.",
      );
      return;
    }
    flashRating(action);

    // 1. Undo everything from the cursor to the end, last first. Each step is
    //    kept at once, so another try after a refused write does not repeat it.
    for (let i = cardsRef.current.length - 1; i >= cursor; i--) {
      const { item, reQueueOf, added = [], status, flipped } = cardsRef.current[i];
      if (status === "rated") await undoSingleCard(cardsRef.current[i]);
      const undone: StudyCard = { item, reQueueOf, added, status: "pending", flipped: false };
      if (status !== "pending" || flipped) replaceUndone(i, undone);

      let failures = added;
      let before: QueueItem | null = item;
      while (before && failures.length > 0) {
        const failure = failures[failures.length - 1];
        if (failure.after < cursor) break;
        await undoAddedFailure(failure);
        failures = failures.slice(0, -1);
        before = failure.before;
        replaceUndone(i, before && { ...undone, item: before, added: failures });
      }
    }

    // 2. Show the card at the cursor as turned over, for its new rating
    const next = [...cardsRef.current];
    next[cursor] = { ...next[cursor], status: "revealed", flipped: true };
    cardsRef.current = next;
    setCards(next);

    revealTimeRef.current = Date.now();

    // 3. Apply new rating through normal flow (card is now 'revealed' at cursor)
    //    Pass fromReRate=true to skip the isBrowsingHistory check (React state is stale)
    if (action === "fail") {
      await handleFail(true);
    } else if (action === "hard") {
      await handleHard(true);
    } else if (action === "easy" && sessionMode === "srs") {
      await handleEasy(true);
    } else {
      await handlePass(isLongPress, true);
    }
  }

  function handlePassPressIn() {
    isLongPressRef.current = false;
    setLongPressActive(false);
    longPressTimerRef.current = setTimeout(() => {
      isLongPressRef.current = true;
      setLongPressActive(true);
    }, 500);
  }

  function handlePassPressOut() {
    // Only clear the timer, not the ref -- onPress reads isLongPressRef after this
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    setLongPressActive(false);
  }

  function handlePassPress() {
    const wasLongPress = isLongPressRef.current;
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    isLongPressRef.current = false;
    setLongPressActive(false);
    rate(() => handlePass(wasLongPress));
  }

  function handleGear() {
    // The gear has the focus until the dialog has faded in.
    if (isMenuDialogOpen) return;
    if (Platform.OS === "ios") {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: ["Options", "Statistics", "Cancel"],
          cancelButtonIndex: 2,
        },
        (index) => {
          if (index === 0) setSettingsVisible(true);
          if (index === 1) setStatsVisible(true);
        },
      );
    } else {
      setMenuVisible(true);
    }
  }

  function leaveMenu(open: () => void) {
    setMenuVisible(false);
    // Gone in the step in which the dialog comes: the gear has the focus again by then, and the
    // dialog gives it back to what had it.
    if (Platform.OS === "web") setMenuKey((key) => key + 1);
    open();
  }

  // --- Carousel measurements ---
  const cardWidth = cardWidthIn(clampedWidth);
  const slideDistance = cardWidth + CARD_GAP;
  const slideConfig = { duration: SLIDE_DURATION, easing: Easing.out(Easing.ease) };

  // --- Handle card flip (called by StudyCardView via onFlip) ---
  function handleCardFlip() {
    revealTimeRef.current = Date.now();
    // Update card data: set flipped + revealed
    const next = [...cardsRef.current];
    // A card looked at again keeps its answer, or the next tap would rate it twice.
    const status = next[cursor].status === "rated" ? "rated" : "revealed";
    next[cursor] = { ...next[cursor], status, flipped: true };
    cardsRef.current = next;
    setCards(next);
    if (list?.autoPlayAudio && recordings && displayItem && displayItem.kind === "entry") {
      playEntryAudio(recordings, displayItem.entry.id);
    }
  }

  // --- Voice recognition callback (needs handleCardFlip + handlePass) ---
  voiceCallbackRef.current = async (transcript: string) => {
    if (revealed || !displayItem) return;

    // Voice recognition only works for word entries
    if (displayItem.kind !== "entry") return;
    const { entry } = displayItem;
    const hearing = ++hearingRef.current;
    const card = cardsRef.current[cursor];
    const isCorrect =
      isHeardAs(transcript, entry) ||
      (dictDb != null &&
        (await isSaidLike(dictDb, transcript, entry).catch((err) => {
          console.warn("could not look up what was heard:", err);
          return false;
        })));
    if (hearing !== hearingRef.current || card !== cardsRef.current[cursor]) return;

    if (isCorrect) {
      setVoiceStatus("correct");
      setVoiceHeard(null);
      setPreSelectedRating("pass");
      handleCardFlip();
      voiceAutoAdvanceRef.current = setTimeout(() => {
        answer(() => handlePass(false));
        setVoiceStatus("idle");
      }, 2000);
    } else {
      setVoiceStatus("wrong");
      setVoiceHeard(transcript);
      voiceWrongTimerRef.current = setTimeout(() => {
        setVoiceStatus("idle");
        setVoiceHeard(null);
      }, 1500);
    }
  };

  // --- Gesture handling ---
  const disableSwipe = !swipeAnimationEnabled;
  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-15, 15])
        .failOffsetY([-15, 15])
        .onStart(() => {
          gestureStartX.value = translateX.value;
        })
        .onUpdate((e) => {
          const tx = e.translationX;
          if (tx > 0 && !hasPrev) {
            translateX.value = gestureStartX.value + tx * 0.3;
          } else if (tx < 0 && !hasNext) {
            translateX.value = gestureStartX.value + tx * 0.3;
          } else {
            translateX.value = gestureStartX.value + tx;
          }
        })
        .onEnd((e) => {
          const swipeRight =
            hasPrev && (e.translationX > SWIPE_THRESHOLD || e.velocityX > SWIPE_VELOCITY);
          const swipeLeft =
            hasNext && (e.translationX < -SWIPE_THRESHOLD || e.velocityX < -SWIPE_VELOCITY);
          if (swipeRight) {
            const target = gestureStartX.value + slideDistance;
            if (disableSwipe) {
              translateX.value = target;
              runOnJS(moveCursorFromGesture)(cursor - 1);
            } else {
              translateX.value = withTiming(target, slideConfig, () => {
                runOnJS(moveCursorFromGesture)(cursor - 1);
              });
            }
          } else if (swipeLeft) {
            const target = gestureStartX.value - slideDistance;
            if (disableSwipe) {
              translateX.value = target;
              runOnJS(moveCursorFromGesture)(cursor + 1);
            } else {
              translateX.value = withTiming(target, slideConfig, () => {
                runOnJS(moveCursorFromGesture)(cursor + 1);
              });
            }
          } else {
            translateX.value = withTiming(gestureStartX.value, slideConfig);
          }
        }),
    [hasPrev, hasNext, slideDistance, disableSwipe, cursor],
  );

  function handleTapGesture() {
    cursorCardRef.current?.toggle();
  }

  const tapGesture = useMemo(() => pointerTap(handleTapGesture), []);

  const composedGesture = useMemo(
    () => Gesture.Exclusive(panGesture, tapGesture),
    [panGesture, tapGesture],
  );

  // Gesture-triggered cursor move: only updates cursor, no translateX animation
  // (translateX is already handled by the gesture onEnd)
  function moveCursorFromGesture(newCursor: number) {
    setCursor(newCursor);
    setPreSelectedRating(null);
    clearLongPress();
    revealTimeRef.current = 0;
  }

  // --- Animated styles ---
  const rowStyle = useAnimatedStyle(() => ({
    flexDirection: "row" as const,
    alignItems: "stretch" as const,
    transform: [{ translateX: translateX.value }],
  }));

  // Reset carousel position when window resizes (slideDistance changes with screenWidth)
  useEffect(() => {
    translateX.value = -(cursor * slideDistance);
  }, [slideDistance]);

  // --- Sliding window: render cards around cursor so neighbors stay mounted ---
  const WINDOW_RADIUS = 3;
  const windowIndices: number[] = [];
  for (
    let i = Math.max(0, cursor - WINDOW_RADIUS);
    i <= Math.min(cards.length - 1, cursor + WINDOW_RADIUS);
    i++
  ) {
    windowIndices.push(i);
  }

  // --- Card content config ---
  // Until the course is there the meaning asks too, as a card without its front shows the kanji.
  const shown = (faces: CardFace[]) => sortFaces(course ? faces : withoutKeyword(faces));
  const frontFaces = shown(list?.frontFaces ?? ["kanji"]);
  const backFaces = shown(list?.backFaces ?? ["english"]);

  const isSimpleSrs = sessionMode === "simple_srs";
  const isFsrsMode = sessionMode === "srs";
  const isSrsMode = isFsrsMode || isSimpleSrs;
  const currentSrsCard = currentCard?.item.srsCard;
  const isFsrsReviewCard = isFsrsMode && currentSrsCard?.state === 2;

  // Interval labels for FSRS buttons. Drawn on a new study day, they count that day too.
  const studyDay = getLogicalToday(dayResetHour);
  const intervalLabels = useMemo(() => {
    if (!isFsrsMode || !currentSrsCard) return null;
    const fsrsInstance = getFsrsInstance(
      list?.learningSteps ?? undefined,
      list?.relearningSteps ?? undefined,
    );
    const fsrsCard: FsrsCard = {
      due: new Date(currentSrsCard.due),
      stability: currentSrsCard.stability,
      difficulty: currentSrsCard.difficulty,
      elapsed_days: currentSrsCard.elapsedDays,
      scheduled_days: currentSrsCard.scheduledDays,
      reps: currentSrsCard.reps,
      lapses: currentSrsCard.lapses,
      state: currentSrsCard.state,
      last_review: currentSrsCard.lastReview ? new Date(currentSrsCard.lastReview) : undefined,
      learning_steps: currentSrsCard.learningSteps,
    };
    const now = new Date();
    const intervals = previewIntervals(fsrsCard, dayResetHour, now, fsrsInstance);
    return {
      again: formatDueInterval(intervals[Rating.Again], now),
      hard: formatDueInterval(intervals[Rating.Hard], now),
      good: formatDueInterval(intervals[Rating.Good], now),
      easy: formatDueInterval(intervals[Rating.Easy], now),
    };
  }, [
    isFsrsMode,
    currentSrsCard,
    list?.learningSteps,
    list?.relearningSteps,
    dayResetHour,
    studyDay,
  ]);

  if (listMissing || !listId) {
    return (
      <CustomHeaderScreen>
        <View className="flex-row items-center px-4 py-2">
          <Pressable onPress={navigateBack} className="p-2" accessibilityLabel="Close">
            <X size={24} className="text-foreground" />
          </Pressable>
        </View>
        <View className="flex-1 items-center justify-center p-6">
          <Text className="text-base text-muted-foreground">
            That study session could not be opened.
          </Text>
        </View>
      </CustomHeaderScreen>
    );
  }

  if (loading) return <LoadingSession onClose={navigateBack} />;

  if (loadFailure) {
    return (
      <CustomHeaderScreen>
        <View className="flex-row items-center px-4 py-2">
          <Pressable onPress={navigateBack} className="p-2" accessibilityLabel="Close">
            <X size={24} className="text-foreground" />
          </Pressable>
        </View>
        <View className="flex-1 justify-center">
          <LoadFailed message={loadFailure} onRetry={tryAgain} />
        </View>
      </CustomHeaderScreen>
    );
  }

  if (sessionPhase === "waiting") {
    return (
      <CustomHeaderScreen>
        <HeaderPlaceholder py="py-2" spacerHeight={40} />
        <View className="flex-1 items-center justify-center px-8">
          <Text className="text-2xl font-semibold mb-2">Learning in progress</Text>
          {countdownText ? (
            <Text className="text-4xl font-bold text-primary mb-4">{countdownText}</Text>
          ) : null}
          <Text className="text-lg text-muted-foreground text-center mb-2">
            {pendingTimerCount} card{pendingTimerCount === 1 ? "" : "s"} waiting
          </Text>
          <Text className="text-sm text-muted-foreground text-center mb-6">
            {givenRef.current.length > 0 && describeAnswers(givenRef.current)}
          </Text>
          <Button className="w-64 mb-3" label="Review Now" onPress={reviewPendingNow} />
          <Button
            className="w-64"
            label="Return to List"
            variant="outline"
            onPress={() => {
              clearAllTimers();
              setNavigating(true);
              setTimeout(() => navigateBack(), 100);
            }}
          />
        </View>
      </CustomHeaderScreen>
    );
  }

  if (sessionPhase === "done") {
    const { isMore, moreNew, isUnknown } = ahead ?? NOTHING_AHEAD;
    const isOfferingMore = moreNew > 0;
    const isInOrder = sessionMode === "add_order";
    const hasAnswered = givenRef.current.length > 0;
    // Those the dictionary lacks are still to come, once it has them.
    const isListFinished = isInOrder && !!list?.entryCount && unresolvableCount === 0;
    const isEmptyList = !scope.multi && list?.entryCount === 0;
    const isStillCounting = !isInOrder && !ahead;
    return (
      <CustomHeaderScreen>
        <HeaderPlaceholder py="py-2" spacerHeight={40} />
        <View className="flex-1 items-center justify-center px-8">
          {(!isStillCounting || hasAnswered) && (
            <>
              <Text className="text-4xl mb-4">
                {isListFinished
                  ? "List finished!"
                  : hasAnswered
                    ? "All done!"
                    : isMore && !isUnknown
                      ? "More to study!"
                      : "Nothing to study!"}
              </Text>
              <Text className="text-lg text-muted-foreground text-center mb-2">
                {isListFinished
                  ? `You have studied all of it: ${describeCount(list.entryCount!, list.kanjiCount)}.`
                  : hasAnswered
                    ? `You studied ${describeAnswers(givenRef.current)}.${isUnknown ? " What is left could not be counted." : ""}`
                    : isEmptyList
                      ? "This list has no words yet."
                      : isInOrder
                        ? "There is nothing left to ask in this list."
                        : isUnknown
                          ? "What is left to study could not be counted."
                          : isMore
                            ? "There are cards to study now."
                            : isOfferingMore
                              ? `No cards are due, and ${isSimpleSrs ? "the new cards of this session" : "today's new cards"} are done.`
                              : "No cards are due and no new cards remain."}
              </Text>
            </>
          )}
          {unresolvableCount > 0 && (
            <Text className="text-sm text-muted-foreground text-center mb-2">
              {`${unresolvableCount} card${unresolvableCount === 1 ? "" : "s"} could not be shown: the installed dictionary does not have ${unresolvableCount === 1 ? "its entry" : "their entries"}.`}
            </Text>
          )}
          {isOfferingMore && (
            <Button
              className="mt-4"
              label={`Study ${moreNew} more new card${moreNew === 1 ? "" : "s"}`}
              onPress={studyMoreNewWords}
            />
          )}
          {isInOrder
            ? canStartOver &&
              !isEmptyList && (
                <>
                  <Text className="mt-2 text-center text-sm text-muted-foreground">
                    If you start over, the count of learned words begins anew.
                  </Text>
                  <Button className="mt-4" label="Start Over" onPress={beginAgain} />
                </>
              )
            : isMore && (
                <Button
                  className={isOfferingMore ? "mt-2" : "mt-4"}
                  variant={isOfferingMore ? "outline" : "default"}
                  label="Continue Studying"
                  onPress={continueStudying}
                />
              )}
          {/* All at once, or a tap meant for this one would land on one that comes above it. */}
          {!isStillCounting && (
            <Button
              className="mt-2"
              label="Return to List"
              variant="outline"
              onPress={() => {
                setNavigating(true);
                setTimeout(() => navigateBack(), 100);
              }}
            />
          )}
        </View>
      </CustomHeaderScreen>
    );
  }

  // A word passed after a mistake counts once, as in the numbers of the list.
  const passedHere = cards.filter((c) => c.status === "rated" && c.rating !== "fail");
  const inOrder = new Set(passedHere.map(({ item }) => item.listEntryId));
  const progress = isSrsMode
    ? sumUpSession(countedRef.current)
    : sumUpOrder(orderProgress.studied + inOrder.size, orderProgress.total);

  const otherActions = {
    ...(hasPrev && { "Previous card": () => moveCursor(cursor - 1) }),
    ...(hasNext && { "Next card": () => moveCursor(cursor + 1) }),
  };

  return (
    <CustomHeaderScreen>
      {/* Header */}
      <View
        className={`flex-row items-center justify-between px-4 py-2 ${Platform.OS === "web" ? "border-b border-border" : ""}`}
        style={webBgStyle}
      >
        <Pressable
          onPress={() => {
            setNavigating(true);
            setTimeout(() => navigateBack(), 100);
          }}
          className="p-2"
          accessibilityLabel="Close"
        >
          <X size={24} className="text-foreground" />
        </Pressable>
        {isBrowsingHistory ? (
          <Text className="text-sm text-muted-foreground">
            {(() => {
              // A flipped-but-unanswered card is the frontier too, not only a pending one.
              const frontier = cards.findIndex((c) => c.status !== "rated");
              const stepsBack = (frontier === -1 ? cards.length : frontier) - cursor;
              return `\u2190 ${stepsBack} back`;
            })()}
          </Text>
        ) : (
          <SessionCount {...progress} />
        )}
        {scope.multi ? (
          <View className="p-2">
            <View style={{ width: 20 }} />
          </View>
        ) : (
          <Pressable onPress={handleGear} className="p-2" accessibilityLabel="Study menu">
            <Settings size={20} className="text-foreground" />
          </Pressable>
        )}
      </View>

      {/* Progress bar */}
      <View className="h-1 bg-border mx-4 rounded-full overflow-hidden">
        <View
          className={`h-full rounded-full ${progress.isDueDone ? "bg-green-500" : "bg-primary"}`}
          style={{ width: `${progress.percent}%` }}
        />
      </View>

      {/* Centered study stack: card + rating buttons. Without an offset, as it is laid out from the
          top of the window. Above a phone's keyboard the field is in view as it is. */}
      <KeyboardAvoidingView
        className="flex-1 justify-center"
        // Not "height", which goes by the first layout and never settles once the window was turned.
        behavior="padding"
        enabled={isTablet || (Platform.OS === "ios" && (Platform as PlatformIOSStatic).isPad)}
      >
        <GestureDetector gesture={composedGesture} touchAction="pan-y">
          <View
            style={{
              overflow: "hidden",
              paddingHorizontal: 16,
              height: CARD_HEIGHT,
              flexShrink: 1,
            }}
            onLayout={(e) => setCardHeight(e.nativeEvent.layout.height)}
          >
            <Animated.View
              style={[
                rowStyle,
                {
                  marginLeft: CARD_PEEK + CARD_GAP,
                  width: cards.length * cardWidth + Math.max(0, cards.length - 1) * CARD_GAP,
                  flex: 1,
                },
              ]}
            >
              {windowIndices.map((i) => {
                const studyCard = cards[i];
                if (!studyCard) return null;
                const isCursor = i === cursor;
                return (
                  <View
                    key={i}
                    style={{
                      position: "absolute",
                      left: i * (cardWidth + CARD_GAP),
                      width: cardWidth,
                      top: 0,
                      bottom: 0,
                    }}
                  >
                    <StudyCardView
                      ref={isCursor ? cursorCardRef : null}
                      item={studyCard.item}
                      height={cardHeight}
                      isCurrent={isCursor}
                      otherActions={otherActions}
                      status={studyCard.status}
                      initialFlipped={studyCard.flipped}
                      disableFlipAnimation={!flipAnimationEnabled}
                      frontFaces={frontFaces}
                      backFaces={backFaces}
                      flashcardMode={sessionMode}
                      voiceStatus={isCursor ? voiceStatus : "idle"}
                      voiceHeard={isCursor ? voiceHeard : null}
                      isListening={isCursor && isListening}
                      typingMode={!!list?.typingMode}
                      twinReadings={
                        studyCard.item.kind === "entry"
                          ? twinReadings.get(studyCard.item.entry.id)
                          : undefined
                      }
                      voiceMode={isCursor && !!list?.voiceMode}
                      mnemonicCloze={isCursor && isCloze}
                      {...(isEphemeralListId(listId)
                        ? {}
                        : {
                            isMarkedForReview: flagged.has(
                              studyCard.item.kind === "entry"
                                ? `${studyCard.item.entry.id}-`
                                : `0-${studyCard.item.kanji.literal}`,
                            ),
                            onMarkForReview: () => {
                              const item = studyCard.item;
                              const entryId = item.kind === "entry" ? item.entry.id : 0;
                              const kanjiLiteral =
                                item.kind === "kanji" ? item.kanji.literal : null;
                              const flaggedIn = item.srsCard?.listId ?? listId ?? null;
                              const key = `${entryId}-${kanjiLiteral ?? ""}`;
                              const since = flagged.get(key);
                              if (since) {
                                setFlagged((prev) => {
                                  const next = new Map(prev);
                                  next.delete(key);
                                  return next;
                                });
                                if (drizzleDb)
                                  unmarkForReview(
                                    drizzleDb,
                                    entryId,
                                    kanjiLiteral,
                                    flaggedIn,
                                    dayResetHour,
                                    new Date(since),
                                  );
                              } else {
                                setFlagged((prev) =>
                                  new Map(prev).set(key, new Date().toISOString()),
                                );
                                if (drizzleDb)
                                  markForReview(
                                    drizzleDb,
                                    entryId,
                                    kanjiLiteral,
                                    flaggedIn,
                                    dayResetHour,
                                  );
                              }
                            },
                          })}
                      onFlip={isCursor ? handleCardFlip : () => {}}
                      onTypingComplete={(wasCorrect, askedAsCloze) => {
                        if (isCursor) {
                          setPreSelectedRating(wasCorrect ? "pass" : "fail");
                          askedAsClozeRef.current = askedAsCloze;
                        }
                      }}
                      onInfoPress={() =>
                        studyCard.item.kind === "entry"
                          ? tabRouter.pushWord(studyCard.item.entry.id)
                          : tabRouter.pushKanji(studyCard.item.kanji.literal)
                      }
                    />
                  </View>
                );
              })}
            </Animated.View>
          </View>
        </GestureDetector>

        {/* Rating buttons -- kept flush under the card inside the centered stack */}
        {sessionPhase === "studying" && isFsrsReviewCard && (
          <View
            className="flex-row gap-2 mt-3"
            style={{ paddingHorizontal: 16 + CARD_PEEK + CARD_GAP }}
          >
            <Pressable
              ref={failButtonRef}
              onPress={() => rate(() => handleFail())}
              className={`flex-1 items-center justify-center rounded-lg min-h-14 py-1 ${RATING_COLORS.fail}`}
            >
              <Text
                className="font-medium text-white text-xs"
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                Again
              </Text>
              {intervalLabels && (
                <Text className="text-white text-[10px]">{intervalLabels.again}</Text>
              )}
            </Pressable>
            <Pressable
              ref={hardButtonRef}
              onPress={() => rate(() => handleHard())}
              className={`flex-1 items-center justify-center rounded-lg min-h-14 py-1 ${RATING_COLORS.hard}`}
            >
              <Text
                className="font-medium text-white text-xs"
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                Hard
              </Text>
              {intervalLabels && (
                <Text className="text-white text-[10px]">{intervalLabels.hard}</Text>
              )}
            </Pressable>
            <Pressable
              ref={passButtonRef}
              onPress={() => rate(() => handlePass(false))}
              className={`flex-1 items-center justify-center rounded-lg min-h-14 py-1 ${RATING_COLORS.pass}`}
            >
              <Text
                className="font-medium text-white text-xs"
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                Good
              </Text>
              {intervalLabels && (
                <Text className="text-white text-[10px]">{intervalLabels.good}</Text>
              )}
            </Pressable>
            <Pressable
              ref={easyButtonRef}
              onPress={() => rate(() => handleEasy())}
              className={`flex-1 items-center justify-center rounded-lg min-h-14 py-1 ${RATING_COLORS.easy}`}
            >
              <Text
                className="font-medium text-white text-xs"
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                Easy
              </Text>
              {intervalLabels && (
                <Text className="text-white text-[10px]">{intervalLabels.easy}</Text>
              )}
            </Pressable>
          </View>
        )}
        {sessionPhase === "studying" && !isFsrsReviewCard && (
          <View
            className="flex-row gap-3 mt-3"
            style={{ paddingHorizontal: 16 + CARD_PEEK + CARD_GAP }}
          >
            <Pressable
              ref={failButtonRef}
              onPress={() => rate(() => handleFail())}
              accessibilityLabel={ratingName("Fail", isFsrsMode && intervalLabels?.again)}
              className={`flex-1 items-center justify-center rounded-lg min-h-14 py-1 ${RATING_COLORS.fail} ${preSelectedRating === "fail" ? "border-2 border-red-300" : ""}`}
            >
              <Text className="font-medium text-white">
                {preSelectedRating === "fail" ? "Fail \u21B5" : "Fail"}
              </Text>
              {isFsrsMode && intervalLabels && (
                <Text className="text-white text-[10px]">{intervalLabels.again}</Text>
              )}
            </Pressable>
            <Pressable
              ref={passButtonRef}
              onPressIn={handlePassPressIn}
              onPressOut={handlePassPressOut}
              onPress={handlePassPress}
              accessibilityLabel={
                longPressActive
                  ? ratingName("Easy", isFsrsMode && intervalLabels?.easy)
                  : ratingName("Pass", isFsrsMode && intervalLabels?.good)
              }
              className={`flex-1 items-center justify-center rounded-lg min-h-14 py-1 ${longPressActive ? RATING_COLORS.held : RATING_COLORS.pass} ${preSelectedRating === "pass" ? "border-2 border-green-300" : ""}`}
            >
              <Text className="font-medium text-white">
                {longPressActive ? "Easy!" : preSelectedRating === "pass" ? "Pass \u21B5" : "Pass"}
              </Text>
              {isFsrsMode && intervalLabels && (
                <Text className="text-white text-[10px]">
                  {longPressActive ? intervalLabels.easy : intervalLabels.good}
                </Text>
              )}
            </Pressable>
          </View>
        )}
      </KeyboardAvoidingView>

      {/* Desktop navigation buttons */}
      {Platform.OS === "web" && (
        <View className="flex-row justify-center items-center gap-4 mt-2">
          <Pressable
            onPress={() => hasPrev && moveCursor(cursor - 1)}
            disabled={!hasPrev}
            style={{ opacity: hasPrev ? 1 : 0.3 }}
            className="p-2"
            accessibilityLabel="Previous card"
          >
            <ChevronLeft size={24} className="text-foreground" />
          </Pressable>
          <Pressable
            onPress={() => hasNext && moveCursor(cursor + 1)}
            disabled={!hasNext}
            style={{ opacity: hasNext ? 1 : 0.3 }}
            className="p-2"
            accessibilityLabel="Next card"
          >
            <ChevronRight size={24} className="text-foreground" />
          </Pressable>
        </View>
      )}

      {/* Web/Android action sheet menu */}
      <Modal
        key={menuKey}
        visible={menuVisible}
        transparent
        animationType="none"
        onRequestClose={() => setMenuVisible(false)}
        aria-label="Study menu"
      >
        <View className="flex-1 justify-end">
          <View
            className="z-10 mx-4 mb-8 rounded-2xl border border-border bg-background overflow-hidden"
            style={
              Platform.OS === "web" || isTablet
                ? { maxWidth: COLUMN_WIDTHS.form, width: "100%", alignSelf: "center" }
                : undefined
            }
          >
            <Pressable
              onPress={() => leaveMenu(() => setSettingsVisible(true))}
              className="items-center py-4 border-b border-border"
            >
              <Text className="text-base text-foreground">Options</Text>
            </Pressable>
            <Pressable
              onPress={() => leaveMenu(() => setStatsVisible(true))}
              className="items-center py-4 border-b border-border"
            >
              <Text className="text-base text-foreground">Statistics</Text>
            </Pressable>
            <Pressable onPress={() => setMenuVisible(false)} className="items-center py-4">
              <Text className="text-base text-muted-foreground">Cancel</Text>
            </Pressable>
          </View>
          <DialogBackground className="bg-black/50" onPress={() => setMenuVisible(false)} />
        </View>
      </Modal>

      {/* Confused words modal */}
      <Dialog
        visible={confusedWordsVisible}
        onClose={() => setConfusedWordsVisible(false)}
        title="Similar words in your list"
        actions={
          <Button
            variant="outline"
            label="Dismiss"
            onPress={() => setConfusedWordsVisible(false)}
          />
        }
      >
        <Text className="text-sm text-muted-foreground mb-4">
          You might be confusing these words. "Add to review" rates the other word as failed, so
          that it comes back soon.
        </Text>
        <View className="mb-2 gap-4">
          {confusedFailedEntry &&
            confusedResults.map((result, ri) => {
              const failedKanji = spellingOf(confusedFailedEntry).text;
              const confusedKanji = spellingOf(result.entry).text;
              const matchPositions = new Set(result.matches.map((m) => m.position));

              return (
                <View key={ri}>
                  {/* Side-by-side comparison */}
                  <View className="flex-row items-center justify-center gap-4 mb-2">
                    {/* Failed word */}
                    <View className="items-center flex-1">
                      <View className="flex-row">
                        {[...failedKanji].map((ch, ci) => (
                          <Text
                            key={ci}
                            className={`text-2xl font-bold ${matchPositions.has(ci) ? "text-destructive" : "text-foreground"}`}
                          >
                            {ch}
                          </Text>
                        ))}
                      </View>
                      <Text className="text-xs text-muted-foreground mt-1">
                        {getTargetReading(confusedFailedEntry)}
                      </Text>
                      <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                        {getFaceText(confusedFailedEntry, "english")}
                      </Text>
                    </View>

                    <Text className="text-muted-foreground">vs</Text>

                    {/* Confused word */}
                    <View className="items-center flex-1">
                      <View className="flex-row">
                        {[...confusedKanji].map((ch, ci) => (
                          <Text
                            key={ci}
                            className={`text-2xl font-bold ${matchPositions.has(ci) ? "text-orange-700 dark:text-orange-500" : "text-foreground"}`}
                          >
                            {ch}
                          </Text>
                        ))}
                      </View>
                      <Text className="text-xs text-muted-foreground mt-1">
                        {getTargetReading(result.entry as DictEntry)}
                      </Text>
                      <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                        {getFaceText(result.entry as DictEntry, "english")}
                      </Text>
                    </View>
                  </View>

                  {/* Match details */}
                  <View className="flex-row flex-wrap justify-center gap-2 mb-2">
                    {result.matches.map((m, mi) => (
                      <View key={mi} className="flex-row items-center bg-muted rounded px-2 py-1">
                        <Text className="text-sm text-destructive font-bold">{m.failedKanji}</Text>
                        <Text className="text-xs text-muted-foreground mx-1">{"\u2248"}</Text>
                        <Text className="text-sm text-orange-700 dark:text-orange-500 font-bold">
                          {m.candidateKanji}
                        </Text>
                      </View>
                    ))}
                  </View>

                  <Button
                    variant="outline"
                    label="Add to review"
                    onPress={() => {
                      handleAddConfusedToReview(result);
                      setConfusedResults((prev) => prev.filter((_, i) => i !== ri));
                      if (confusedResults.length <= 1) setConfusedWordsVisible(false);
                    }}
                  />
                </View>
              );
            })}
        </View>
      </Dialog>

      <FlashcardSettingsModal
        visible={settingsVisible}
        onClose={(requiresReload) => {
          setSettingsVisible(false);
          if (requiresReload) reloadQueue();
        }}
        onDismiss={() => {
          if (areOptionsSavedRef.current) cursorCardRef.current?.putCursorInField();
        }}
        listId={listId!}
        list={list}
        onSaved={(updates) => {
          areOptionsSavedRef.current = true;
          setLocalList((l) => l && { ...l, ...updates });
        }}
      />

      <StudyStatisticsModal
        visible={statsVisible}
        onClose={() => setStatsVisible(false)}
        listId={listId!}
        flashcardMode={sessionMode}
        onClearStatistics={() => {
          newAnsweredAtRef.current.clear();
          reloadQueue();
        }}
      />

      {/* Floating rating labels */}
      {floatingRatings.map((fr) => (
        <RatingFloat
          key={fr.key}
          label={fr.label}
          className={fr.className}
          screenX={fr.x}
          screenY={fr.y}
          onDone={() => setFloatingRatings((prev) => prev.filter((r) => r.key !== fr.key))}
        />
      ))}

      {/* Navigation overlay -- covers heavy UI before unmount to prevent frame drops */}
      <NavigatingOverlay visible={navigating} py="py-2" spacerHeight={40} />
    </CustomHeaderScreen>
  );
}

export default withBuiltInLists(StudyScreenShell, { param: "listId", hasHeader: false });
