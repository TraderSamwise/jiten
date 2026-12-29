import * as React from "react";
import { Pressable as BarePressable, type PressableProps as BareProps } from "react-native";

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
const PASS_THROUGH = { pointerEvents: "none" } as const;

/** What react-native has, and it says that it is a button. On the web it is one, so Space acts. */
const Pressable = React.forwardRef<React.ComponentRef<typeof BarePressable>, PressableProps>(
  ({ selected, pressedBy, ...props }, ref) => (
    <BarePressable
      ref={ref}
      {...(pressedBy === "pointer" ? POINTER : { accessibilityRole: "button" })}
      // The web only knows `aria-pressed` of a button, and the phones only `selected`.
      {...(selected !== undefined && {
        accessibilityState: { selected },
        "aria-pressed": selected,
      })}
      {...props}
      {...(pressedBy === "keys" && { style: PASS_THROUGH })}
    />
  ),
);
Pressable.displayName = "Pressable";

export { Pressable };
