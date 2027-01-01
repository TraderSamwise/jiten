import React, { useEffect, useRef, useState } from "react";
import { View, ScrollView } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import { Card } from "@/components/ui/card";
import { ChevronLeft } from "@/lib/icons";
import { useUserDb } from "@/db/user-provider";
import { useDatabase } from "@/db/provider";
import { useSync } from "@/db/sync-provider";
import { getEntries } from "@/db/search";
import { useFeature } from "@/stores/flags";
import { useListsStore } from "@/stores/lists";
import { useTabRouter, useSafeGoBack } from "@/lib/navigation";
import { withBuiltInLists } from "@/components/BuiltInLists";
import { CustomHeaderScreen, useWebBackdrop } from "@/components/CustomHeaderScreen";
import { Heatmap } from "@/components/charts/Heatmap";
import { WeeklyBarChart } from "@/components/charts/WeeklyBarChart";
import { DayReviewDetail } from "@/components/DayReviewDetail";
import { ConfusionClusters } from "@/components/ConfusionClusters";
import { DueCardsSection } from "@/components/DueCardsSection";
import { LoadFailed } from "@/components/LoadFailed";
import {
  getDailyActivity,
  getRecentSessions,
  getTopConfusionPairs,
  getCardStateDistribution,
  getTodaySummary,
  getCurrentStreak,
  getLeechCards,
  getDaySessionsWithEvents,
  buildConfusionClusters,
  buildDayConfusionClusters,
  type DailyActivity,
  type SessionSummary,
  type CardDistribution,
  type TodaySummary,
  type StreakInfo,
  type LeechCard,
  type DaySessionDetail,
  type ConfusionCluster,
  practiceModeLabel,
} from "@/lib/practice-stats";
import { useAtomValue } from "jotai";
import { dayResetHourAtom } from "@/stores/settings";
import { countDays, getLogicalToday } from "@/lib/day-boundary";
import { useRecount } from "@/hooks/useRecount";
import type { DictEntry } from "@/db/types";
import type { WrappedUserDb } from "@/db/user-db";
import { reasonOf } from "@/lib/reason-of";
import { spellingOf } from "@/lib/word-spelling";
import { useSidePadding } from "@/lib/use-container-width";

function formatDuration(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours > 0) {
    const remainMin = minutes % 60;
    return remainMin > 0 ? `${hours}h ${remainMin}m` : `${hours}h`;
  }
  return `${minutes}m`;
}

/** By study days, as the numbers above it. */
function formatRelativeTime(iso: string, resetHour: number): string {
  const date = new Date(iso);
  const diffDays = countDays(date, new Date(), resetHour);

  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (diffDays === 0) return `Today ${time}`;
  if (diffDays === 1) return `Yesterday ${time}`;
  // One in the future is from a clock that was ahead.
  if (diffDays > 0 && diffDays < 7) return `${diffDays}d ago`;
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

function StatsScreen() {
  const side = useSidePadding("page");
  const rowSide = useSidePadding("page", "px-4");
  const { listId } = useLocalSearchParams<{ listId: string }>();
  const tabRouter = useTabRouter();
  const goBack = useSafeGoBack("/lists");
  const { webBgStyle, insets } = useWebBackdrop();
  const userDb = useUserDb();
  const { dictDb } = useDatabase();
  const { lastSyncAt } = useSync();
  const list = useListsStore((s) => s.lists.find((l) => l.id === listId));
  const dayResetHour = useAtomValue(dayResetHourAtom);
  const hasRtk = useFeature("rtk");

  const [scope, setScope] = useState<"list" | "all">(listId ? "list" : "all");
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<string | null>(null);
  /** Raised to load again after a failure. */
  const [attempt, setAttempt] = useState(0);

  // Data
  const [todaySummary, setTodaySummary] = useState<TodaySummary | null>(null);
  const [streak, setStreak] = useState<StreakInfo | null>(null);
  const [dailyActivity, setDailyActivity] = useState<DailyActivity[]>([]);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [cardDist, setCardDist] = useState<CardDistribution | null>(null);
  /** Null until they are known. */
  const [leeches, setLeeches] = useState<LeechCard[] | null>(null);
  const [clusters, setClusters] = useState<ConfusionCluster[]>([]);
  const [todayClusters, setTodayClusters] = useState<ConfusionCluster[]>([]);
  const [entryMap, setEntryMap] = useState<Map<number, DictEntry>>(new Map());
  /** What the data above is of. */
  const shownRef = useRef<{ userDb: WrappedUserDb; lid: string | undefined } | null>(null);

  // Day drill-down
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [dayDetail, setDayDetail] = useState<DaySessionDetail[]>([]);
  const [dayEntries, setDayEntries] = useState<Map<number, DictEntry>>(new Map());
  const [dayClusters, setDayClusters] = useState<ConfusionCluster[]>([]);
  const [dayLoading, setDayLoading] = useState(false);
  const [dayFailure, setDayFailure] = useState<string | null>(null);
  const [dayAttempt, setDayAttempt] = useState(0);

  const effectiveListId = scope === "list" ? listId : undefined;
  const recount = useRecount(dayResetHour);
  const todayStr = getLogicalToday(dayResetHour);

  useEffect(() => {
    let isCurrent = true;
    setFailure(null);
    loadAllData(() => isCurrent).catch((err) => {
      if (!isCurrent) return;
      console.error("could not load the statistics:", err);
      setFailure(`The statistics could not be loaded: ${reasonOf(err)}`);
      setLoading(false);
    });
    return () => {
      isCurrent = false;
    };
  }, [userDb, dictDb, scope, listId, dayResetHour, recount, lastSyncAt, attempt, hasRtk]);

  useEffect(() => {
    if (!selectedDay) return;
    let isCurrent = true;
    setDayFailure(null);
    loadDayDetail(selectedDay, () => isCurrent).catch((err) => {
      if (!isCurrent) return;
      console.error("could not load the day:", err);
      setDayFailure(`This day could not be loaded: ${reasonOf(err)}`);
      setDayLoading(false);
    });
    return () => {
      isCurrent = false;
    };
  }, [userDb, dictDb, selectedDay, effectiveListId, dayResetHour, dayAttempt, hasRtk]);

  /** Shows what it finds only while `isCurrent`: a later load may be done sooner. */
  async function loadAllData(isCurrent: () => boolean) {
    if (!userDb) return;
    const lid = scope === "list" ? listId : undefined;
    // After a sync the numbers stay on the screen until the new ones are there.
    const isShown = shownRef.current?.userDb === userDb && shownRef.current.lid === lid;
    setLoading(!isShown);

    const [todayData, streakData, activityData, sessionData, confusionData, todayConfClusters] =
      await Promise.all([
        getTodaySummary(userDb, lid, dayResetHour),
        getCurrentStreak(userDb, lid, dayResetHour),
        getDailyActivity(userDb, lid, 90, dayResetHour),
        getRecentSessions(userDb, lid, 15, dayResetHour),
        getTopConfusionPairs(userDb, lid, 20),
        buildDayConfusionClusters(userDb, todayStr, lid, dayResetHour),
      ]);

    // Card distribution only for per-list scope, as the leeches below
    const dist = lid
      ? await getCardStateDistribution(userDb, lid, list?.flashcardMode ?? "srs")
      : null;

    // Resolve entry names for confusion clusters and today's mix-ups
    const entryIds = new Set<number>();
    for (const cp of confusionData) {
      if (cp.kanjiLiteralA == null) entryIds.add(cp.entryIdA);
      if (cp.kanjiLiteralB == null) entryIds.add(cp.entryIdB);
    }
    for (const cluster of todayConfClusters) {
      for (const e of cluster.entries) {
        if (e.kanjiLiteral == null) entryIds.add(e.entryId);
      }
    }
    const loadNames = async (ids: number[]) => {
      const entries = dictDb && ids.length > 0 ? await getEntries(dictDb, ids) : [];
      if (!isCurrent()) return;
      setEntryMap((prev) => new Map([...prev, ...entries.map((e) => [e.id, e] as const)]));
    };
    await loadNames([...entryIds]);

    if (!isCurrent()) return;
    setTodaySummary(todayData);
    setStreak(streakData);
    setDailyActivity(activityData);
    setSessions(sessionData);
    setTodayClusters(todayConfClusters);
    setClusters(buildConfusionClusters(confusionData));
    setCardDist(dist);
    if (!isShown) setLeeches(null);
    shownRef.current = { userDb, lid };
    setLoading(false);

    // Last, as this reads every review of the list
    const leechData = lid ? (await getLeechCards(userDb, lid, 8, 0.6)).slice(0, 10) : [];
    await loadNames(leechData.filter((l) => l.kanjiLiteral == null).map((l) => l.entryId));
    if (isCurrent()) setLeeches(leechData);
  }

  async function loadDayDetail(day: string, isCurrent: () => boolean) {
    if (!userDb) return;
    setDayLoading(true);

    const [sessions, dayConfClusters] = await Promise.all([
      getDaySessionsWithEvents(userDb, day, effectiveListId, dayResetHour),
      buildDayConfusionClusters(userDb, day, effectiveListId, dayResetHour),
    ]);

    // Resolve word entries for display
    const ids = new Set<number>();
    for (const { entries } of [...sessions, ...dayConfClusters]) {
      for (const e of entries) {
        if (e.kanjiLiteral == null) ids.add(e.entryId);
      }
    }
    const entries = dictDb && ids.size > 0 ? await getEntries(dictDb, [...ids]) : [];

    if (!isCurrent()) return;
    setDayDetail(sessions);
    setDayClusters(dayConfClusters);
    setDayEntries(new Map(entries.map((e) => [e.id, e])));
    setDayLoading(false);
  }

  function getEntryDisplay(entryId: number, kanjiLiteral: string | null): string {
    if (kanjiLiteral) return kanjiLiteral;
    const entry = entryMap.get(entryId);
    if (entry) {
      return spellingOf(entry).text || `#${entryId}`;
    }
    return `#${entryId}`;
  }

  function handlePressEntry(entryId: number) {
    tabRouter.push(`/lists/word/${entryId}` as any);
  }

  function handlePressKanji(literal: string) {
    tabRouter.pushKanji(literal);
  }

  return (
    <CustomHeaderScreen>
      {/* Header */}
      <View className="flex-row items-center px-4 py-3 border-b border-border" style={webBgStyle}>
        <Pressable onPress={goBack} className="p-1 mr-3" accessibilityLabel="Back">
          <ChevronLeft size={24} className="text-foreground" />
        </Pressable>
        <Text className="text-lg font-semibold text-foreground flex-1">Review Statistics</Text>
      </View>

      {/* Scope toggle */}
      {listId && (
        <View
          className="flex-row mt-3 rounded-lg border border-border overflow-hidden"
          style={{ marginHorizontal: rowSide }}
        >
          <Pressable
            className={`flex-1 py-2 ${scope === "list" ? "bg-primary" : ""}`}
            onPress={() => setScope("list")}
            selected={scope === "list"}
          >
            <Text
              className={`text-sm text-center font-medium ${scope === "list" ? "text-primary-foreground" : "text-foreground"}`}
            >
              {list?.name ?? "This List"}
            </Text>
          </Pressable>
          <Pressable
            className={`flex-1 py-2 ${scope === "all" ? "bg-primary" : ""}`}
            onPress={() => setScope("all")}
            selected={scope === "all"}
          >
            <Text
              className={`text-sm text-center font-medium ${scope === "all" ? "text-primary-foreground" : "text-foreground"}`}
            >
              All Lists
            </Text>
          </Pressable>
        </View>
      )}

      {loading ? (
        <View className="flex-1 items-center justify-center">
          <Text className="text-muted-foreground">Loading stats...</Text>
        </View>
      ) : failure ? (
        <LoadFailed message={failure} onRetry={() => setAttempt((n) => n + 1)} />
      ) : (
        <ScrollView
          contentContainerStyle={{
            paddingTop: 16,
            paddingHorizontal: side,
            paddingBottom: insets.bottom + 20,
            gap: 16,
          }}
        >
          {/* Today Summary — tappable to drill into today */}
          <Pressable onPress={() => setSelectedDay(todayStr)}>
            <Card>
              <Text className="text-sm font-semibold text-muted-foreground mb-3">Today</Text>
              <View className="flex-row flex-wrap">
                <View className="w-1/2 mb-3">
                  <Text className="text-2xl font-bold text-foreground">
                    {todaySummary?.reviews ?? 0}
                  </Text>
                  <Text className="text-xs text-muted-foreground">reviews</Text>
                </View>
                <View className="w-1/2 mb-3">
                  <Text className="text-2xl font-bold text-foreground">
                    {todaySummary?.accuracy != null
                      ? `${Math.round(todaySummary.accuracy * 100)}%`
                      : "—"}
                  </Text>
                  <Text className="text-xs text-muted-foreground">accuracy</Text>
                </View>
                <View className="w-1/2">
                  <Text className="text-2xl font-bold text-foreground">
                    {todaySummary && todaySummary.timeMs > 0
                      ? formatDuration(todaySummary.timeMs)
                      : "—"}
                  </Text>
                  <Text className="text-xs text-muted-foreground">active time</Text>
                </View>
                <View className="w-1/2">
                  <Text className="text-2xl font-bold text-foreground">
                    {streak && streak.current > 0 ? `${streak.current} day` : "—"}
                  </Text>
                  <Text className="text-xs text-muted-foreground">streak</Text>
                </View>
              </View>
            </Card>
          </Pressable>

          {/* Today's Mix-ups */}
          {todayClusters.length > 0 && (
            <Card>
              <Text className="text-sm font-semibold text-muted-foreground mb-3">
                Today's Mix-ups
              </Text>
              <ConfusionClusters
                clusters={todayClusters}
                entries={entryMap}
                onPressEntry={handlePressEntry}
                onPressKanji={handlePressKanji}
              />
            </Card>
          )}

          {/* Activity Heatmap — tappable cells */}
          <Card>
            <Text className="text-sm font-semibold text-muted-foreground mb-3">
              Activity (90 days)
            </Text>
            {dailyActivity.length > 0 ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                <Heatmap
                  today={todayStr}
                  data={dailyActivity.map((d) => ({ day: d.day, count: d.reviews }))}
                  onDayPress={setSelectedDay}
                  selectedDay={selectedDay}
                />
              </ScrollView>
            ) : (
              <Text className="text-sm text-muted-foreground">No activity yet</Text>
            )}
          </Card>

          {/* Day Detail — shown when a day is selected */}
          {selectedDay && (
            <Card>
              <DayReviewDetail
                today={todayStr}
                day={selectedDay}
                sessions={dayDetail}
                entries={dayEntries}
                loading={dayLoading}
                failure={dayFailure}
                onRetry={() => setDayAttempt((n) => n + 1)}
                onNavigateDay={setSelectedDay}
                onClose={() => setSelectedDay(null)}
                onPressEntry={handlePressEntry}
                onPressKanji={handlePressKanji}
                confusionClusters={dayClusters}
              />
            </Card>
          )}

          {/* This Week */}
          <Card>
            <Text className="text-sm font-semibold text-muted-foreground mb-3">This Week</Text>
            <WeeklyBarChart today={todayStr} data={dailyActivity} />
          </Card>

          {/* Due Cards (per-list only) */}
          {scope === "list" && listId && list?.flashcardMode && (
            <Card>
              <DueCardsSection listId={listId} flashcardMode={list.flashcardMode} />
            </Card>
          )}

          {/* Card Distribution (per-list only) */}
          {cardDist && cardDist.total > 0 && (
            <Card>
              <View className="flex-row items-center justify-between mb-3">
                <Text className="text-sm font-semibold text-muted-foreground">Cards</Text>
                <Text className="text-xs text-muted-foreground">{cardDist.total} total</Text>
              </View>
              {/* Segmented bar */}
              <View className="h-3 flex-row rounded-full overflow-hidden bg-muted mb-2">
                {cardDist.review > 0 && (
                  <View
                    className="bg-green-600"
                    style={{ width: `${(cardDist.review / cardDist.total) * 100}%` }}
                  />
                )}
                {cardDist.learning + cardDist.relearning > 0 && (
                  <View
                    className="bg-yellow-500"
                    style={{
                      width: `${((cardDist.learning + cardDist.relearning) / cardDist.total) * 100}%`,
                    }}
                  />
                )}
              </View>
              <Text className="text-xs text-muted-foreground">
                {cardDist.review} learned · {cardDist.learning + cardDist.relearning} learning ·{" "}
                {cardDist.newCount} new
              </Text>
            </Card>
          )}

          {/* Recent Sessions */}
          <Card>
            <Text className="text-sm font-semibold text-muted-foreground mb-3">
              Recent Sessions
            </Text>
            {sessions.length > 0 ? (
              <View className="gap-2">
                {sessions.map((s, i) => {
                  const accuracy =
                    s.totalItems > 0
                      ? `${Math.round((s.correctCount / s.totalItems) * 100)}%`
                      : "—";
                  return (
                    <View key={`${s.sessionId}-${i}`} className="flex-row items-center gap-3">
                      <View className="w-20">
                        <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                          {formatRelativeTime(s.startedAt, dayResetHour)}
                        </Text>
                      </View>
                      <View className="bg-muted px-2 py-0.5 rounded">
                        <Text className="text-xs text-foreground">
                          {practiceModeLabel(s.practiceMode)}
                        </Text>
                      </View>
                      <Text className="text-sm text-foreground flex-1 text-right">{accuracy}</Text>
                      <Text className="text-xs text-muted-foreground w-10 text-right">
                        {formatDuration(s.durationMs)}
                      </Text>
                    </View>
                  );
                })}
              </View>
            ) : (
              <Text className="text-sm text-muted-foreground">
                Start practicing to see your sessions here
              </Text>
            )}
          </Card>

          {/* Leeches (per-list only) */}
          {leeches && leeches.length > 0 && (
            <Card>
              <Text className="text-sm font-semibold text-muted-foreground mb-3">Leeches</Text>
              <View className="gap-2">
                {leeches.slice(0, 5).map((l) => {
                  const display = getEntryDisplay(l.entryId, l.kanjiLiteral);
                  return (
                    <Pressable
                      key={`leech-${l.entryId}-${l.kanjiLiteral}`}
                      className="flex-row items-center justify-between py-1"
                      onPress={() => {
                        if (l.kanjiLiteral) handlePressKanji(l.kanjiLiteral);
                        else handlePressEntry(l.entryId);
                      }}
                    >
                      <Text className="text-base text-foreground">{display}</Text>
                      <Text className="text-xs text-destructive">
                        {Math.round(l.accuracy * 100)}% ({l.totalAttempts} tries)
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </Card>
          )}

          {/* Problem Clusters */}
          {clusters.length > 0 ? (
            <Card>
              <Text className="text-sm font-semibold text-muted-foreground mb-3">
                Problem Clusters
              </Text>
              <ConfusionClusters
                clusters={clusters}
                entries={entryMap}
                onPressEntry={handlePressEntry}
                onPressKanji={handlePressKanji}
              />
            </Card>
          ) : leeches?.length === 0 ? (
            <Card>
              <Text className="text-sm font-semibold text-muted-foreground mb-2">
                Trouble Spots
              </Text>
              <Text className="text-sm text-muted-foreground">No trouble spots found</Text>
            </Card>
          ) : null}
        </ScrollView>
      )}
    </CustomHeaderScreen>
  );
}

export default withBuiltInLists(StatsScreen, { param: "listId", hasHeader: false });
