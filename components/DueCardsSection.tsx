import { cardsIn, singleList } from "@/lib/list-scope";
import React, { useEffect, useState } from "react";
import { View, ActivityIndicator } from "react-native";
import { Text } from "@/components/ui/text";
import { LoadFailed } from "@/components/LoadFailed";
import { ChevronRight } from "@/lib/icons";
import { useUserDb } from "@/db/user-provider";
import { useSync } from "@/db/sync-provider";
import { useRecount } from "@/hooks/useRecount";
import { useListsStore } from "@/stores/lists";
import { getCardStateDistribution, type CardDistribution } from "@/lib/practice-stats";
import {
  getSimpleDueDate,
  endOfLogicalDayEpochDays,
  resolveNewPerSession,
  learningCapFor,
} from "@/stores/simple-srs";
import { useAtomValue } from "jotai";
import { dayResetHourAtom } from "@/stores/settings";
import { getDayLabel, getLogicalToday, getWeekday, shiftDay } from "@/lib/day-boundary";
import type { FlashcardMode } from "@/db/types";

interface DueCardsSectionProps {
  listId: string;
  flashcardMode: FlashcardMode;
  showHeader?: boolean;
  showDeckBreakdown?: boolean;
}

interface DayBucket {
  label: string;
  count: number;
}

/** The study day it is now and the seven after it. */
function getComingDays(resetHour: number): string[] {
  const today = getLogicalToday(resetHour);
  return Array.from({ length: 8 }, (_, i) => shiftDay(today, i));
}

/** The last one stands for all days from there on. */
function nameDay(day: string, i: number): string {
  if (i < 2) return ["Today", "Tomorrow"][i];
  return i < 7 ? getWeekday(day) : `${getWeekday(day)}+`;
}

/** Which of these days a card falls on. What is overdue is due today. */
function findDay(days: string[], due: Date, resetHour: number): number {
  const day = getDayLabel(due, resetHour);
  if (day <= days[0]) return 0;
  return day < days[7] ? days.indexOf(day) : 7;
}

function StatRow({ label, count }: { label: string; count: number }) {
  return (
    <View className="flex-row items-center justify-between py-2 border-b border-border">
      <Text className="text-sm text-foreground">{label}</Text>
      <View className="flex-row items-center gap-1">
        {count > 0 && <Text className="text-sm text-muted-foreground">{count}</Text>}
        <ChevronRight size={14} className="text-muted-foreground" />
      </View>
    </View>
  );
}

export function DueCardsSection({
  listId,
  flashcardMode,
  showHeader = true,
  showDeckBreakdown = false,
}: DueCardsSectionProps) {
  const userDb = useUserDb();
  const { lastSyncAt } = useSync();
  const dayResetHour = useAtomValue(dayResetHourAtom);
  const recount = useRecount(dayResetHour);
  const [buckets, setBuckets] = useState<DayBucket[]>([]);
  const [cardDistribution, setCardDistribution] = useState<CardDistribution | null>(null);
  const [addOrderStats, setAddOrderStats] = useState<{
    total: number;
    studied: number;
    remaining: number;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<string | null>(null);
  /** Raised to load again after a failure. */
  const [attempt, setAttempt] = useState(0);

  // The numbers stay on the screen while the same ones are counted again.
  useEffect(() => setLoading(true), [userDb, listId, flashcardMode]);

  useEffect(() => {
    let isCurrent = true;
    setFailure(null);
    loadStats(() => isCurrent).catch((err) => {
      if (!isCurrent) return;
      console.error("could not count the due cards:", err);
      const reason = err instanceof Error ? err.message : String(err);
      setFailure(`The cards could not be counted: ${reason}`);
    });
    return () => {
      isCurrent = false;
    };
  }, [userDb, listId, flashcardMode, lastSyncAt, dayResetHour, recount, attempt]);

  /** Shows what it finds only while `isCurrent`: a later load may be done sooner. */
  async function loadStats(isCurrent: () => boolean) {
    if (!userDb) return;

    const distribution = showDeckBreakdown
      ? await getCardStateDistribution(userDb, listId, flashcardMode)
      : null;

    if (flashcardMode === "add_order") {
      const totalRow = await userDb.getFirstAsync<{ c: number }>(
        "SELECT COUNT(*) as c FROM list_entries WHERE list_id = ? AND deleted_at IS NULL",
        [listId],
      );
      const list = useListsStore.getState().lists.find((l) => l.id === listId);
      const position = list?.studyPosition ?? 0;
      const total = totalRow?.c ?? 0;
      if (!isCurrent()) return;
      setCardDistribution(distribution);
      setAddOrderStats({
        total,
        studied: Math.min(position, total),
        remaining: Math.max(total - position, 0),
      });
      setBuckets([]);
      setLoading(false);
      return;
    }

    const inList = cardsIn(singleList(listId));
    const days = getComingDays(dayResetHour);
    const counts = new Array(8).fill(0);

    if (flashcardMode === "simple_srs") {
      const rows = await userDb.getAllAsync<{ simpleN: number; simpleInterval: number | null }>(
        `SELECT simple_n as simpleN, simple_interval as simpleInterval
         FROM srs_cards WHERE ${inList.clause} AND simple_stage = 1 AND deleted_at IS NULL`,
        inList.args,
      );
      for (const row of rows) {
        const idx = findDay(days, getSimpleDueDate(row, dayResetHour)!, dayResetHour);
        counts[idx]++;
      }
      // What the session will actually serve, not what the deck holds: cards in
      // learning are all due now and the session shows three times the
      // new-card cap of them, plus up to a cap of unseen cards. Counting the
      // deck promised 8,000 due where the session showed thirty and then said
      // it was done; ignoring the new cards under-reported a fresh list as 0.
      const capRow = await userDb.getFirstAsync<{ new_per_session: number | null }>(
        "SELECT new_per_session FROM lists WHERE id = ?",
        [listId],
      );
      const newCap = resolveNewPerSession(capRow?.new_per_session);
      const pending = await userDb.getFirstAsync<{ learning: number; unseen: number }>(
        // SUM(CASE …) rather than COUNT(*) FILTER, which needs SQLite 3.30+.
        `SELECT
           SUM(CASE WHEN simple_stage = 0 AND simple_n <= ? THEN 1 ELSE 0 END) as learning,
           SUM(CASE WHEN simple_stage IS NULL THEN 1 ELSE 0 END) as unseen
         FROM srs_cards WHERE ${inList.clause} AND deleted_at IS NULL`,
        [endOfLogicalDayEpochDays(dayResetHour), ...inList.args],
      );
      counts[0] += Math.min(pending?.learning ?? 0, learningCapFor(newCap));
      counts[0] += Math.min(pending?.unseen ?? 0, newCap);
    } else {
      const newRow = await userDb.getFirstAsync<{ c: number }>(
        `SELECT COUNT(*) as c FROM srs_cards WHERE ${inList.clause} AND state = 0 AND deleted_at IS NULL`,
        inList.args,
      );
      counts[0] += newRow?.c ?? 0;

      // Learning/relearning cards: exact-time bucket check
      const learningRows = await userDb.getAllAsync<{ due: string }>(
        `SELECT due FROM srs_cards WHERE ${inList.clause} AND state IN (1, 3) AND deleted_at IS NULL`,
        inList.args,
      );
      const now = new Date();
      for (const row of learningRows) {
        const dueDate = new Date(row.due);
        // Learning cards due now go in bucket 0, future ones get day-bucketed
        if (dueDate <= now) {
          counts[0]++;
        } else {
          const idx = findDay(days, dueDate, dayResetHour);
          counts[idx]++;
        }
      }

      // Review cards: day-cutoff bucket check (existing behavior)
      const reviewRows = await userDb.getAllAsync<{ due: string }>(
        `SELECT due FROM srs_cards WHERE ${inList.clause} AND state = 2 AND deleted_at IS NULL`,
        inList.args,
      );
      for (const row of reviewRows) {
        const dueDate = new Date(row.due);
        const idx = findDay(days, dueDate, dayResetHour);
        counts[idx]++;
      }
    }

    if (!isCurrent()) return;
    setCardDistribution(distribution);
    setBuckets(days.map((day, i) => ({ label: nameDay(day, i), count: counts[i] })));
    setAddOrderStats(null);
    setLoading(false);
  }

  if (failure) return <LoadFailed message={failure} onRetry={() => setAttempt((n) => n + 1)} />;
  if (loading) return <ActivityIndicator className="py-4" />;

  const deckBreakdown =
    showDeckBreakdown && cardDistribution
      ? {
          total: cardDistribution.total,
          learned: cardDistribution.review,
          inReview: cardDistribution.learning + cardDistribution.relearning,
          unlearned: cardDistribution.newCount,
        }
      : null;

  if (addOrderStats) {
    return (
      <View>
        {showHeader && (
          <Text className="text-xs font-semibold text-muted-foreground tracking-wider mb-2">
            PROGRESS
          </Text>
        )}
        <StatRow label="Total" count={addOrderStats.total} />
        <StatRow label="Studied" count={addOrderStats.studied} />
        <StatRow label="Remaining" count={addOrderStats.remaining} />
      </View>
    );
  }

  return (
    <View>
      {showHeader && (
        <Text className="text-xs font-semibold text-muted-foreground tracking-wider mb-2">
          DUE CARDS
        </Text>
      )}
      {buckets.map((b) => (
        <StatRow key={b.label} label={b.label} count={b.count} />
      ))}

      {deckBreakdown && (
        <View className="mt-5">
          <Text className="text-xs font-semibold text-muted-foreground tracking-wider mb-2">
            TOTAL DECK
          </Text>
          <StatRow label="Total" count={deckBreakdown.total} />
          <StatRow label="Learned" count={deckBreakdown.learned} />
          <StatRow label="In Review" count={deckBreakdown.inReview} />
          <StatRow label="Unlearned" count={deckBreakdown.unlearned} />
        </View>
      )}
    </View>
  );
}
