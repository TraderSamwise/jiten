import { Platform } from "react-native";
import type { AccessibilityActionEvent } from "react-native";
import type { PressableProps } from "@/components/ui/pressable";

/**
 * For a `Pressable` whose taps a gesture handler takes: what the keys and screen readers do. With
 * `onPress` a phone could answer one tap of a finger twice, once here and once in the gesture.
 */
export function pressBesideGesture(
  press: () => void,
  /** What else a screen reader on a phone offers here, by name. */
  others: Record<string, () => void> = {},
): PressableProps {
  if (Platform.OS === "web") {
    // A browser presses a button again and again while Enter is held down.
    const onKeyDown = (e: KeyboardEvent) => e.repeat && e.preventDefault();
    return { onPress: press, ...{ onKeyDown } };
  }
  // iOS has an event for its double tap. TalkBack's is an action, which iOS would list by name.
  const actions = Platform.OS === "android" ? { activate: press, ...others } : others;
  return {
    onAccessibilityTap: press,
    accessibilityActions: Object.keys(actions).map((name) =>
      name === "activate" ? { name } : { name, label: name },
    ),
    onAccessibilityAction: ({ nativeEvent }: AccessibilityActionEvent) =>
      (actions as Record<string, () => void>)[nativeEvent.actionName]?.(),
  };
}
