import React, { useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import type { SQLiteDatabase } from "expo-sqlite";
import { DataNotReady } from "@/components/DataNotReady";
import { AnnouncedText } from "@/components/ui/announced-text";
import { Text } from "@/components/ui/text";
import { hasInstalledExtendedDb } from "@/db/extended-download";
import { useDatabase } from "@/db/provider";

/** What was found for which id, or why there is none to show. Null if the data is not here. */
interface Found<T> {
  id: number;
  data: T | null;
  absence?: string | null;
}

/**
 * What the extended data has for this id, for a page of its own. Until then `instead` is to be shown:
 * that it loads, or why there is nothing. `read` has to stay the same function.
 */
export function useFromExtendedData<T>(
  what: "counter" | "name",
  id: number,
  read: (extendedDb: SQLiteDatabase, id: number) => Promise<T | null>,
): { data: T; instead: null } | { data: null; instead: React.ReactElement } {
  const { extendedDb, backgroundStatus, isReady } = useDatabase();
  const hasFailed = backgroundStatus.some((b) => b.key === "extended" && b.state === "error");
  const [found, setFound] = useState<Found<T>>();
  const { data = null, absence } = found && Object.is(found.id, id) ? found : {};

  useEffect(() => {
    if (!isReady) return;
    let cancelled = false;
    // It may be on the screen already, from the data that was open before.
    const showAbsence = (absence: string | null) => {
      if (cancelled) return;
      setFound((shown) => (shown?.data && shown.id === id ? shown : { id, data: null, absence }));
    };
    const showFailure = (err: unknown) => {
      console.warn(`could not load the ${what}:`, err);
      showAbsence(`This ${what} could not be loaded.`);
    };

    if (extendedDb) {
      read(extendedDb, id)
        .then((data) => {
          if (cancelled) return;
          const absence = data ? undefined : `This ${what} is not in the dictionary.`;
          setFound({ id, data, absence });
        })
        .catch(showFailure);
    } else {
      hasInstalledExtendedDb()
        .then((isInstalled) => {
          const notYetOpen = `This ${what} will be available once its data is open.`;
          showAbsence(isInstalled && !hasFailed ? notYetOpen : null);
        })
        .catch(showFailure);
    }
    return () => {
      cancelled = true;
    };
  }, [extendedDb, hasFailed, isReady, what, id, read]);

  if (data) return { data, instead: null };
  if (absence === null) {
    const instead = (
      <View className="flex-1 items-center justify-center bg-background">
        <DataNotReady what={`This ${what}`} file="extended" />
      </View>
    );
    return { data: null, instead };
  }
  const instead = absence ? (
    <View className="flex-1 items-center justify-center p-6 bg-background">
      <AnnouncedText className="text-lg text-muted-foreground text-center">{absence}</AnnouncedText>
    </View>
  ) : (
    <View className="flex-1 items-center justify-center bg-background">
      <ActivityIndicator size="large" />
      <Text className="mt-4 text-muted-foreground">Loading {what}...</Text>
    </View>
  );
  return { data: null, instead };
}
