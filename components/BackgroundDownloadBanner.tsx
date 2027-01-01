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
import { cn } from "@/lib/utils";

const TAB_BAR_HEIGHT = 49;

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

export function BackgroundDownloadBanner() {
  const { backgroundStatus } = useDatabase();
  const { syncStatus, syncProgress, syncLabel, lastError, isSilentSync, isLibraryLate } = useSync();
  const insets = useSafeAreaInsets();
  const segments = useSegments();

  const onAuthScreen = segments[0] === "sign-in" || segments[0] === "sign-up";

  const isWaiting = useIsWaitingForLastAccount();
  const isSyncing = syncStatus === "syncing";
  const activeItem = backgroundStatus.find(
    (item) => item.state === "downloading" || item.state === "importing",
  );

  const isCourse = activeItem?.key === "course";
  const share = activeItem
    ? shareDone(backgroundStatus.filter(({ key }) => (key === "course") === isCourse))
    : 0;

  // Show error state briefly when sync fails, or until the next sync starts
  const [showError, setShowError] = useState(false);
  useEffect(() => {
    setShowError(syncStatus === "error");
    if (syncStatus !== "error") return;
    const timer = setTimeout(() => setShowError(false), 15_000);
    return () => clearTimeout(timer);
  }, [syncStatus]);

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

  // `LateLibraryNotice` has the word then.
  if (!hasActivity || onAuthScreen || isLibraryLate) return null;

  const isWeb = Platform.OS === "web";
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

  const Label = !isWaiting && showError ? AnnouncedText : Text;
  const barColor = showError ? "bg-destructive" : "bg-primary";

  return (
    <View
      style={{
        position: "absolute",
        ...(isWeb
          ? { top: 56, left: 20, right: 20 }
          : { bottom: insets.bottom > 0 ? 0 : TAB_BAR_HEIGHT, left: 0, right: 0 }),
      }}
      pointerEvents="box-none"
    >
      <View className="h-px bg-border" pointerEvents="none">
        <View className={`h-full ${barColor}`} style={{ width: `${displayPercent}%` }} />
      </View>
      <View
        className={cn(
          "flex-row items-start justify-center px-4 pt-1 pb-4",
          !isWeb && "bg-secondary",
        )}
        pointerEvents="none"
      >
        <Label
          className={`text-xs ${showError ? "text-destructive" : "text-secondary-foreground"}`}
        >
          {label}
        </Label>
      </View>
    </View>
  );
}
