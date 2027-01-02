import React, { useEffect, useRef, useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSegments } from "expo-router";
import { AnnouncedText } from "@/components/ui/announced-text";
import { Text } from "@/components/ui/text";
import type { BackgroundDownloadItem } from "@/db/dict-download";
import { useDatabase } from "@/db/provider";
import { useSync } from "@/db/sync-provider";
import { useIsWaitingForLastAccount } from "@/db/last-account";
import { SYNC_UNAVAILABLE } from "@/lib/sync-unavailable";
import { useShowsSyncError } from "@/hooks/useShowsSyncError";
import { cn } from "@/lib/utils";

/**
 * Of all files that are coming, so that it does not begin again with each. Not of those that wait
 * for Wi-Fi. One that failed is done with.
 */
function shareDone(items: BackgroundDownloadItem[]): number {
  const done = items
    .filter(({ state }) => state !== "deferred")
    .map(({ state, progress }) => (state === "ready" || state === "error" ? 1 : progress));
  return done.reduce((sum, each) => sum + each, 0) / done.length;
}

const STATE_LABELS: Record<string, string> = {
  downloading: "Downloading",
  importing: "Importing",
  pending: "Preparing",
  deferred: "Waiting for Wi-Fi",
};

/** What the strip below the tabs has room for, above the home bar. Nobody can press there. */
const STRIP = { bottom: 0, left: 0, right: 0, paddingBottom: 12 } as const;
/** Between the tabs, which the website has at the top, and the title of the page. */
const GAP = { top: 56, left: 20, right: 20, paddingBottom: 16 } as const;

/**
 * What is being loaded or synced, and why that failed. It is there twice, and each time shows only
 * what is for that place: in a strip that is free anyway (`inRow` false), which has one line, or in
 * a row that pages make room for. A book, a game or a study session keeps its room, but for an error.
 */
export function BackgroundDownloadBanner({ inRow = false }: { inRow?: boolean }) {
  const { backgroundStatus } = useDatabase();
  const { syncStatus, syncProgress, syncLabel, lastError, isSilentSync, isLibraryLate } = useSync();
  const insets = useSafeAreaInsets();
  const segments = useSegments() as string[];

  const isWaiting = useIsWaitingForLastAccount();
  const isSyncing = syncStatus === "syncing";
  const activeItem = backgroundStatus.find(
    (item) => item.state === "downloading" || item.state === "importing",
  );

  const isCourse = activeItem?.key === "course";
  const share = activeItem
    ? shareDone(backgroundStatus.filter(({ key }) => (key === "course") === isCourse))
    : 0;

  const showError = useShowsSyncError();

  const hasActivity = isWaiting || (isSilentSync ? false : isSyncing) || showError || !!activeItem;
  const targetPercent =
    isWaiting || showError
      ? 100
      : isSyncing
        ? Math.round(syncProgress * 100)
        : Math.round(share * 100);

  // Smoothly animate displayPercent toward targetPercent via interval
  const [displayPercent, setDisplayPercent] = useState(0);
  const targetRef = useRef(0);
  const displayRef = useRef(0);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (!hasActivity) {
      targetRef.current = 0;
      displayRef.current = 0;
      setDisplayPercent(0);
      if (intervalRef.current) clearInterval(intervalRef.current);
      intervalRef.current = null;
      return;
    }

    targetRef.current = targetPercent;

    if (!intervalRef.current) {
      intervalRef.current = setInterval(() => {
        const target = targetRef.current;
        const current = displayRef.current;
        if (current < target) {
          // Move 1% per tick toward target
          const next = Math.min(current + 1, target);
          displayRef.current = next;
          setDisplayPercent(next);
        }
      }, 30);
    }

    // If target jumped ahead of display, let the interval catch up naturally
    // But if target jumped WAY ahead (>30%), snap closer to avoid slow crawl. At the end
    // always, as the banner goes half a second later and is to be full by then.
    if (targetPercent - displayRef.current > (targetPercent === 100 ? 10 : 30)) {
      displayRef.current = targetPercent - 10;
      setDisplayPercent(displayRef.current);
    }

    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
      intervalRef.current = null;
    };
  }, [targetPercent, hasActivity]);

  const isMessage = isWaiting || showError;
  const isWeb = Platform.OS === "web";
  const hasStrip = isWeb || (Platform.OS === "ios" && insets.bottom > 0);
  const isHere = inRow === (isMessage || !hasStrip);
  // `LateLibraryNotice` has the word then.
  if (!hasActivity || !isHere || segments[0] !== "(tabs)" || isLibraryLate) return null;

  const errorDetail = lastError
    ? lastError.length > 80
      ? lastError.slice(0, 80) + "..."
      : lastError
    : null;
  const label = isWaiting
    ? "Your data opens once the work of the last account is saved. This can take a few seconds."
    : showError
      ? lastError === SYNC_UNAVAILABLE
        ? `${SYNC_UNAVAILABLE} It is tried again by itself.`
        : `Sync failed${errorDetail ? ` — ${errorDetail}` : ""}`
      : isSyncing
        ? `Syncing${syncLabel ? ` — ${syncLabel}` : "..."}`
        : `${STATE_LABELS[activeItem!.state] ?? "Preparing"} ${isCourse ? "the course" : "the rest of the dictionary"}... ${Math.round(share * 100)}%`;

  const bar = (
    <View className="h-px bg-border">
      <View
        className={cn("h-full", showError ? "bg-destructive" : "bg-primary")}
        style={{ width: `${displayPercent}%` }}
      />
    </View>
  );
  if (!inRow)
    return (
      <View style={{ position: "absolute", ...(isWeb ? GAP : STRIP) }} pointerEvents="none">
        {bar}
        <Text
          className="px-4 pt-1 text-center text-xs text-secondary-foreground"
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
        >
          {label}
        </Text>
      </View>
    );

  const isFirstPageOfTab = segments.length === 2;
  if (!isMessage && !isFirstPageOfTab) return <View style={{ marginTop: -1 }}>{bar}</View>;
  const Label = !isWaiting && showError ? AnnouncedText : Text;
  return (
    <View className="bg-secondary">
      {bar}
      <Label
        className={cn(
          "px-4 py-1 text-center text-xs",
          showError ? "text-destructive" : "text-secondary-foreground",
        )}
      >
        {label}
      </Label>
    </View>
  );
}
