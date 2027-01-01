import { AccessibilityInfo } from "react-native";

/** Lets a screen reader say what changed away from its focus. */
export function announce(message: string): () => void {
  // After what VoiceOver is saying, mostly of the button that was just pressed. Else it is cut off.
  AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });
  // It was never in the page.
  return () => {};
}
