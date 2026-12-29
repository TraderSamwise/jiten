import { Platform } from "react-native";
import type { AccessibilityActionEvent } from "react-native";
import { Gesture, PointerType } from "react-native-gesture-handler";
import { runOnJS } from "react-native-reanimated";
import type { PressableProps } from "@/components/ui/pressable";

/**
 * A tap of a finger or the mouse. On the web gesture-handler takes Enter and Space anywhere inside
 * for one as well, also in a text field and on a button that does the same by itself.
 */
export function pointerTap(press: () => void) {
  // The phones have the same number for a tap of an accessibility service, for example.
  const key = Platform.OS === "web" ? PointerType.KEY : null;
  return Gesture.Tap().onEnd((e) => {
    if (e.pointerType !== key) runOnJS(press)();
  });
}

/**
 * For a `Pressable` inside a `pointerTap`: what screen readers do, and the keys on the web. With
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
