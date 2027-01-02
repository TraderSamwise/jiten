import { useEffect } from "react";
import { useNavigationContainerRef, useRouter, useSegments } from "expo-router";
import { useAuth } from "@/lib/auth";

const AUTH_SCREENS = ["sign-in", "sign-up", "sso-callback"];
const isAuthScreen = (page: string) => AUTH_SCREENS.includes(page);

export function useOnAuthScreen(): boolean {
  const [page] = useSegments() as string[];
  return isAuthScreen(page);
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
  const container = useNavigationContainerRef();

  /** How many are on top of each other. Zero if there is nothing below them to go back to. */
  function countAuthScreens(): number {
    let stack: { routes: { name: string; state?: any }[] } | undefined = container.getRootState();
    while (stack && !isAuthScreen(stack.routes.at(-1)!.name)) stack = stack.routes.at(-1)!.state;
    const below = stack?.routes.findLastIndex(({ name }) => !isAuthScreen(name)) ?? -1;
    return below === -1 ? 0 : stack!.routes.length - 1 - below;
  }

  useEffect(() => {
    if (!onAuthScreen) hasSeenTabs = true;
    if (!onAuthScreen || !isLoaded || !isSignedIn) return;
    const count = hasSeenTabs ? countAuthScreens() : 0;
    // Not `dismissAll()`: below the tabs in use can be others that were never on the screen.
    if (count > 0) router.dismiss(count);
    else router.dismissTo("/dictionary");
  }, [isSignedIn, isLoaded, onAuthScreen]);

  return null;
}
