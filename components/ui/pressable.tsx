import * as React from "react";
import {
  Platform,
  Pressable as BarePressable,
  type PressableProps as BareProps,
} from "react-native";
import { japaneseLang } from "@/lib/japanese-lang";
import { RowActions, rowActionProps } from "./row-actions";

export interface PressableProps extends BareProps {
  /** For an option or a toggle: whether it is the chosen one. */
  selected?: boolean;
  /**
   * For an area with other controls inside, which no button may have. The area takes the
   * "pointer", and a part of it without controls does the same for the "keys" and screen readers.
   */
  pressedBy?: "pointer" | "keys";
}

const POINTER = { accessible: false, tabIndex: -1 } as const;
// The area shows that it is pressed, so on the web the mouse goes through to it. Not on a phone,
// where TalkBack would not find under a finger what lets touches through.
const PASS_THROUGH = { pointerEvents: "none" } as const;

/** What react-native has, and it says that it is a button. On the web it is one, so Space acts. */
const Pressable = React.forwardRef<React.ComponentRef<typeof BarePressable>, PressableProps>(
  ({ selected, pressedBy, ...props }, ref) => {
    const rowActions = React.useContext(RowActions);
    return (
      <BarePressable
        ref={ref}
        {...(pressedBy === "pointer"
          ? POINTER
          : { accessibilityRole: "button", ...rowActionProps(rowActions) })}
        {...japaneseLang(props.accessibilityLabel)}
        // The web only knows `aria-pressed` of a button, and the phones only `selected`.
        {...(selected !== undefined && {
          accessibilityState: { selected },
          "aria-pressed": selected,
        })}
        {...props}
        {...(pressedBy === "keys" && Platform.OS === "web" && PASS_THROUGH)}
      />
    );
  },
);
Pressable.displayName = "Pressable";

export { Pressable };
