import React, { useEffect, useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter, useSegments } from "expo-router";
import { useIsFocused } from "@react-navigation/native";
import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import { hasHadOwner } from "@/db/data-owner";
import { useDatabase } from "@/db/provider";
import { useUserDb } from "@/db/user-provider";
import { useAnnouncement } from "@/hooks/useAnnouncement";
import { useAuth, useIsSignedOut } from "@/lib/auth";
import { X } from "@/lib/icons";

const SAYS = "You are signed out. Your lists and progress are kept on this device.";

/** Closed for as long as the app runs. In a browser a reload does not bring it back either. */
const KEY = "signed-out-notice-closed";
let isClosedHere = false;
const wasClosed = () =>
  Platform.OS === "web" ? sessionStorage.getItem(KEY) !== null : isClosedHere;
function noteClosed(isClosed: boolean) {
  if (Platform.OS !== "web") isClosedHere = isClosed;
  else if (isClosed) sessionStorage.setItem(KEY, "1");
  else sessionStorage.removeItem(KEY);
}

/** Whether somebody was signed in on this device, and is not any more. */
function useHasLeft() {
  const { isSignedIn } = useAuth();
  const isSignedOut = useIsSignedOut();
  const userDb = useUserDb();
  const [hasOwner, setHasOwner] = useState(false);
  useEffect(() => {
    if (isSignedIn) noteClosed(false); // The next time it is news again.
    if (!isSignedOut || !userDb) return;
    let isCurrent = true;
    hasHadOwner(userDb)
      .then((had) => isCurrent && setHasOwner(had))
      .catch((err) => {
        if (isCurrent) console.warn("[SignedOutNotice] Could not read the data's owner:", err);
      });
    return () => {
      isCurrent = false;
    };
  }, [isSignedIn, isSignedOut, userDb]);
  return isSignedOut && hasOwner;
}

/**
 * For who comes back with an expired sign-in. It has a row of its own on the first page of each
 * tab. A book, a game or a study session keeps its room, and would be laid out anew.
 */
export function SignedOutNotice() {
  const hasLeft = useHasLeft();
  const [isClosed, setIsClosed] = useState(false);
  const router = useRouter();
  const segments = useSegments() as string[];
  // A start at "/" has expo-router put other tabs below the ones in use.
  const isOnScreen = useIsFocused();
  const insets = useSafeAreaInsets();
  const { backgroundStatus } = useDatabase();

  // Where no home bar leaves it room below the tabs, `BackgroundDownloadBanner` lies here.
  const isUnderBanner =
    Platform.OS !== "web" &&
    insets.bottom === 0 &&
    backgroundStatus.some(({ state }) => state === "downloading" || state === "importing");
  const isShown =
    hasLeft &&
    isOnScreen &&
    !isClosed &&
    !wasClosed() && // Or in the tabs below, after a start at "/".
    !isUnderBanner &&
    segments[0] === "(tabs)" &&
    segments.length === 2;

  // Once, and not each time that a page with it comes back.
  const [isTold, setIsTold] = useState(false);
  if (isShown && !isTold) setIsTold(true);
  useAnnouncement(isTold && SAYS);

  if (!isShown) return null;
  return (
    <View className="flex-row items-stretch border-t border-border bg-secondary">
      <Pressable
        onPress={() => router.push("/sign-in")}
        className="min-h-12 flex-1 justify-center py-2 pl-4 active:opacity-70"
      >
        <Text className="text-sm text-secondary-foreground">
          {`${SAYS} `}
          <Text className="text-sm font-medium text-link">Sign in</Text>
        </Text>
      </Pressable>
      <Pressable
        accessibilityLabel="Close"
        onPress={() => {
          noteClosed(true);
          setIsClosed(true);
        }}
        className="w-14 items-center justify-center active:opacity-70"
      >
        <X size={18} className="text-muted-foreground" />
      </Pressable>
    </View>
  );
}
