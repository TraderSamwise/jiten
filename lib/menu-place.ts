import { Dimensions, type View } from "react-native";
import { measureInViewport } from "@/lib/viewport-position";

/** Kept between a menu and the edge of the window. */
const EDGE = 8;
/** Kept between a menu and its button. */
const GAP = 4;

/** The edges of a menu's button: from the top of the window, and the last from its right side. */
export interface MenuButton {
  top: number;
  bottom: number;
  right: number;
}

export function measureMenuButton(view: View | null, then: (button: MenuButton) => void) {
  measureInViewport(view, (x, y, width, height) => {
    const right = Dimensions.get("window").width - x - width;
    then({ top: y, bottom: y + height, right });
  });
}

interface MenuSpace {
  button: MenuButton;
  /** With everything in it. Next to nothing until that is measured. */
  height: number;
  /** Of what the menu is drawn in. */
  windowHeight: number;
  insets: { top: number; bottom: number };
}

/**
 * Below its button if a menu fits there, else above it, else where there is more room. It has to
 * scroll there, as `maxHeight` ends it at the edge of the window.
 */
export function placeMenu({ button, height, windowHeight, insets }: MenuSpace) {
  const { right } = button;
  const top = button.bottom + GAP;
  const below = windowHeight - top - EDGE;
  if (height < below) return { right, top, maxHeight: below };
  const above = button.top - GAP - Math.max(insets.top, EDGE);
  const belowBar = below - insets.bottom;
  if (height > above && belowBar >= above) return { right, top, maxHeight: belowBar };
  return { right, bottom: windowHeight - button.top + GAP, maxHeight: above };
}
