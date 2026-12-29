import React, { useEffect, useState } from "react";
import { View, ScrollView, ActivityIndicator } from "react-native";
import { Text } from "@/components/ui/text";
import { Card } from "@/components/ui/card";
import { EntryCard } from "@/components/EntryCard";
import { hasInstalledExtendedDb } from "@/db/extended-download";
import { useDatabase } from "@/db/provider";
import { useTabRouter } from "@/lib/navigation";
import { getCounter, getNounsForCounter } from "@/db/counter-search";
import { getEntries } from "@/db/search";
import type { CounterEntry, DictEntry } from "@/db/types";

function isKanji(code: number): boolean {
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0xf900 && code <= 0xfaff)
  );
}

const NOT_YET_DOWNLOADED = "This counter will be available after the extended data downloads.";
const NOT_YET_OPEN = "This counter will be available once the extended data is open.";
const NOT_LOADED = "This counter could not be loaded.";
const NOT_IN_DICTIONARY = "This counter is not in the dictionary.";

/** What was found for which id: a counter, or why there is none to show. */
interface Found {
  id: number;
  counter: CounterEntry | null;
  absence?: string;
}

interface CounterDetailProps {
  counterId: number;
}

export function CounterDetail({ counterId }: CounterDetailProps) {
  const { dictDb, extendedDb, backgroundStatus, isReady } = useDatabase();
  const hasFailed = backgroundStatus.some((b) => b.key === "extended" && b.state === "error");
  const tabRouter = useTabRouter();
  const [found, setFound] = useState<Found>();
  const { counter = null, absence } = found && Object.is(found.id, counterId) ? found : {};
  const [words, setWords] = useState<{ id: number; entries: DictEntry[] }>();
  const entries = words?.id === counterId ? words.entries : [];

  useEffect(() => {
    if (!isReady) return;
    let cancelled = false;
    // The counter may be on the screen already, from the data that was open before.
    const showAbsence = (absence: string) => {
      if (cancelled) return;
      setFound((shown) =>
        shown?.counter && shown.id === counterId
          ? shown
          : { id: counterId, counter: null, absence },
      );
    };
    const showFailure = (err: unknown) => {
      console.warn("[CounterDetail] could not load the counter", err);
      showAbsence(NOT_LOADED);
    };

    if (extendedDb) {
      getCounter(extendedDb, counterId)
        .then((counter) => {
          if (cancelled) return;
          setFound({ id: counterId, counter, absence: counter ? undefined : NOT_IN_DICTIONARY });
        })
        .catch(showFailure);
    } else {
      hasInstalledExtendedDb()
        .then((isInstalled) => {
          if (!isInstalled) showAbsence(NOT_YET_DOWNLOADED);
          else showAbsence(hasFailed ? NOT_LOADED : NOT_YET_OPEN);
        })
        .catch(showFailure);
    }

    if (dictDb && extendedDb) {
      getNounsForCounter(extendedDb, counterId)
        .then((ids) => (ids.length > 0 ? getEntries(dictDb, ids) : []))
        .then((entries) => {
          if (!cancelled) setWords({ id: counterId, entries });
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [extendedDb, dictDb, hasFailed, isReady, counterId]);

  if (!counter) {
    if (absence) {
      return (
        <View className="flex-1 items-center justify-center p-6 bg-background">
          <Text className="text-lg text-muted-foreground text-center">{absence}</Text>
        </View>
      );
    }
    return (
      <View className="flex-1 items-center justify-center bg-background">
        <ActivityIndicator size="large" />
        <Text className="mt-4 text-muted-foreground">Loading counter...</Text>
      </View>
    );
  }

  return (
    <ScrollView className="flex-1 bg-background px-4 pt-4">
      {/* Header */}
      <View className="mb-4 items-center">
        <Text className="text-4xl font-bold text-foreground">
          {[...counter.counterKanji].map((ch, i) =>
            isKanji(ch.codePointAt(0)!) ? (
              <Text
                key={i}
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
        <Text className="mt-1 text-lg text-muted-foreground">{counter.counterReading}</Text>
        {counter.counterGloss && (
          <Text className="mt-1 text-center text-sm text-muted-foreground">
            {counter.counterGloss}
          </Text>
        )}
      </View>

      {/* Readings grid */}
      <Card className="mb-4">
        <Text className="text-sm font-medium text-muted-foreground mb-2">Readings</Text>
        {counter.readings.map((r) => (
          <View
            key={r.number}
            className="flex-row items-center py-2 border-b border-border/30 last:border-b-0"
          >
            <Text className="w-10 text-base text-muted-foreground">
              {r.number === "何" ? "何" : r.number}
            </Text>
            <Text className="w-20 text-lg font-medium text-foreground">{r.combinedKanji}</Text>
            <Text className="flex-1 text-base text-foreground">{r.reading}</Text>
          </View>
        ))}
      </Card>

      {/* Nouns that use this counter */}
      {entries.length > 0 && (
        <View className="mb-6">
          <Text className="text-sm font-medium text-muted-foreground mb-2">
            Words counted with {counter.counterKanji}
          </Text>
          {entries.map((entry) => (
            <EntryCard key={entry.id} entry={entry} />
          ))}
        </View>
      )}
    </ScrollView>
  );
}
