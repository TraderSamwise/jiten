import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, useWindowDimensions, AppState } from "react-native";
import { useLocalSearchParams, useFocusEffect } from "expo-router";
import { useSafeGoBack } from "@/lib/navigation";
import { useContainerWidth } from "@/lib/use-container-width";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  CustomHeaderScreen,
  NavigatingOverlay,
  useWebBackdrop,
} from "@/components/CustomHeaderScreen";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { useAtom, useAtomValue } from "jotai";
import { Pressable } from "@/components/ui/pressable";
import { AnnouncedText } from "@/components/ui/announced-text";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { withBuiltInLists } from "@/components/BuiltInLists";
import { GameSelectScreen } from "@/components/GameSelectScreen";
import { X } from "@/lib/icons";
import { useDatabase } from "@/db/provider";
import { useUserDb } from "@/db/user-provider";
import { getEntries } from "@/db/search";
import { PlayField } from "@/components/connect-game/PlayField";
import { GameOverScreen } from "@/components/connect-game/GameOverScreen";
import {
  createInitialState,
  spawnWave,
  tick,
  cleanupBubbles,
  pauseGame,
  resumeGame,
} from "@/lib/connect-game/engine";
import { accuracyOf } from "@/lib/connect-game/scoring";
import { getHighScore, saveGameScore, scoredMode } from "@/lib/game-scores";
import { getUserDrizzle } from "@/db/drizzle";
import { useSync } from "@/db/sync-provider";
import { beginGameSession, countAnswer, type GameSession } from "@/lib/game-session";
import { logPracticeEvent } from "@/lib/practice-logger";
import { useStoreGameSession } from "@/hooks/useStoreGameSession";
import { confirm } from "@/lib/confirm";
import { describeKnown } from "@/lib/describe-count";
import { useWordFilter, type WordFilterMode } from "@/hooks/useWordFilter";
import {
  connectGameModeAtom,
  connectTimedDurationAtom,
  connectSpeedPresetAtom,
  connectBubbleKindsAtom,
  dayResetHourAtom,
  type ConnectGameMode,
  type ConnectBubbleKinds,
  type SpeedPreset,
} from "@/stores/settings";
import type { Phase, GameState, GameMode, BubbleKind, PauseReason } from "@/lib/connect-game/types";
import type { TimedDuration } from "@/lib/connect-game/types";

const MIN_WORDS = 3;
const BUBBLE_KIND_LABELS = [
  ["kanji", "Kanji"],
  ["reading", "Kana"],
  ["meaning", "Definition"],
] as const;

function ConnectGameScreen() {
  const { listId } = useLocalSearchParams<{ listId: string }>();
  const goBack = useSafeGoBack("/lists");
  const { markDirty } = useSync();
  const sessionDirtyRef = useRef(false);
  const insets = useSafeAreaInsets();
  const { height: screenHeight } = useWindowDimensions();
  const containerWidth = useContainerWidth();
  const { webBgStyle } = useWebBackdrop();
  const { dictDb } = useDatabase();
  const userDb = useUserDb();
  const drizzleDb = React.useMemo(() => (userDb ? getUserDrizzle(userDb) : null), [userDb]);

  /** Why the chosen words cannot be played */
  const [notice, setNotice] = useState<string | null>(null);
  const [navigating, setNavigating] = useState(false);
  const [headerBottom, setHeaderBottom] = useState(0);
  const [phase, setPhase] = useState<Phase>("select");
  const [gameState, setGameState] = useState<GameState | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [endedAt, setEndedAt] = useState(0);
  const [selectedFilter, setSelectedFilter] = useState<WordFilterMode>("all");
  const [bestScore, setBestScore] = useState<{ of: string; score: number | null } | null>(null);
  const [prevBest, setPrevBest] = useState<number | null>();
  const [gamesSaved, setGamesSaved] = useState(0);
  const gameRef = useRef<GameState | null>(null);
  const sessionRef = useRef<GameSession | null>(null);
  const dayResetHour = useAtomValue(dayResetHourAtom);
  const rafRef = useRef<number>(0);
  const lastTickRef = useRef(0);
  const lastRenderRef = useRef(0);

  // Persisted settings
  const [gameMode, setGameMode] = useAtom(connectGameModeAtom);
  const [timedDuration, setTimedDuration] = useAtom(connectTimedDurationAtom);
  const [speedPreset, setSpeedPreset] = useAtom(connectSpeedPresetAtom);
  const [bubbleKinds, setBubbleKinds] = useAtom(connectBubbleKindsAtom);

  // Word filter (SRS-based counts + filtering)
  const wordFilter = useWordFilter(listId);

  // ─── Load high score ───

  const scored = scoredMode(gameMode, timedDuration as TimedDuration);
  const bestOf = `${listId} ${scored} ${speedPreset}`;
  const highScore = bestScore?.of === bestOf ? bestScore.score : null;

  useEffect(() => {
    if (!drizzleDb || !listId) return;
    let isCurrent = true;
    getHighScore(drizzleDb, listId, "connect", scored, speedPreset)
      .catch((err) => {
        console.warn("could not read the best score:", err);
        return null;
      })
      .then((score) => isCurrent && setBestScore({ of: bestOf, score }));
    return () => {
      isCurrent = false;
    };
  }, [drizzleDb, listId, scored, speedPreset, bestOf, phase, gamesSaved]);

  // ─── Practice ───

  /** A word that was matched, or that ran out. Those still on the field at the end are neither. */
  const storeTurn = (entryId: number, correct: boolean) => {
    const state = gameRef.current;
    const session = sessionRef.current;
    if (!state || !session || !drizzleDb || !listId) return;
    // The time since the last one, as several words are up at once. Without the pauses.
    // Also of a swipe that is let go in one.
    const at = state.pausedFor.size > 0 ? state.pausedAt : Date.now();
    const responseMs = at - state.turnAt;
    state.turnAt = at;
    // Nobody is playing yet.
    if (!correct && accuracyOf(state) === null) return;
    countAnswer(session, { correct });
    if (!sessionDirtyRef.current) {
      sessionDirtyRef.current = true;
      markDirty();
    }
    logPracticeEvent(drizzleDb, {
      ...{ entryId, listId, correct, responseMs },
      practiceMode: "connect_game",
      resetHour: dayResetHour,
      sessionId: session.id,
    }).catch((err) => console.warn("could not store the answer:", err));
  };
  const storeTurnRef = useRef(storeTurn);
  useEffect(() => {
    storeTurnRef.current = storeTurn;
  });
  const handleMatch = useCallback((entryId: number) => storeTurnRef.current(entryId, true), []);

  useStoreGameSession(sessionRef, {
    listId,
    practiceMode: "connect_game",
    isDone: phase === "done",
    playedMs: () => {
      const { startedAt, pausedAt, pausedFor } = gameRef.current!;
      if (phase === "done") return endedAt - startedAt;
      return (pausedFor.size > 0 ? pausedAt : Date.now()) - startedAt;
    },
  });

  // ─── Game loop ───

  useEffect(() => {
    if (phase !== "playing") return;

    lastTickRef.current = 0;

    function loop() {
      const state = gameRef.current;
      if (!state || state.phase !== "playing" || state.pausedFor.size > 0) {
        rafRef.current = requestAnimationFrame(loop);
        return;
      }

      const currentTime = Date.now();
      const delta = lastTickRef.current ? currentTime - lastTickRef.current : 16;
      lastTickRef.current = currentTime;

      const result = tick(state, currentTime, delta);
      for (const entryId of result.missed) storeTurnRef.current(entryId, false);

      if (result.gameOver) {
        state.phase = "done";
        setEndedAt(currentTime);
        setPhase("done");
        setGameState({ ...state });
        saveScore(state, currentTime);
        return;
      }

      if (result.needsNewWave) {
        state.wave++;
        const newBubbles = spawnWave(state, currentTime);
        state.bubbles.push(...newBubbles);
      }

      cleanupBubbles(state, currentTime);

      // Throttle React re-renders to ~15fps (game logic still runs at 60fps via ref)
      if (currentTime - lastRenderRef.current >= 66) {
        lastRenderRef.current = currentTime;
        setNow(currentTime);
      }
      rafRef.current = requestAnimationFrame(loop);
    }

    rafRef.current = requestAnimationFrame(loop);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [phase]);

  // ─── Save score ───

  const saveScore = useCallback(
    async (state: GameState, endTime: number) => {
      setPrevBest(undefined);
      if (!drizzleDb || !listId) return;
      const accuracy = accuracyOf(state);
      // Before the wait, as a swipe that is under way can still change the state.
      const record = accuracy !== null && {
        listId,
        gameType: "connect",
        gameMode: scoredMode(state.mode, state.timedDuration),
        speedPreset: state.speedPreset,
        score: state.score,
        matchesMade: state.matchesMade,
        triplesMade: state.triplesMade,
        maxCombo: state.maxCombo,
        accuracy,
        durationMs: endTime - state.startedAt,
      };
      const mode = scoredMode(state.mode, state.timedDuration);
      await getHighScore(drizzleDb, listId, "connect", mode, state.speedPreset)
        .then(setPrevBest)
        .catch((err) => console.warn("could not read the best score:", err));
      if (!record) return;
      await saveGameScore(drizzleDb, record)
        .then(() => {
          setGamesSaved((n) => n + 1);
          if (!sessionDirtyRef.current) {
            sessionDirtyRef.current = true;
            markDirty();
          }
        })
        .catch((err) => console.warn("could not store the score:", err));
    },
    [drizzleDb, listId, markDirty],
  );

  // ─── Pausing ───

  const pause = useCallback((reason: PauseReason) => {
    const state = gameRef.current;
    if (!state || state.phase !== "playing") return;
    pauseGame(state, reason, Date.now());
    setNow(Date.now());
  }, []);

  const resume = useCallback((reason?: PauseReason) => {
    const state = gameRef.current;
    if (!state || state.phase !== "playing") return;
    if (resumeGame(state, Date.now(), reason)) lastTickRef.current = 0;
    setNow(Date.now());
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "background" || nextState === "inactive") pause("app");
      else if (nextState === "active") resume("app");
    });
    return () => sub.remove();
  }, [pause, resume]);

  useFocusEffect(
    useCallback(() => {
      resume("blur");
      return () => pause("blur");
    }, [pause, resume]),
  );

  // ─── Start game ───

  // Bubble kind toggle — enforce at least 2 selected
  const toggleBubbleKind = useCallback(
    (kind: keyof ConnectBubbleKinds) => {
      const enabledCount = Object.values(bubbleKinds).filter(Boolean).length;
      if (bubbleKinds[kind] && enabledCount <= 2) return; // can't disable if only 2 left
      setNotice(null);
      setBubbleKinds({ ...bubbleKinds, [kind]: !bubbleKinds[kind] });
    },
    [bubbleKinds, setBubbleKinds],
  );

  const startGame = useCallback(async () => {
    if (!dictDb || !listId) return;

    const entryIds = wordFilter.getFilteredEntryIds(selectedFilter);
    if (entryIds.length < MIN_WORDS) return;
    setNotice(null);

    // Ids the dictionary no longer has drop out here, so re-check the minimum
    // against what actually resolved rather than what the list claimed.
    const entries = await getEntries(dictDb, entryIds);
    if (entries.length < MIN_WORDS) {
      setNotice(describeKnown(entries.length));
      return;
    }

    // Until the field is drawn: the full screen less header, HUD and safe area
    const fieldWidth = containerWidth;
    const fieldHeight = Math.max(1, screenHeight - insets.top - 52 - 60 - insets.bottom);

    const mode = gameMode as GameMode;
    const duration = timedDuration as TimedDuration;

    const enabledKinds = new Set<BubbleKind>(
      (Object.entries(bubbleKinds) as [BubbleKind, boolean][]).filter(([, v]) => v).map(([k]) => k),
    );

    const state = createInitialState(
      mode,
      duration,
      entries,
      fieldWidth,
      fieldHeight,
      speedPreset,
      enabledKinds,
    );

    if (state.entries.size < MIN_WORDS) {
      const kinds = BUBBLE_KIND_LABELS.filter(([kind]) => enabledKinds.has(kind));
      const count = `Only ${state.entries.size} of these words can be matched`;
      setNotice(
        kinds.length === BUBBLE_KIND_LABELS.length
          ? `${count}. Choose other words.`
          : `${count} by ${kinds.map(([, label]) => label.toLowerCase()).join(" and ")}. Show another kind or choose other words.`,
      );
      return;
    }

    // Spawn first wave
    const initialBubbles = spawnWave(state, Date.now());
    state.bubbles = initialBubbles;

    gameRef.current = state;
    sessionRef.current = beginGameSession();
    setGameState(state);
    setPhase("playing");
  }, [
    dictDb,
    listId,
    screenHeight,
    insets,
    wordFilter,
    selectedFilter,
    gameMode,
    timedDuration,
    speedPreset,
    bubbleKinds,
  ]);

  const handleStateChange = useCallback(() => {
    setNow(Date.now());
  }, []);

  const handlePlayAgain = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    gameRef.current = null;
    setGameState(null);
    setPhase("select");
    wordFilter.refresh();
  }, [wordFilter]);

  const togglePause = useCallback(() => {
    if (gameRef.current?.pausedFor.size) resume();
    else pause("player");
  }, [pause, resume]);

  // ─── Manual exit via X button ───

  const handleClose = useCallback(async () => {
    const state = gameRef.current;
    if (state?.phase === "playing") {
      pause("exit");
      const shouldEnd = await confirm("End game?", `Your score is ${state.score.toLocaleString()}`);
      if (shouldEnd) {
        if (rafRef.current) cancelAnimationFrame(rafRef.current);
        state.phase = "done";
        const endTime = state.pausedAt; // the time it was paused is not played
        setEndedAt(endTime);
        setPhase("done");
        setGameState({ ...state });
        saveScore(state, endTime);
        return;
      }
      resume("exit");
      return;
    }
    setNavigating(true);
    setTimeout(() => goBack(), 100);
  }, [goBack, saveScore, pause, resume]);

  // ─── Render ───

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <CustomHeaderScreen>
        {/* Header */}
        <View
          className="flex-row items-center px-4 py-3 border-b border-border"
          style={webBgStyle}
          onLayout={({ nativeEvent: { layout } }) => setHeaderBottom(layout.y + layout.height)}
        >
          <Pressable onPress={handleClose} className="p-1 mr-3" accessibilityLabel="Close">
            <X size={24} className="text-foreground" />
          </Pressable>
          <Text className="text-lg font-semibold text-foreground flex-1">Connect Game</Text>
          {phase === "playing" && (
            <Pressable onPress={togglePause} className="p-1">
              <Text className="text-base font-medium text-foreground">
                {gameState?.pausedFor.size ? "Resume" : "Pause"}
              </Text>
            </Pressable>
          )}
        </View>

        {/* Select mode */}
        {phase === "select" && (
          <GameSelectScreen
            title="Connect Game"
            subtitle="Swipe through matching kanji, readings, and meanings"
            wordFilter={wordFilter}
            selectedFilter={selectedFilter}
            onFilterChange={(filter) => {
              setNotice(null);
              setSelectedFilter(filter);
            }}
            onStart={startGame}
            minEntries={MIN_WORDS}
          >
            <View className="gap-4 mb-6">
              {/* Mode */}
              <View>
                <Text className="text-base font-semibold text-foreground mb-2">Mode</Text>
                <SegmentedControl
                  options={[
                    { value: "timed" as ConnectGameMode, label: "Timed" },
                    { value: "survival" as ConnectGameMode, label: "Survival" },
                    { value: "zen" as ConnectGameMode, label: "Zen" },
                  ]}
                  label="Mode"
                  value={gameMode}
                  onChange={setGameMode}
                  fullWidth
                />
              </View>

              {/* Duration (timed only) */}
              {gameMode === "timed" && (
                <View>
                  <Text className="text-base font-semibold text-foreground mb-2">Duration</Text>
                  <SegmentedControl
                    options={[
                      { value: "60" as string, label: "60s" },
                      { value: "90" as string, label: "90s" },
                      { value: "120" as string, label: "120s" },
                    ]}
                    label="Duration"
                    value={String(timedDuration)}
                    onChange={(v) => setTimedDuration(Number(v) as TimedDuration)}
                    fullWidth
                  />
                </View>
              )}

              {/* Speed */}
              <View>
                <Text className="text-base font-semibold text-foreground mb-2">Speed</Text>
                <SegmentedControl
                  options={[
                    { value: "easy" as SpeedPreset, label: "Easy" },
                    { value: "normal" as SpeedPreset, label: "Normal" },
                    { value: "hard" as SpeedPreset, label: "Hard" },
                  ]}
                  label="Speed"
                  value={speedPreset}
                  onChange={setSpeedPreset}
                  fullWidth
                />
              </View>

              {/* Bubble kinds */}
              <View>
                <Text className="text-base font-semibold text-foreground mb-2">Show</Text>
                <View className="flex-row gap-2">
                  {BUBBLE_KIND_LABELS.map(([kind, label]) => {
                    const enabled = bubbleKinds[kind];
                    const enabledCount = Object.values(bubbleKinds).filter(Boolean).length;
                    const locked = enabled && enabledCount <= 2;
                    return (
                      <Pressable
                        key={kind}
                        onPress={() => toggleBubbleKind(kind)}
                        selected={enabled}
                        className={`flex-1 items-center py-2 rounded-lg border ${
                          enabled ? "border-primary bg-primary/15" : "border-border bg-muted/30"
                        }`}
                        style={locked ? { opacity: 0.6 } : undefined}
                      >
                        <Text
                          className={`text-sm font-medium ${
                            enabled ? "text-primary" : "text-muted-foreground"
                          }`}
                        >
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              {notice && (
                <AnnouncedText className="text-sm text-destructive text-center">
                  {notice}
                </AnnouncedText>
              )}

              {/* High score */}
              {highScore != null && (
                <Text className="text-base text-muted-foreground text-center">
                  Best: {highScore.toLocaleString()}
                </Text>
              )}
            </View>
          </GameSelectScreen>
        )}

        {/* Playing */}
        {phase === "playing" && gameState && (
          <>
            <PlayField
              state={gameState}
              now={now}
              onStateChange={handleStateChange}
              onMatch={handleMatch}
            />
            {/* Pause overlay, also over the labels that float over the field */}
            {gameState.pausedFor.size > 0 && (
              <View
                className="absolute inset-x-0 bottom-0 items-center justify-center bg-black/60"
                style={{ top: headerBottom, zIndex: 50 }}
              >
                <Text className="text-3xl font-bold text-white mb-4">Paused</Text>
                <Button label="Resume" onPress={togglePause} />
              </View>
            )}
          </>
        )}

        {/* Game over */}
        {phase === "done" && gameState && (
          <GameOverScreen
            state={gameState}
            endedAt={endedAt}
            previousBest={prevBest}
            onPlayAgain={handlePlayAgain}
            onReturn={() => {
              setNavigating(true);
              setTimeout(() => goBack(), 100);
            }}
          />
        )}
        <NavigatingOverlay visible={navigating} />
      </CustomHeaderScreen>
    </GestureHandlerRootView>
  );
}

export default withBuiltInLists(ConnectGameScreen, { param: "listId", hasHeader: false });
