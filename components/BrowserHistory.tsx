import { useEffect } from "react";
import { Platform } from "react-native";
import { router, useNavigationContainerRef } from "expo-router";
import { StackActions } from "@react-navigation/native";
import { answerBrowser } from "@/lib/browser-history";

/** Lets the browser's back and forward buttons open the pages of the app. */
export function BrowserHistory() {
  const container = useNavigationContainerRef();

  useEffect(() => {
    if (Platform.OS !== "web") return;
    return answerBrowser({
      state: () => container.getRootState(),
      pop: (stack, above) => container.dispatch({ ...StackActions.pop(above), target: stack }),
      push: (address) => router.push(address as any),
      replace: (address) => router.replace(address as any),
    });
  }, [container]);

  return null;
}
