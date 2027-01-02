import type { RefObject } from "react";
import type { View } from "react-native";

/** Whether VoiceOver or TalkBack runs. A browser does not tell, so there it is never known to. */
export const useIsScreenReaderOn = () => false;

/** Takes the screen reader there, as what it was on has gone or is covered. */
export function focusScreenReader(_on: RefObject<View | null>): void {}
