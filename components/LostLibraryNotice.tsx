import React, { useEffect, useReducer, useState } from "react";
import { Platform, View } from "react-native";
import { useRouter, useSegments } from "expo-router";
import { useIsFocused } from "@react-navigation/native";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import { isClosedUserDbConnectionError } from "@/db/db-errors";
import { useUserDb } from "@/db/user-provider";
import { useAnnouncement } from "@/hooks/useAnnouncement";
import { useIsSignedOut } from "@/lib/auth";
import { env } from "@/lib/env";
import { forgetOldLibrary, lookAtLibrary } from "@/lib/website-library";
import { useListsStore } from "@/stores/lists";

const HAS_AUTH = !!env.CLERK_PUBLISHABLE_KEY;
const SAYS =
  "Your lists and books are not in this browser any more. A browser can delete what a website has stored, for example when the disk is full.";
const WAYS = HAS_AUTH
  ? "If you have an account, sign in and they come back. If you have a backup, use Import Data in Settings."
  : "If you have a backup, use Import Data in Settings.";

/**
 * On the website: has the browser keep the library once there is something in it, and says so if it
 * is gone all the same. With a row of its own on the first page of each tab.
 */
export function LostLibraryNotice() {
  const userDb = useUserDb();
  // With an account the sync brings all of it back.
  const isSignedOut = useIsSignedOut() || !HAS_AUTH;
  const router = useRouter();
  const segments = useSegments() as string[];
  const isOnScreen = useIsFocused();
  const page = segments.join("/");
  const ownLists = useListsStore((s) => s.lists.filter((list) => !list.isDefault).length);
  const [isLost, setIsLost] = useState(false);
  // Or what was deleted on this page would be missed once the tab is closed.
  const [turns, noteTurn] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    document.addEventListener("visibilitychange", noteTurn);
    return () => document.removeEventListener("visibilitychange", noteTurn);
  }, []);

  // Again on each page, as a book or a session may have been begun on the last one.
  useEffect(() => {
    if (!userDb) return;
    let isCurrent = true;
    lookAtLibrary(userDb)
      .then((lost) => isCurrent && setIsLost(lost))
      .catch((err) => {
        if (isCurrent && !isClosedUserDbConnectionError(err))
          console.warn("[library] could not look what is in it:", err);
      });
    return () => {
      isCurrent = false;
    };
  }, [userDb, page, ownLists, turns]);

  const isNews = isLost && isSignedOut;
  const isShown = isNews && isOnScreen && segments[0] === "(tabs)" && segments.length === 2;
  // Once, and not each time that a page with it comes back.
  const [isTold, setIsTold] = useState(false);
  if (isTold !== (isNews && (isShown || isTold))) setIsTold(!isTold);
  useAnnouncement(isTold && `${SAYS} ${WAYS}`);

  if (!isShown) return null;
  return (
    <View className="gap-2 border-t border-border bg-secondary px-4 py-3">
      <Text className="text-sm text-secondary-foreground">{`${SAYS} ${WAYS}`}</Text>
      <View className="flex-row flex-wrap gap-2">
        {HAS_AUTH && <Button size="sm" label="Sign in" onPress={() => router.push("/sign-in")} />}
        {segments[1] !== "settings" && (
          <Button
            size="sm"
            variant="outline"
            label="Open Settings"
            onPress={() => router.push("/settings")}
          />
        )}
        <Button
          size="sm"
          variant="outline"
          label="Close"
          onPress={() => {
            forgetOldLibrary();
            setIsLost(false);
          }}
        />
      </View>
    </View>
  );
}
