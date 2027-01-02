import { useEffect, useState, type RefObject } from "react";
import { AccessibilityInfo, type View } from "react-native";

/** Whether VoiceOver or TalkBack runs, also once it is turned on or off while the app is open. */
export function useIsScreenReaderOn(): boolean {
  const [isOn, setIsOn] = useState(false);
  useEffect(() => {
    let isKnown = false;
    const tell = (next: boolean) => {
      isKnown = true;
      setIsOn(next);
    };
    const subscription = AccessibilityInfo.addEventListener("screenReaderChanged", tell);
    AccessibilityInfo.isScreenReaderEnabled().then(
      // What it was when asked, which a change since then is newer than.
      (wasOn) => !isKnown && tell(wasOn),
      (err) => console.warn("[screen-reader] could not ask whether one runs", err),
    );
    return () => {
      isKnown = true;
      subscription.remove();
    };
  }, []);
  return isOn;
}

/** Takes the screen reader there, as what it was on has gone or is covered. */
export function focusScreenReader(on: RefObject<View | null>): void {
  if (on.current) AccessibilityInfo.sendAccessibilityEvent(on.current, "focus");
}
