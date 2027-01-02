import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  TextInput,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  useWindowDimensions,
  type NativeSyntheticEvent,
  type TextInputKeyPressEventData,
  type LayoutChangeEvent,
} from "react-native";
import { useLocalSearchParams, useRouter, useFocusEffect } from "expo-router";
import { useSafeGoBack } from "@/lib/navigation";
import { useContainerWidth, useSidePadding } from "@/lib/use-container-width";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GameTally } from "@/components/GameTally";
import {
  CustomHeaderScreen,
  NavigatingOverlay,
  useWebBackdrop,
} from "@/components/CustomHeaderScreen";
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  withSequence,
  Easing,
} from "react-native-reanimated";
import { Pressable } from "@/components/ui/pressable";
import { SwitchRow } from "@/components/ui/switch-row";
import { AnnouncedText } from "@/components/ui/announced-text";
import { Text } from "@/components/ui/text";
import { announce } from "@/lib/announce";
import { announceAnswer } from "@/lib/announce-answer";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { withBuiltInLists } from "@/components/BuiltInLists";
import { GameSelectScreen } from "@/components/GameSelectScreen";
import { RomajiHint } from "@/components/RomajiHint";
import { measureInViewport } from "@/lib/viewport-position";
import { FloatingLabel } from "@/components/FloatingLabel";
import { letterClass } from "@/components/typing-colors";
import { X, Settings } from "@/lib/icons";
import { useDatabase } from "@/db/provider";
import { countOf, describeKnown } from "@/lib/describe-count";
import { useUserDb } from "@/db/user-provider";
import { getUserDrizzle } from "@/db/drizzle";
import { keepKnownIds } from "@/db/known-ids";
import { getEntries } from "@/db/search";
import { readOtherReadings } from "@/db/same-spelling";
import {
  confirmRomaji,
  getTargetReading,
  toHira,
  getDisplayText,
  getEnglishGloss,
  getAcceptedReadings,
  getKanjiColor,
  isReadingCompleteFor,
  type CharStatus,
} from "@/lib/typing-utils";
import {
  ANSWER_PAUSE_MS,
  evaluateTypingInput,
  type TypingInputEvaluation,
} from "@/lib/typing-core";
import { useAtom, useAtomValue } from "jotai";
import {
  dayResetHourAtom,
  typingFuriganaModeAtom,
  typingShowPitchAtom,
  typingPlayAudioAtom,
  typingWordFilterAtom,
  type FuriganaMode,
} from "@/stores/settings";
import { PitchAccent, splitMorae } from "@/components/PitchAccent";
import { playEntryAudio } from "@/lib/audio";
import { usePrepareRecordings } from "@/hooks/usePrepareRecordings";
import {
  deleteSessionAnswer,
  logPracticeEvent,
  recordConfusion,
  takeBackConfusion,
  type RecordedConfusion,
} from "@/lib/practice-logger";
import { beginGameSession, countAnswer, type GameSession } from "@/lib/game-session";
import { findReadingConfusion, findMeaningConfusion } from "@/lib/confused-words";
import { answerTime, type GameClock } from "@/lib/game-clock";
import { useGameClock } from "@/hooks/useGameClock";
import { useStoreGameSession } from "@/hooks/useStoreGameSession";
import { useAnswerPause } from "@/hooks/useAnswerPause";
import { useWordFilter } from "@/hooks/useWordFilter";
import { useSync } from "@/db/sync-provider";
import { useAuth } from "@/lib/auth";
import type { DictEntry } from "@/db/types";

// ─── Layout estimation constants ───

const ROW_HEIGHT = 80;
const AVG_WORD_WIDTH = 110;
const HEADER_HEIGHT = 52;
const PROGRESS_HEIGHT = 32;
const INPUT_HEIGHT = 80;

// ─── Types ───

type Phase = "select" | "playing" | "done";
interface WordState {
  entry: DictEntry;
  completed: boolean;
  correct: boolean;
  assisted: boolean;
  /** Its reading was on the page before it was typed. */
  readingSeen: boolean;
  /** How other words with its spelling are read: neither right nor wrong. */
  otherReadings: string[];
}

interface TypingGameSnapshot {
  phase: Phase;
  settingsOpen: boolean;
  autoFuriganaRevealed: boolean;
  words: WordState[];
  currentWordIndex: number;
  typedRomaji: string;
  startTime: number;
  endTime: number;
  completedTotal: number;
  totalWordCount: number;
  correctCount: number;
  assistedCount: number;
  incorrectCount: number;
  shuffledQueue: number[];
  answers: string[];
  wordStartTime: number;
  session: GameSession | null;
  clock: GameClock;
  missingCount: number;
  sessionDirty: boolean;
}

const describeOther = (reading: string, entry: DictEntry) =>
  `${getDisplayText(entry)} is also read ${reading}, but as another word. Type how this one is read.`;

/** The reading of another word that the input has in front, unless it leads to this word's own. */
function passedReading(converted: string, { entry, otherReadings }: WordState) {
  const begins = (text: string, start: string) => toHira(text).startsWith(toHira(start));
  return otherReadings.find(
    (other) =>
      begins(converted, other) && !getAcceptedReadings(entry).some((own) => begins(own, other)),
  );
}

/** A word in kana shows no more with its reading above it. */
const hasReadingBeside = (entry: DictEntry) => getDisplayText(entry) !== getTargetReading(entry);

const activeTypingGames = new Map<string, TypingGameSnapshot>();

// ─── WordBlock Component ───

interface FloatingCoin {
  key: number;
  gloss: string;
  screenX: number;
  screenY: number;
}

function WordBlock({
  word,
  isCurrent,
  typed,
  furiganaMode,
  autoRevealed,
  pitchVisible,
  onLayout,
  onCoinSpawn,
}: {
  word: WordState;
  isCurrent: boolean;
  /** What was typed of it so far, if it is the one to type. */
  typed: TypingInputEvaluation | null;
  furiganaMode: FuriganaMode;
  autoRevealed: boolean;
  pitchVisible: boolean;
  onLayout?: (event: LayoutChangeEvent) => void;
  onCoinSpawn?: (coin: FloatingCoin) => void;
}) {
  const router = useRouter();
  const blockRef = useRef<View>(null);
  const { entry, completed, correct } = word;
  const previousCompleted = useRef(completed);
  const displayText = getDisplayText(entry);
  // Another reading than the first is shown once the player types it
  const targetReading = typed && !completed ? typed.reading : getTargetReading(entry);

  // Furigana always shows on completion; otherwise depends on mode
  const showFurigana =
    completed || furiganaMode === "on" || (furiganaMode === "auto" && isCurrent && autoRevealed);

  // Pitch accent only renders alongside furigana
  const pitch =
    pitchVisible && showFurigana
      ? entry.pitchAccents.find((pa) => pa.reading === targetReading)
      : undefined;

  // For reserving placeholder height when furigana is hidden
  const pitchForReserve = pitchVisible
    ? entry.pitchAccents.find((pa) => pa.reading === getTargetReading(entry))
    : undefined;

  const targetChars = [...targetReading];
  const displayChars = [...displayText];

  let charStatuses: CharStatus[] = [];
  if (completed && correct) {
    charStatuses = targetChars.map(() => "correct" as CharStatus);
  } else if (completed) {
    charStatuses = targetChars.map(() => "wrong" as CharStatus);
  } else if (typed) {
    charStatuses = typed.statuses;
  } else {
    charStatuses = targetChars.map(() => "untyped" as CharStatus);
  }

  const completedColor = letterClass(correct ? "correct" : "wrong");

  // Build mora → char offset mapping for pitch+furigana integration
  const morae = pitch ? splitMorae(targetReading) : [];
  const moraCharOffsets: number[] = [];
  if (pitch) {
    let offset = 0;
    for (const mora of morae) {
      moraCharOffsets.push(offset);
      offset += mora.length;
    }
  }

  // Render each mora's characters with typing-feedback colors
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

  // Measure position and spawn floating coin when word completes
  useEffect(() => {
    const wasCompleted = previousCompleted.current;
    previousCompleted.current = completed;

    if (!completed) {
      return;
    }

    if (!wasCompleted && onCoinSpawn) {
      measureInViewport(blockRef.current, (x, y, w) => {
        onCoinSpawn({
          key: entry.id,
          gloss: getEnglishGloss(entry),
          screenX: x + w / 2,
          screenY: y,
        });
      });
    }
  }, [completed, entry, onCoinSpawn]);

  return (
    <Pressable
      ref={blockRef}
      className="items-center mx-2 mb-3"
      style={{ opacity: completed ? 0.4 : isCurrent ? 1 : 0.5 }}
      onLayout={onLayout}
      onPress={() => router.push(`/lists/word/${entry.id}`)}
      // The reading is there unseen as well, and is what is asked for.
      accessibilityLabel={
        showFurigana && targetReading !== displayText
          ? `${displayText}, ${targetReading}`
          : displayText
      }
    >
      {/* Furigana: pitch accent with colored text, plain colored text, or invisible placeholder */}
      {showFurigana && pitch ? (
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
      ) : showFurigana ? (
        <View className="flex-row">
          {targetChars.map((char, i) => (
            <Text key={i} className={`text-base ${letterClass(charStatuses[i])}`}>
              {char}
            </Text>
          ))}
        </View>
      ) : pitchForReserve ? (
        <View style={{ opacity: 0 }} pointerEvents="none">
          <PitchAccent accent={pitchForReserve} />
        </View>
      ) : (
        <Text className="text-base text-transparent">{getTargetReading(entry)}</Text>
      )}

      {/* Display text — with glow on correct completion */}
      <View>
        {completed && correct && <GlowOverlay />}
        {isCurrent && !completed ? (
          <View className="flex-row">
            {displayChars.map((char, i) => {
              const color = getKanjiColor(displayChars, charStatuses, targetChars.length, i);
              const colorClass = letterClass(color, "text-foreground");
              return (
                <Text key={i} className={`text-2xl font-bold ${colorClass}`}>
                  {char}
                </Text>
              );
            })}
          </View>
        ) : (
          <Text
            className={`text-2xl font-bold ${completed ? completedColor : "text-muted-foreground"}`}
          >
            {displayText}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

// ─── Glow Overlay (correct completion) ───

function GlowOverlay() {
  const opacity = useSharedValue(0);

  useEffect(() => {
    opacity.value = withSequence(withTiming(1, { duration: 80 }), withTiming(0, { duration: 500 }));
  }, [opacity]);

  const style = useAnimatedStyle(() => ({ opacity: opacity.value }));

  return (
    <Animated.View
      style={[
        {
          position: "absolute" as const,
          top: -20,
          left: -24,
          right: -24,
          bottom: -20,
        },
        {
          background:
            "radial-gradient(circle, rgba(34,197,94,0.5) 0%, rgba(34,197,94,0.15) 40%, transparent 70%)",
        } as any,
        style,
      ]}
      pointerEvents="none"
    />
  );
}

// ─── Main Screen ───

function TypingGameScreen() {
  const side = useSidePadding("form", "px-6");
  const { listId } = useLocalSearchParams<{ listId: string }>();
  // The built-in lists have the same id for everyone, and a game is one account's.
  const { userId } = useAuth();
  const gameKey = typeof listId === "string" ? `${userId}:${listId}` : "";
  const initialSnapshot = gameKey ? activeTypingGames.get(gameKey) : undefined;
  const goBack = useSafeGoBack("/lists");
  const insets = useSafeAreaInsets();
  const { height: screenHeight } = useWindowDimensions();
  const containerWidth = useContainerWidth();
  const { webBgStyle } = useWebBackdrop();
  const userDb = useUserDb();
  const drizzleDb = useMemo(() => (userDb ? getUserDrizzle(userDb) : null), [userDb]);
  const { dictDb, recordings } = useDatabase();
  const { markDirty } = useSync();
  const sessionDirtyRef = useRef(initialSnapshot?.sessionDirty ?? false);

  const [navigating, setNavigating] = useState(false);
  const [phase, setPhase] = useState<Phase>(() => initialSnapshot?.phase ?? "select");
  const dayResetHour = useAtomValue(dayResetHourAtom);
  const [furiganaMode, setFuriganaMode] = useAtom(typingFuriganaModeAtom);
  const [showPitchOpt, setShowPitchOpt] = useAtom(typingShowPitchAtom);
  const [playAudioOpt, setPlayAudioOpt] = useAtom(typingPlayAudioAtom);
  const [settingsOpen, setSettingsOpen] = useState(() => initialSnapshot?.settingsOpen ?? false);
  const [autoFuriganaRevealed, setAutoFuriganaRevealed] = useState(
    () => initialSnapshot?.autoFuriganaRevealed ?? false,
  );
  const [words, setWords] = useState<WordState[]>(() => initialSnapshot?.words ?? []);
  const [currentWordIndex, setCurrentWordIndex] = useState(
    () => initialSnapshot?.currentWordIndex ?? 0,
  );
  usePrepareRecordings(playAudioOpt, [
    words[currentWordIndex]?.entry.id,
    words[currentWordIndex + 1]?.entry.id,
  ]);
  const [typedRomaji, setTypedRomaji] = useState(() => initialSnapshot?.typedRomaji ?? "");
  const [startTime, setStartTime] = useState(() => initialSnapshot?.startTime ?? 0);
  const [endTime, setEndTime] = useState(() => initialSnapshot?.endTime ?? 0);
  const [completedTotal, setCompletedTotal] = useState(() => initialSnapshot?.completedTotal ?? 0);
  const [totalWordCount, setTotalWordCount] = useState(() => initialSnapshot?.totalWordCount ?? 0);
  const [correctCount, setCorrectCount] = useState(() => initialSnapshot?.correctCount ?? 0);
  const [assistedCount, setAssistedCount] = useState(() => initialSnapshot?.assistedCount ?? 0);
  const [incorrectCount, setIncorrectCount] = useState(() => initialSnapshot?.incorrectCount ?? 0);

  // Word filter (SRS-based counts + filtering)
  const wordFilter = useWordFilter(listId);
  const [selectedFilter, setSelectedFilter] = useAtom(typingWordFilterAtom);

  // Full shuffled queue (entry IDs) — batches are pulled from front
  const shuffledQueue = useRef<number[]>(initialSnapshot?.shuffledQueue ?? []);

  // Per-word romaji answers for backspace-to-previous (reset each batch)
  const answers = useRef<string[]>(initialSnapshot?.answers ?? []);
  /** What each word of the page was mixed up with, for going back to it. */
  const confusions = useRef<Promise<RecordedConfusion | null>[][]>([]);
  /** The input, while it is a whole reading that could still go on. */
  const [waitingFor, setWaitingFor] = useState<string | null>(null);
  /** The reading of another word that was typed last. */
  const [otherTold, setOtherTold] = useState<string | null>(null);
  /** Until then what is typed was meant for the next word. Goes on while the player does. */
  const deafUntil = useRef(0);
  /** Until then Backspace is for letters that the game took away, not for the word before. */
  const takingBackUntil = useRef(0);
  const takenByPauseAt = useRef(0);
  /** Typed after a word was done, so it is the next one's. */
  const carriedOver = useRef("");
  const inputRef = useRef<TextInput>(null);
  const scrollRef = useRef<ScrollView>(null);
  const gameRef = useRef<View>(null);
  const wordYPositions = useRef<Map<number, number>>(new Map());
  const scrollOffset = useRef(0);
  const scrollViewHeight = useRef(0);
  const wordStartTime = useRef(initialSnapshot?.wordStartTime ?? 0);
  const sessionRef = useRef(initialSnapshot?.session ?? null);
  const clock = useGameClock(initialSnapshot?.clock);
  /** Words of the list that the dictionary lacks. */
  const [missingCount, setMissingCount] = useState(() => initialSnapshot?.missingCount ?? 0);
  const [notice, setNotice] = useState<string | null>(null);

  // Floating coins rendered outside ScrollView to avoid clipping
  const [floatingCoins, setFloatingCoins] = useState<FloatingCoin[]>([]);
  const coinKeyRef = useRef(0);
  const spawnCoin = useCallback((coin: FloatingCoin) => {
    const key = ++coinKeyRef.current;
    setFloatingCoins((prev) => [...prev, { ...coin, key }]);
  }, []);
  const removeCoin = useCallback((key: number) => {
    setFloatingCoins((prev) => prev.filter((c) => c.key !== key));
  }, []);

  const clearSavedGame = useCallback(() => {
    if (gameKey) activeTypingGames.delete(gameKey);
  }, [gameKey]);

  // Before the game is saved below, with this time. That of a saved one goes on.
  const timedIndex = useRef(initialSnapshot?.currentWordIndex ?? -1);
  useEffect(() => {
    if (timedIndex.current === currentWordIndex) return;
    timedIndex.current = currentWordIndex;
    wordStartTime.current = clock.now();
  }, [currentWordIndex, clock]);

  useEffect(() => {
    if (!gameKey || navigating) return;

    if (phase !== "playing") {
      activeTypingGames.delete(gameKey);
      return;
    }

    activeTypingGames.set(gameKey, {
      phase,
      settingsOpen,
      autoFuriganaRevealed,
      words,
      currentWordIndex,
      typedRomaji,
      startTime,
      endTime,
      completedTotal,
      totalWordCount,
      correctCount,
      assistedCount,
      incorrectCount,
      shuffledQueue: [...shuffledQueue.current],
      answers: [...answers.current],
      wordStartTime: wordStartTime.current,
      session: sessionRef.current,
      clock,
      missingCount,
      sessionDirty: sessionDirtyRef.current,
    });
  }, [
    gameKey,
    navigating,
    phase,
    settingsOpen,
    autoFuriganaRevealed,
    words,
    currentWordIndex,
    typedRomaji,
    startTime,
    endTime,
    completedTotal,
    totalWordCount,
    correctCount,
    assistedCount,
    incorrectCount,
    clock,
    missingCount,
  ]);

  const storeSession = useStoreGameSession(sessionRef, {
    listId,
    practiceMode: "typing_game",
    isDone: phase === "done",
    playedMs: () => (phase === "done" ? endTime : clock.now()) - startTime,
    isKept: true,
  });

  // Also if the setting is changed before the word is typed.
  useEffect(() => {
    if (phase !== "playing" || furiganaMode !== "on") return;
    setWords((prev) =>
      prev.every((w) => w.completed || w.readingSeen || !hasReadingBeside(w.entry))
        ? prev
        : prev.map((w) => (w.completed ? w : { ...w, readingSeen: hasReadingBeside(w.entry) })),
    );
  }, [phase, furiganaMode, words]);

  // ─── Dynamic batch size from screen dimensions ───

  const batchSize = (() => {
    const availableHeight =
      screenHeight - insets.top - HEADER_HEIGHT - PROGRESS_HEIGHT - INPUT_HEIGHT - insets.bottom;
    const availableWidth = containerWidth - 32;
    const rows = Math.max(1, Math.floor(availableHeight / ROW_HEIGHT));
    const wordsPerRow = Math.max(1, Math.floor(availableWidth / AVG_WORD_WIDTH));
    return Math.max(4, rows * wordsPerRow);
  })();

  // ─── Keep input focused during gameplay (web) ───

  useEffect(() => {
    if (phase !== "playing") return;
    const node = gameRef.current as unknown as HTMLElement | null;
    if (!node?.addEventListener) return;
    const handler = (e: Event) => {
      if ((e.target as HTMLElement)?.tagName !== "INPUT") {
        e.preventDefault();
      }
    };
    node.addEventListener("mousedown", handler);
    return () => node.removeEventListener("mousedown", handler);
  }, [phase]);

  // ─── Refocus input when returning from word detail ───

  useFocusEffect(
    useCallback(() => {
      if (phase === "playing") {
        setTimeout(() => inputRef.current?.focus(), 100);
      }
    }, [phase]),
  );

  // ─── Auto-scroll to current word (only when it's near/below the bottom) ───

  useEffect(() => {
    if (phase !== "playing") return;
    const y = wordYPositions.current.get(currentWordIndex);
    if (y == null || scrollViewHeight.current === 0) return;
    const wordScrollY = y + 12; // account for contentContainer paddingTop
    const bottomEdge = scrollOffset.current + scrollViewHeight.current;
    // Only scroll if the word is within one row height of the bottom edge or below it
    if (wordScrollY + ROW_HEIGHT > bottomEdge) {
      scrollRef.current?.scrollTo({ y: Math.max(0, wordScrollY - 8), animated: true });
    }
  }, [currentWordIndex, phase]);

  // ─── Start Game ───

  async function loadBatch(ids: number[]): Promise<WordState[]> {
    if (!dictDb || ids.length === 0) return [];
    const entries = await getEntries(dictDb, ids);
    const listIds = wordFilter.getFilteredEntryIds("all");
    const others = await readOtherReadings(dictDb, entries, listIds).catch((err) => {
      // The words can be asked without: another reading then counts as wrong.
      console.warn("could not read the words that are spelled the same:", err);
      return new Map<number, string[]>();
    });
    const entryMap = new Map(entries.map((e) => [e.id, e]));
    return ids
      .map((id) => entryMap.get(id))
      .filter((e): e is DictEntry => e !== undefined)
      .map((entry) => ({
        ...{ entry, completed: false, correct: false, assisted: false, readingSeen: false },
        otherReadings: others.get(entry.id) ?? [],
      }));
  }

  // Batches can come back short, or empty, when a list holds an id the
  // dictionary no longer has. An empty batch leaves the game with no word to
  // type and no way to advance, so skip past it.
  // The caller takes the words from the queue when it shows them.
  async function readNonEmptyBatch(queue: number[]) {
    for (let next = 0; next < queue.length; next += batchSize) {
      const batch = await loadBatch(queue.slice(next, next + batchSize));
      if (batch.length > 0) return { batch, queue: queue.slice(next + batchSize) };
    }
    return { batch: [], queue: [] };
  }

  function finishSession(total: number) {
    setCompletedTotal(total);
    setEndTime(clock.now());
    setPhase("done");
  }

  async function startGame() {
    if (!dictDb || !listId) return;

    const listed = wordFilter.getFilteredEntryIds(selectedFilter);
    const entryIds = await keepKnownIds(dictDb, listed);
    setNotice(entryIds.length === 0 ? describeKnown(0) : null);
    setMissingCount(listed.length - entryIds.length);

    // Shuffle
    for (let i = entryIds.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [entryIds[i], entryIds[j]] = [entryIds[j], entryIds[i]];
    }

    setTotalWordCount(entryIds.length);
    setCompletedTotal(0);
    setCorrectCount(0);
    setAssistedCount(0);
    setIncorrectCount(0);
    const { batch, queue } = await readNonEmptyBatch(entryIds);
    if (batch.length === 0) return;
    shuffledQueue.current = queue;
    answers.current = new Array(batch.length).fill("");
    setWords(batch);
    setCurrentWordIndex(0);
    setTypedRomaji("");
    setStartTime(clock.now());
    sessionRef.current = beginGameSession();
    // The first word keeps index 0, so the effect that times a word does not run.
    wordStartTime.current = clock.now();
    setEndTime(0);
    setPhase("playing");

    setTimeout(() => inputRef.current?.focus(), 200);
  }

  async function advanceToNextBatch(prevCompleted: number, left: () => boolean) {
    wordYPositions.current.clear();
    scrollRef.current?.scrollTo({ y: 0, animated: false });

    const { batch, queue } = await readNonEmptyBatch(shuffledQueue.current);
    if (left()) return;
    shuffledQueue.current = queue;
    if (batch.length === 0) {
      finishSession(prevCompleted);
      return;
    }
    answers.current = new Array(batch.length).fill("");
    setWords(batch);
    setCurrentWordIndex(0);
    setTypedRomaji("");
    setCompletedTotal(prevCompleted);

    setTimeout(() => inputRef.current?.focus(), 100);
  }

  // ─── Advance to next word (or next batch / done) ───

  /** The last word of a page stays current until the next page is up. */
  const isAnswered = words[currentWordIndex]?.completed ?? true;

  function advanceWord(raw: string, isCorrect: boolean, rest = "", waited = 0) {
    if (isAnswered) return;
    const { entry: currentEntry, readingSeen } = words[currentWordIndex];
    const wasAssisted = autoFuriganaRevealed || (isCorrect && readingSeen);
    answers.current[currentWordIndex] = raw;
    const recording: Promise<RecordedConfusion | null>[] = [];
    confusions.current[currentWordIndex] = recording;

    if (isCorrect && !wasAssisted) {
      setCorrectCount((c) => c + 1);
    } else if (isCorrect && wasAssisted) {
      setAssistedCount((c) => c + 1);
    } else {
      setIncorrectCount((c) => c + 1);
    }

    const session = sessionRef.current;
    if (session) countAnswer(session, { correct: isCorrect, assisted: wasAssisted });

    // Log practice event
    const responseMs = answerTime(clock.now() - wordStartTime.current, waited);
    announceAnswer(isCorrect, getTargetReading(currentEntry));
    const converted = confirmRomaji(raw);
    if (userDb && listId) {
      if (!sessionDirtyRef.current) {
        sessionDirtyRef.current = true;
        markDirty();
      }
      logPracticeEvent(drizzleDb!, {
        entryId: currentEntry.id,
        listId,
        practiceMode: "typing_game",
        resetHour: dayResetHour,
        correct: isCorrect,
        assisted: wasAssisted,
        responseMs,
        typedAnswer: converted,
        sessionId: session?.id,
      }).catch(() => {});

      // Reading-based confusion detection on incorrect answers
      if (!isCorrect && converted.length >= 2 && dictDb) {
        const reading = findReadingConfusion(
          currentEntry.id,
          converted,
          wordFilter.getFilteredEntryIds("all"),
          (ids) => getEntries(dictDb, ids),
        )
          .then((confused) =>
            confused
              ? recordConfusion(
                  drizzleDb!,
                  { entryId: currentEntry.id },
                  { entryId: confused.id },
                  "reading",
                  dayResetHour,
                  listId,
                  "typing_game",
                )
              : null,
          )
          .catch(() => null);
        recording.push(reading);
      }

      // Meaning-based confusion detection on incorrect answers
      if (!isCorrect) {
        const candidates = words.map((w) => w.entry);
        const meaningResults = findMeaningConfusion(currentEntry, candidates);
        for (const mr of meaningResults) {
          recording.push(
            recordConfusion(
              drizzleDb!,
              { entryId: currentEntry.id },
              { entryId: mr.entry.id },
              "meaning",
              dayResetHour,
              listId,
              "typing_game",
            ).catch(() => null),
          );
        }
      }
      Promise.all(recording).then((records) => records.some(Boolean) && markDirty());
    }

    // Reset state before advancing so the next word doesn't flash
    setAutoFuriganaRevealed(false);
    setOtherTold(null);
    setWaitingFor(null);

    // Play audio for the completed word
    if (playAudioOpt && recordings) {
      playEntryAudio(recordings, words[currentWordIndex].entry.id);
    }

    const newCompletedTotal = completedTotal + currentWordIndex + 1;
    const nextIndex = currentWordIndex + 1;
    const isBatchEnd = nextIndex >= words.length;

    setWords((prev) =>
      prev.map((w, i) =>
        i === currentWordIndex
          ? { ...w, completed: true, correct: isCorrect, assisted: wasAssisted }
          : w,
      ),
    );

    if (isBatchEnd) {
      if (shuffledQueue.current.length === 0) finishSession(newCompletedTotal);
    } else {
      carriedOver.current = rest;
      setCurrentWordIndex(nextIndex);
    }

    setTypedRomaji("");
    setTimeout(() => inputRef.current?.focus(), 50);
  }

  // ─── Next page ───

  // An effect, so that a page that was left right after its last word goes on when reopened.
  const isPageDone = phase === "playing" && words.length > 0 && isAnswered;
  const hasDictionary = dictDb != null;
  const nextPage = useRef<(left: () => boolean) => void>(() => {});
  useEffect(() => {
    nextPage.current = (left) => advanceToNextBatch(completedTotal + words.length, left);
  });
  useEffect(() => {
    if (!isPageDone || !hasDictionary) return;
    let hasLeft = false;
    const timer = setTimeout(() => nextPage.current(() => hasLeft), 1500);
    return () => {
      hasLeft = true;
      clearTimeout(timer);
    };
  }, [isPageDone, hasDictionary]);

  // ─── Handle Typing ───

  function evaluate(raw: string) {
    const { entry, otherReadings } = words[currentWordIndex];
    return evaluateTypingInput({
      raw,
      target: getTargetReading(entry),
      acceptedReadings: getAcceptedReadings(entry),
      // Kana come from a flick keyboard, where romaji would be under way as letters.
      isKanaInput: /[\u3040-\u30ff]$/.test(raw),
      twinReadings: otherReadings,
    });
  }

  /** Is no answer: the word goes on being asked, and nothing is stored. */
  function tellOther(typed: string) {
    const { entry, otherReadings } = words[currentWordIndex];
    // As the dictionary has it: kin is きん, and れい may be レイ.
    const reading = otherReadings.find((other) => isReadingCompleteFor(typed, [other])) ?? typed;
    setTypedRomaji("");
    setWaitingFor(null);
    takingBackUntil.current = Date.now() + ANSWER_PAUSE_MS;
    setOtherTold(reading);
    announce(describeOther(reading, entry));
  }

  /** Takes a whole reading, of the word or of another, that could go on. False if there is none. */
  function takeWaitingAnswer(waited = 0): boolean {
    if (phase !== "playing" || isAnswered) return false;
    const { waiting, answer, twin } = evaluate(typedRomaji);
    if (twin === "whole") {
      tellOther(confirmRomaji(typedRomaji));
      return true;
    }
    if (!waiting || !answer) return false;
    if (waited > 0) takenByPauseAt.current = Date.now();
    advanceWord(answer.raw, true, answer.rest, waited);
    return true;
  }
  useAnswerPause(waitingFor, takeWaitingAnswer);

  useEffect(() => {
    const rest = carriedOver.current;
    carriedOver.current = "";
    if (rest) handleInput(rest);
    // Only when a word was done and the next one came up
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentWordIndex]);

  function handleInput(raw: string) {
    if (phase !== "playing" || isAnswered) return;

    if (Date.now() < deafUntil.current) {
      deafUntil.current = Date.now() + ANSWER_PAUSE_MS;
      return;
    }
    setTypedRomaji(raw);

    const currentEntry = words[currentWordIndex].entry;
    const { converted, statuses, flickPending, isCorrect, waiting, answer, overrun, twin } =
      evaluate(raw);

    setOtherTold(null);
    setWaitingFor(waiting || twin === "whole" ? raw : null);

    // Typed on behind a whole one, as if it had been taken.
    const isLost = !twin && !isCorrect && !waiting && statuses.some((s) => s === "wrong");
    const passed = isLost && passedReading(converted, words[currentWordIndex]);
    if (passed) {
      deafUntil.current = Date.now() + ANSWER_PAUSE_MS;
      tellOther(passed);
      return;
    }

    // Auto-furigana: reveal on mistype (but not if flick-pending)
    if (furiganaMode === "auto" && !autoFuriganaRevealed) {
      if (statuses.some((s) => s === "wrong") && !flickPending) {
        setAutoFuriganaRevealed(true);
      }
    }

    if (isCorrect && answer) {
      advanceWord(answer.raw, true, answer.rest);
      return;
    }

    if (overrun) {
      advanceWord(raw, false);
      return;
    }

    // Diagnostic: log when input isn't matching so we can debug the rare stuck state
    if (__DEV__ && !flickPending && converted.length >= 3) {
      console.warn("[TypingGame] no match", {
        typed: converted,
        target: getTargetReading(currentEntry),
        display: getDisplayText(currentEntry),
        index: currentWordIndex,
        wordsLen: words.length,
        completed: words[currentWordIndex].completed,
      });
    }
  }

  // ─── Backspace on empty → go to previous word ───

  function handleKeyPress(e: NativeSyntheticEvent<TextInputKeyPressEventData>) {
    if (e.nativeEvent.key !== "Backspace") return;
    if (typedRomaji !== "" || currentWordIndex === 0) return;
    if (phase !== "playing" || isAnswered) return;
    const isTakingBack = Date.now() < takingBackUntil.current;
    if (otherTold || isTakingBack) {
      takingBackUntil.current = Date.now() + ANSWER_PAUSE_MS;
      if (!isTakingBack) setOtherTold(null);
      return;
    }

    const prevIndex = currentWordIndex - 1;
    const prevRomaji = answers.current[prevIndex] || "";

    // Decrement the counter for the previous word's result before undoing it
    const prevWord = words[prevIndex];
    if (prevWord.completed) {
      if (prevWord.correct && !prevWord.assisted) {
        setCorrectCount((c) => c - 1);
      } else if (prevWord.correct && prevWord.assisted) {
        setAssistedCount((c) => c - 1);
      } else {
        setIncorrectCount((c) => c - 1);
      }
      const session = sessionRef.current;
      if (session) countAnswer(session, prevWord, -1);
      if (drizzleDb && session) {
        deleteSessionAnswer(drizzleDb, session.id, prevWord.entry.id).catch(() => {});
        for (const recorded of confusions.current[prevIndex] ?? []) {
          recorded
            .then((record) => record && takeBackConfusion(drizzleDb, record).finally(markDirty))
            .catch((err) => console.warn("could not take back a confusion:", err));
        }
      }
    }

    // Unmark the previous word
    setWords((prev) =>
      prev.map((w, i) =>
        i === prevIndex ? { ...w, completed: false, correct: false, assisted: false } : w,
      ),
    );

    setAutoFuriganaRevealed(false);
    setCurrentWordIndex(prevIndex);
    setTypedRomaji(prevRomaji);
  }

  // ─── Stats ───

  const elapsedSeconds = endTime > 0 ? Math.max(0, endTime - startTime) / 1000 : 0;
  const wordsPerMinute =
    elapsedSeconds > 0 ? Math.round((completedTotal / elapsedSeconds) * 60) : 0;

  // ─── Render ───

  return (
    <CustomHeaderScreen
      ref={gameRef}
      onTouchStart={() => {
        if (phase === "playing") inputRef.current?.focus();
      }}
    >
      {/* Header */}
      <View className="flex-row items-center px-4 py-3 border-b border-border" style={webBgStyle}>
        <Pressable
          onPress={() => {
            clearSavedGame();
            storeSession();
            setNavigating(true);
            setTimeout(() => goBack(), 100);
          }}
          className="p-1 mr-3"
          accessibilityLabel="Close"
        >
          <X size={24} className="text-foreground" />
        </Pressable>
        <Text className="text-lg font-semibold text-foreground flex-1">Typing Game</Text>
        {phase === "playing" && (
          <Pressable
            onPress={() => setSettingsOpen((v) => !v)}
            className="p-1"
            accessibilityLabel="Settings"
            aria-expanded={settingsOpen}
          >
            <Settings size={20} className="text-foreground" />
          </Pressable>
        )}
      </View>

      {/* Settings dropdown */}
      {settingsOpen && (
        <>
          <Pressable
            style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 19 }}
            pressedBy="pointer"
            onPress={() => setSettingsOpen(false)}
          />
          <View
            className="absolute right-4 z-20 rounded-lg border border-border bg-background shadow-lg p-4 gap-4"
            style={{ top: insets.top + HEADER_HEIGHT }}
          >
            <View className="flex-row items-center justify-between gap-6">
              <Text className="text-sm text-foreground">Furigana</Text>
              <SegmentedControl
                options={[
                  { value: "off" as FuriganaMode, label: "Off" },
                  { value: "auto" as FuriganaMode, label: "Auto" },
                  { value: "on" as FuriganaMode, label: "On" },
                ]}
                label="Furigana"
                value={furiganaMode}
                onChange={setFuriganaMode}
              />
            </View>
            <SwitchRow
              label="Pitch accent"
              value={showPitchOpt}
              onValueChange={setShowPitchOpt}
              className="gap-6"
            />
            <SwitchRow
              label="Audio on complete"
              value={playAudioOpt}
              onValueChange={setPlayAudioOpt}
              className="gap-6"
            />
          </View>
        </>
      )}

      {phase === "select" && (
        <GameSelectScreen
          title="Typing Game"
          wordFilter={wordFilter}
          selectedFilter={selectedFilter}
          onFilterChange={(filter) => {
            setNotice(null);
            setSelectedFilter(filter);
          }}
          onStart={() => startGame()}
        >
          <View className="gap-3 mb-6">
            <View className="flex-row flex-wrap items-center justify-between gap-2">
              <Text className="text-base text-foreground">Furigana</Text>
              <SegmentedControl
                options={[
                  { value: "off" as FuriganaMode, label: "Off" },
                  { value: "auto" as FuriganaMode, label: "Auto" },
                  { value: "on" as FuriganaMode, label: "On" },
                ]}
                label="Furigana"
                value={furiganaMode}
                onChange={setFuriganaMode}
              />
            </View>
            <SwitchRow
              label="Show pitch accent"
              value={showPitchOpt}
              onValueChange={setShowPitchOpt}
              labelClassName="text-base"
            />
            <SwitchRow
              label="Audio on complete"
              value={playAudioOpt}
              onValueChange={setPlayAudioOpt}
              labelClassName="text-base"
            />
          </View>
          <RomajiHint />
          {notice && (
            <AnnouncedText className="text-sm text-destructive text-center mb-4">
              {notice}
            </AnnouncedText>
          )}
        </GameSelectScreen>
      )}

      {phase === "playing" && (
        <KeyboardAvoidingView
          className="flex-1"
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          keyboardVerticalOffset={insets.top + HEADER_HEIGHT}
        >
          {/* Progress */}
          <View className="flex-row items-center justify-between px-4 py-2">
            {correctCount + assistedCount + incorrectCount > 0 ? (
              <View className="flex-row items-center gap-1.5">
                <Text className="text-sm font-medium text-success">{correctCount}</Text>
                {assistedCount > 0 && (
                  <Text className="text-sm font-medium text-warning">+{assistedCount}</Text>
                )}
                <Text className="text-sm text-muted-foreground">
                  /{correctCount + assistedCount + incorrectCount}
                </Text>
              </View>
            ) : (
              <View />
            )}
            <Text className="text-sm text-muted-foreground">
              {completedTotal + currentWordIndex}/{totalWordCount}
            </Text>
          </View>

          {/* Word area - scrollable, tapping refocuses input */}
          <ScrollView
            ref={scrollRef}
            className="flex-1"
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12 }}
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets={false}
            contentInsetAdjustmentBehavior="never"
            onScroll={(e) => {
              scrollOffset.current = e.nativeEvent.contentOffset.y;
            }}
            scrollEventThrottle={16}
            onLayout={(e) => {
              scrollViewHeight.current = e.nativeEvent.layout.height;
            }}
          >
            <Pressable pressedBy="pointer" onPress={() => inputRef.current?.focus()}>
              <View className="flex-row flex-wrap items-end">
                {words.map((word, i) => (
                  <WordBlock
                    key={word.entry.id}
                    word={word}
                    isCurrent={i === currentWordIndex}
                    typed={i === currentWordIndex ? evaluate(typedRomaji) : null}
                    furiganaMode={furiganaMode}
                    autoRevealed={autoFuriganaRevealed}
                    pitchVisible={showPitchOpt}
                    onCoinSpawn={spawnCoin}
                    onLayout={(e) => {
                      wordYPositions.current.set(i, e.nativeEvent.layout.y);
                    }}
                  />
                ))}
              </View>
            </Pressable>
          </ScrollView>

          {/* Input bar */}
          <View
            className="border-t border-border bg-background px-4 py-3"
            style={{ paddingBottom: Math.max(insets.bottom, 12) }}
          >
            {otherTold && (
              <Text className="mb-2 text-center text-sm text-muted-foreground">
                {describeOther(otherTold, words[currentWordIndex].entry)}
              </Text>
            )}
            <TextInput
              ref={inputRef}
              className="h-12 rounded-lg border border-border bg-background px-4 text-foreground text-lg placeholder:text-muted-foreground"
              value={typedRomaji}
              onChangeText={handleInput}
              onKeyPress={handleKeyPress}
              blurOnSubmit={false}
              onSubmitEditing={() => {
                if (isAnswered || takeWaitingAnswer()) return;
                const isForLastWord =
                  typedRomaji === "" && Date.now() - takenByPauseAt.current < ANSWER_PAUSE_MS;
                if (isForLastWord) return;
                if (otherTold && typedRomaji === "") return setOtherTold(null);
                if (evaluate(typedRomaji).twin === "either")
                  return tellOther(confirmRomaji(typedRomaji));
                if (autoFuriganaRevealed) {
                  advanceWord(typedRomaji, false);
                } else {
                  setAutoFuriganaRevealed(true);
                }
              }}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              placeholder="Type romaji..."
              accessibilityLabel="Reading in romaji"
            />
          </View>
        </KeyboardAvoidingView>
      )}

      {/* Floating coins — rendered outside ScrollView to avoid clipping */}
      {floatingCoins.map((coin) => (
        <FloatingLabel
          key={coin.key}
          text={coin.gloss}
          screenX={coin.screenX}
          screenY={coin.screenY}
          onDone={() => removeCoin(coin.key)}
        />
      ))}

      {phase === "done" && (
        <View className="flex-1 justify-center" style={{ paddingHorizontal: side }}>
          <Text className="text-3xl font-bold text-foreground text-center mb-6">Done!</Text>

          <View className="items-center gap-2 mb-8">
            <Text className="text-lg text-muted-foreground">
              {countOf(completedTotal, "word")} in {Math.round(elapsedSeconds)}s
            </Text>
            <View className="flex-row items-baseline gap-1">
              <Text className="text-2xl font-semibold text-success">{correctCount}</Text>
              {assistedCount > 0 && (
                <Text className="text-2xl font-semibold text-warning">+{assistedCount}</Text>
              )}
              <Text className="text-2xl font-semibold text-muted-foreground">
                /{completedTotal}
              </Text>
            </View>
            <GameTally correct={correctCount} assisted={assistedCount} wrong={incorrectCount} />
            {missingCount > 0 && (
              <Text className="text-sm text-muted-foreground text-center">
                {countOf(missingCount, "more word")} of this list{" "}
                {missingCount === 1 ? "is" : "are"} not in the dictionary on this device.
              </Text>
            )}
            <Text className="text-2xl font-semibold text-primary">{wordsPerMinute} words/min</Text>
          </View>

          <View className="gap-3">
            <Button
              label="Play Again"
              onPress={() => {
                clearSavedGame();
                setPhase("select");
                setWords([]);
                setCurrentWordIndex(0);
                wordFilter.refresh();
              }}
            />
            <Button
              label="Return to List"
              variant="outline"
              onPress={() => {
                clearSavedGame();
                setNavigating(true);
                setTimeout(() => goBack(), 100);
              }}
            />
          </View>
        </View>
      )}
      <NavigatingOverlay visible={navigating} />
    </CustomHeaderScreen>
  );
}

export default withBuiltInLists(TypingGameScreen, { param: "listId", hasHeader: false });
