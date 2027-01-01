import React, { useEffect, useState } from "react";
import { View, ActivityIndicator } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { AnnouncedText } from "@/components/ui/announced-text";
import { Text } from "@/components/ui/text";
import { Card } from "@/components/ui/card";
import { EntryCard } from "@/components/EntryCard";
import { DataNotReady } from "@/components/DataNotReady";
import { KanjiLinks } from "@/components/KanjiLinks";
import { hasInstalledExtendedDb } from "@/db/extended-download";
import { useDatabase } from "@/db/provider";
import { getCounter, getNounsForCounter } from "@/db/counter-search";
import { getEntries } from "@/db/search";
import type { CounterEntry, DictEntry } from "@/db/types";
import { useSidePadding } from "@/lib/use-container-width";

const NOT_YET_OPEN = "This counter will be available once the extended data is open.";
const NOT_LOADED = "This counter could not be loaded.";
const NOT_IN_DICTIONARY = "This counter is not in the dictionary.";

/** What was found for which id: a counter, or why there is none to show. Null if its data is not here. */
interface Found {
  id: number;
  counter: CounterEntry | null;
  absence?: string | null;
}

/** With fewer the list would look as if it were unfinished. */
const LEAST_NOUNS = 3;

const renderNoun = ({ item }: { item: DictEntry }) => <EntryCard entry={item} />;

interface CounterDetailProps {
  counterId: number;
}

export function CounterDetail({ counterId }: CounterDetailProps) {
  const side = useSidePadding("list");
  const { dictDb, extendedDb, backgroundStatus, isReady } = useDatabase();
  const hasFailed = backgroundStatus.some((b) => b.key === "extended" && b.state === "error");
  const [found, setFound] = useState<Found>();
  const { counter = null, absence } = found && Object.is(found.id, counterId) ? found : {};
  const [words, setWords] = useState<{ id: number; entries: DictEntry[] }>();
  const entries = words?.id === counterId ? words.entries : [];

  useEffect(() => {
    if (!isReady) return;
    let cancelled = false;
    // The counter may be on the screen already, from the data that was open before.
    const showAbsence = (absence: string | null) => {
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
          showAbsence(isInstalled && !hasFailed ? NOT_YET_OPEN : null);
        })
        .catch(showFailure);
    }

    if (dictDb && extendedDb) {
      getNounsForCounter(dictDb, counterId)
        .then((ids) => (ids.length >= LEAST_NOUNS ? getEntries(dictDb, ids) : []))
        .then((entries) => {
          if (!cancelled) setWords({ id: counterId, entries });
        })
        .catch((err) => console.warn("[CounterDetail] could not load the nouns", err));
    }
    return () => {
      cancelled = true;
    };
  }, [extendedDb, dictDb, hasFailed, isReady, counterId]);

  if (!counter) {
    if (absence === null) {
      return (
        <View className="flex-1 items-center justify-center bg-background">
          <DataNotReady what="This counter" file="extended" />
        </View>
      );
    }
    if (absence) {
      return (
        <View className="flex-1 items-center justify-center p-6 bg-background">
          <AnnouncedText className="text-lg text-muted-foreground text-center">
            {absence}
          </AnnouncedText>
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
    <View className="flex-1 bg-background">
      <FlashList
        data={entries}
        renderItem={renderNoun}
        keyExtractor={(entry) => String(entry.id)}
        contentContainerStyle={{ paddingVertical: 16, paddingHorizontal: side }}
        ListHeaderComponent={
          <View>
            <View className="mb-4 items-center">
              <KanjiLinks text={counter.counterKanji} />
              <Text className="mt-1 text-lg text-muted-foreground">{counter.counterReading}</Text>
              {counter.counterGloss && (
                <Text className="mt-1 text-center text-sm text-muted-foreground">
                  {counter.counterGloss}
                </Text>
              )}
            </View>

            <Card className="mb-4">
              <Text className="text-sm font-medium text-muted-foreground mb-2">Readings</Text>
              {counter.readings.map((r) => (
                <View
                  key={r.number}
                  className="flex-row items-center py-2 border-b border-border/30 last:border-b-0"
                >
                  <Text className="w-10 text-base text-muted-foreground">{r.number}</Text>
                  <Text className="w-20 text-lg font-medium text-foreground">
                    {r.combinedKanji}
                  </Text>
                  <Text className="flex-1 text-base text-foreground">{r.reading}</Text>
                </View>
              ))}
            </Card>

            {entries.length > 0 && (
              <Text className="text-sm font-medium text-muted-foreground mb-2">
                Words counted with {counter.counterKanji}
              </Text>
            )}
          </View>
        }
      />
    </View>
  );
}
