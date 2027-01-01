import { useEffect } from "react";
import { useRouter, useSegments } from "expo-router";
import { useAuth } from "@/lib/auth";

export function useOnAuthScreen(): boolean {
  const [page] = useSegments();
  return page === "sign-in" || page === "sign-up";
}

/** Not so below a sign-in opened by its address: expo-router puts tabs there that nobody saw. */
let hasSeenTabs = false;

/**
 * Sends signed-in users on from the auth screens, back to where they came from. Beside the pages,
 * so not before they are there: until then expo-router would mount the whole app anew, and load
 * every database twice.
 */
export function LeaveAuthScreen() {
  const { isSignedIn, isLoaded } = useAuth();
  const onAuthScreen = useOnAuthScreen();
  const router = useRouter();

  useEffect(() => {
    if (!onAuthScreen) hasSeenTabs = true;
    else if (!isLoaded || !isSignedIn) return;
    else if (hasSeenTabs && router.canDismiss()) router.dismissAll();
    else router.dismissTo("/dictionary");
  }, [isSignedIn, isLoaded, onAuthScreen]);

  return null;
}
