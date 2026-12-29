import { createContext } from "react";
import type { AccessibilityActionEvent } from "react-native";

export interface RowAction {
  label: string;
  onPress: () => void;
}

/** What a swipe over the row offers, for VoiceOver and TalkBack to list on the buttons in it. */
export const RowActions = createContext<RowAction[]>([]);

export function rowActionProps(actions: RowAction[]) {
  if (actions.length === 0) return undefined;
  return {
    accessibilityActions: actions.map(({ label }) => ({ name: label, label })),
    onAccessibilityAction: ({ nativeEvent }: AccessibilityActionEvent) =>
      actions.find(({ label }) => label === nativeEvent.actionName)?.onPress(),
  };
}
