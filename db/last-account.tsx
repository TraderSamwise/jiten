import React, { useSyncExternalStore } from "react";
import { ActivityIndicator, View } from "react-native";
import { Text } from "@/components/ui/text";

/** Most accounts are gone before this, and a notice would only flash. */
const NOTICE_AFTER_MS = 500;

let waiting = 0;
const listeners = new Set<() => void>();
const count = (change: number) => {
  waiting += change;
  listeners.forEach((tell) => tell());
};

/** Waits until the last account's database has closed, and tells the user if that takes long. */
export async function waitForLastAccount(closed: Promise<void>): Promise<void> {
  let isShown = false;
  const timer = setTimeout(() => {
    isShown = true;
    count(1);
  }, NOTICE_AFTER_MS);
  try {
    await closed;
  } finally {
    clearTimeout(timer);
    if (isShown) count(-1);
  }
}

/** Over the screens, which are empty until their account has its database. */
export function LastAccountNotice() {
  const isWaiting = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => waiting > 0,
    () => false,
  );
  if (!isWaiting) return null;
  return (
    <View
      className="absolute inset-0 items-center justify-center bg-background px-8"
      accessibilityLiveRegion="polite"
    >
      <ActivityIndicator size="large" />
      <Text className="mt-4 text-center text-muted-foreground">
        Saving the last work of the account that was open here. This can take a few seconds.
      </Text>
    </View>
  );
}
