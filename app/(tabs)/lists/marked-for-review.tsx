import React, { useEffect, useMemo, useRef, useState } from "react";
import { View, ScrollView, ActivityIndicator } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { ChevronLeft, ChevronDown, ChevronRight } from "@/lib/icons";
import { useUserDb } from "@/db/user-provider";
import { getUserDrizzle } from "@/db/drizzle";
import { useDatabase } from "@/db/provider";
import { useSync } from "@/db/sync-provider";
import { useRecount } from "@/hooks/useRecount";
import { getEntries } from "@/db/search";
import { getKanjiBatchAsync } from "@/db/kanji-search";
import { useListsStore } from "@/stores/lists";
import { useTabRouter, useSafeGoBack } from "@/lib/navigation";
import { withBuiltInLists } from "@/components/BuiltInLists";
import { CustomHeaderScreen, useWebBackdrop } from "@/components/CustomHeaderScreen";
import { useAtomValue } from "jotai";
import { dayResetHourAtom } from "@/stores/settings";
import { describeFlags, insertEphemeralList } from "@/lib/smart-review";
import { isElsewhereError } from "@/db/web-lock";
import { LoadFailed } from "@/components/LoadFailed";
import { alert } from "@/lib/confirm";
import { describeLoadFailure } from "@/lib/describe-failure";
import { reasonOf } from "@/lib/reason-of";
import { spellingOf } from "@/lib/word-spelling";
import {
  getMarkedInWindows,
  getMarkedByDay,
  getMarkedByWeek,
  getMarkedByMonth,
  type MarkedWindow,
  type MarkedDay,
  type MarkedWeek,
  type MarkedMonth,
  type MarkEntry,
} from "@/lib/review-marks";
import type { DictEntry, KanjiCharacter } from "@/db/types";
import { useSidePadding } from "@/lib/use-container-width";

function MarkedForReviewScreen() {
  const side = useSidePadding("list");
  const rowSide = useSidePadding("list", "px-4");
  const { listId } = useLocalSearchParams<{ listId: string }>();
  const router = useRouter();
  const tabRouter = useTabRouter();
  const goBack = useSafeGoBack("/lists");
  const { webBgStyle, insets } = useWebBackdrop();
  const userDb = useUserDb();
  const drizzleDb = useMemo(() => (userDb ? getUserDrizzle(userDb) : null), [userDb]);
  const { dictDb } = useDatabase();
  const { lastSyncAt } = useSync();
  const lists = useListsStore((s) => s.lists);
  const list = lists.find((l) => l.id === listId);
  const dayResetHour = useAtomValue(dayResetHourAtom);
  const recount = useRecount(dayResetHour);

  const [scope, setScope] = useState<"list" | "all">(listId ? "list" : "all");
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<string | null>(null);
  const isShownRef = useRef(false);
  /** Raised to load again after a failure. */
  const [attempt, setAttempt] = useState(0);
  const [windows, setWindows] = useState<MarkedWindow[]>([]);
  const [days, setDays] = useState<MarkedDay[]>([]);
  const [weeks, setWeeks] = useState<MarkedWeek[]>([]);
  const [months, setMonths] = useState<MarkedMonth[]>([]);
  /** Null for a word that the dictionary lacks; one it was not asked for yet is not in here. */
  const [entryMap, setEntryMap] = useState<Map<number, DictEntry | null>>(new Map());
  const [kanjiMap, setKanjiMap] = useState<Map<string, KanjiCharacter>>(new Map());
  const [expandedSections, setExpandedSections] = useState<Set<string>>(
    new Set(["recent", "days"]),
  );
  const [expandedBins, setExpandedBins] = useState<Set<string>>(new Set());
  const [creatingStudy, setCreatingStudy] = useState<string | null>(null);

  const effectiveListId = scope === "list" ? listId : undefined;

  // The flags stay on the screen while the same ones are looked up again.
  useEffect(() => {
    setLoading(true);
    isShownRef.current = false;
  }, [userDb, scope, listId]);

  useEffect(() => {
    let isCurrent = true;
    setFailure(null);
    loadData(() => isCurrent).catch((err) => {
      if (!isCurrent) return;
      console.error("could not load the marked cards:", err);
      if (isShownRef.current) return; // It could only not be refreshed.
      setFailure(describeLoadFailure(err, "The marked cards"));
    });
    return () => {
      isCurrent = false;
    };
  }, [userDb, dictDb, scope, listId, dayResetHour, recount, lastSyncAt, attempt]);

  /** Shows what it finds only while `isCurrent`: a later load may be done sooner. */
  async function loadData(isCurrent: () => boolean) {
    if (!drizzleDb) return;

    const lid = effectiveListId ?? null;
    const [r, d, w, m] = await Promise.all([
      getMarkedInWindows(drizzleDb, dayResetHour, lid),
      getMarkedByDay(drizzleDb, dayResetHour, lid),
      getMarkedByWeek(drizzleDb, dayResetHour, lid),
      getMarkedByMonth(drizzleDb, dayResetHour, lid),
    ]);
    // The names first, or a flag that is new here would show without its own.
    const allMarks = [...r, ...d, ...w, ...m].flatMap((g) => g.marks);
    const wordIds = new Set<number>();
    const kanjiLits = new Set<string>();
    for (const mark of allMarks) {
      if (mark.kanjiLiteral) kanjiLits.add(mark.kanjiLiteral);
      else if (mark.entryId) wordIds.add(mark.entryId);
    }
    const [entries, kanjis] = await Promise.all([
      dictDb && wordIds.size > 0 ? getEntries(dictDb, [...wordIds]) : [],
      dictDb && kanjiLits.size > 0 ? getKanjiBatchAsync(dictDb, [...kanjiLits]) : [],
    ]);

    if (!isCurrent()) return;
    if (dictDb) {
      const found = new Map(entries.map((e) => [e.id, e]));
      setEntryMap(new Map([...wordIds].map((id) => [id, found.get(id) ?? null])));
      setKanjiMap(new Map(kanjis.map((k) => [k.literal, k])));
    }
    setWindows(r);
    setDays(d);
    setWeeks(w);
    setMonths(m);
    setLoading(false);
    isShownRef.current = true;
  }

  function toggleSection(section: string) {
    setExpandedSections((prev) => {
      const next = new Set(prev);
      if (next.has(section)) next.delete(section);
      else next.add(section);
      return next;
    });
  }

  function toggleBin(bin: string) {
    setExpandedBins((prev) => {
      const next = new Set(prev);
      if (next.has(bin)) next.delete(bin);
      else next.add(bin);
      return next;
    });
  }

  async function handleStudy(marks: MarkEntry[], label: string) {
    if (!userDb || marks.length === 0) return;
    const key = label;
    setCreatingStudy(key);

    try {
      const now = new Date().toISOString();
      const tempId = `_marked_${Date.now()}`;

      // Deduplicate marks by entryId+kanjiLiteral. The newest comes first, and stays.
      const seen = new Set<string>();
      const uniqueMarks: MarkEntry[] = [];
      for (const mark of marks) {
        const mKey = `${mark.entryId}-${mark.kanjiLiteral ?? ""}`;
        if (!seen.has(mKey)) {
          seen.add(mKey);
          uniqueMarks.push(mark);
        }
      }

      // Study the flags the way their deck is studied. Flags from several
      // decks (the All Lists scope) have no one deck to follow.
      const sourceListIds = new Set(uniqueMarks.map((m) => m.listId));
      const sourceList =
        sourceListIds.size === 1 ? lists.find((l) => l.id === uniqueMarks[0].listId) : undefined;
      const flags = describeFlags(uniqueMarks);
      await insertEphemeralList(userDb, tempId, `Marked — ${label}`, sourceList, now, flags);

      for (let i = 0; i < uniqueMarks.length; i++) {
        const mark = uniqueMarks[i];
        const entryRowId = `${tempId}-${mark.entryId}-${mark.kanjiLiteral ?? ""}`;
        await userDb.runAsync(
          `INSERT OR IGNORE INTO list_entries (id, list_id, entry_id, kanji_literal, added_at, position, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [entryRowId, tempId, mark.entryId, mark.kanjiLiteral, now, i, now],
        );
      }

      router.push(`/lists/study?listId=${tempId}`);
    } catch (err) {
      console.error("[MarkedForReview] Failed to create temp list:", err);
      if (isElsewhereError(err)) return; // the user is told of that already
      alert("Not started", `The marked cards could not be opened: ${reasonOf(err)}. Try again.`);
    } finally {
      setCreatingStudy(null);
    }
  }

  function handlePressMark(mark: MarkEntry) {
    if (mark.kanjiLiteral) {
      tabRouter.pushKanji(mark.kanjiLiteral);
    } else {
      tabRouter.push(`/lists/word/${mark.entryId}` as any);
    }
  }

  function getMarkDisplay(mark: MarkEntry): { title: string; subtitle: string } {
    if (mark.kanjiLiteral) {
      const kanji = kanjiMap.get(mark.kanjiLiteral);
      return {
        title: mark.kanjiLiteral,
        subtitle: kanji?.meanings.slice(0, 3).join(", ") ?? "",
      };
    }
    const entry = entryMap.get(mark.entryId);
    if (entry === undefined) return { title: "…", subtitle: "" };
    if (!entry)
      return { title: "Unknown word", subtitle: "It is not in the dictionary on this device." };
    const { text, beside } = spellingOf(entry);
    const gloss = entry.senses[0]?.glosses[0]?.text ?? "";
    return { title: text, subtitle: beside ? `${beside} — ${gloss}` : gloss };
  }

  function renderBinRow(key: string, label: string, count: number, marks: MarkEntry[]) {
    const isExpanded = expandedBins.has(key);
    return (
      <View key={key}>
        <Pressable
          className="flex-row items-center justify-between px-4 py-3 border-b border-border"
          pressedBy="pointer"
          onPress={() => toggleBin(key)}
        >
          <Pressable
            className="flex-row items-center flex-1 gap-2"
            pressedBy="keys"
            onPress={() => toggleBin(key)}
            aria-expanded={isExpanded}
          >
            <ChevronRight
              size={14}
              className="text-muted-foreground"
              style={{ transform: [{ rotate: isExpanded ? "90deg" : "0deg" }] }}
            />
            <Text className="text-sm text-foreground">{label}</Text>
            <Text className="text-xs text-muted-foreground">{count}</Text>
          </Pressable>
          <Button
            variant="outline"
            size="sm"
            label={creatingStudy === label ? "..." : "Study"}
            accessibilityLabel={`Study ${label}`}
            aria-busy={creatingStudy === label}
            onPress={() => handleStudy(marks, label)}
          />
        </Pressable>
        {isExpanded &&
          marks.map((mark, idx) => {
            const display = getMarkDisplay(mark);
            return (
              <Pressable
                key={`${mark.entryId}-${mark.kanjiLiteral ?? ""}-${idx}`}
                className="flex-row items-center px-6 py-2.5 border-b border-border/50"
                onPress={() => handlePressMark(mark)}
              >
                <Text className="text-base text-foreground mr-2" style={{ minWidth: 40 }}>
                  {display.title}
                </Text>
                <Text className="text-sm text-muted-foreground flex-1" numberOfLines={1}>
                  {display.subtitle}
                </Text>
              </Pressable>
            );
          })}
      </View>
    );
  }

  function renderSection<T extends { marks: MarkEntry[] }>(
    sectionKey: string,
    title: string,
    items: T[],
    getKey: (item: T) => string,
    getLabel: (item: T) => string,
  ) {
    const isExpanded = expandedSections.has(sectionKey);
    return (
      <View className="border border-border rounded-lg overflow-hidden">
        <Pressable
          className="flex-row items-center justify-between px-4 py-3 bg-secondary/50"
          onPress={() => toggleSection(sectionKey)}
          aria-expanded={isExpanded}
        >
          <Text className="text-sm font-medium text-foreground">{title}</Text>
          <ChevronDown
            size={16}
            className="text-muted-foreground"
            style={{ transform: [{ rotate: isExpanded ? "0deg" : "-90deg" }] }}
          />
        </Pressable>
        {isExpanded &&
          (items.length > 0 ? (
            items.map((item) =>
              renderBinRow(
                `${sectionKey}-${getKey(item)}`,
                getLabel(item),
                item.marks.length,
                item.marks,
              ),
            )
          ) : (
            <View className="px-4 py-3">
              <Text className="text-sm text-muted-foreground">None</Text>
            </View>
          ))}
      </View>
    );
  }

  const isEmpty = windows.length === 0;

  return (
    <CustomHeaderScreen>
      {/* Header */}
      <View className="flex-row items-center px-4 py-3 border-b border-border" style={webBgStyle}>
        <Pressable onPress={goBack} className="p-1 mr-3" accessibilityLabel="Back">
          <ChevronLeft size={24} className="text-foreground" />
        </Pressable>
        <Text className="text-lg font-semibold text-foreground flex-1">Marked for Review</Text>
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

      {failure ? (
        <LoadFailed message={failure} onRetry={() => setAttempt((n) => n + 1)} />
      ) : loading ? (
        <View className="flex-1 items-center justify-center">
          <ActivityIndicator />
        </View>
      ) : isEmpty ? (
        <View className="flex-1 items-center justify-center px-8">
          <Text className="text-muted-foreground text-center">
            No marked cards yet. Flag cards during review to see them here.
          </Text>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={{
            paddingTop: 16,
            paddingHorizontal: side,
            paddingBottom: insets.bottom + 20,
            gap: 16,
          }}
        >
          {renderSection(
            "recent",
            "Recent",
            windows,
            (r) => r.windowLabel,
            (r) => r.displayLabel,
          )}
          {renderSection(
            "days",
            "Days",
            days,
            (d) => d.dayLabel,
            (d) => d.displayLabel,
          )}
          {renderSection(
            "weeks",
            "Weeks",
            weeks,
            (w) => w.weekLabel,
            (w) => w.displayLabel,
          )}
          {renderSection(
            "months",
            "Months",
            months,
            (m) => m.monthLabel,
            (m) => m.displayLabel,
          )}
        </ScrollView>
      )}
    </CustomHeaderScreen>
  );
}

export default withBuiltInLists(MarkedForReviewScreen, { param: "listId", hasHeader: false });
