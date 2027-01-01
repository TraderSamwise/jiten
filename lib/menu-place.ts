import { useEffect, useRef, useState } from "react";
import { Dimensions, useWindowDimensions, type View } from "react-native";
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

function measureMenuButton(view: View | null, then: (button: MenuButton) => void) {
  measureInViewport(view, (x, y, width, height) => {
    const right = Dimensions.get("window").width - x - width;
    then({ top: y, bottom: y + height, right });
  });
}

/** On iOS the page can get its new size after the window has, and turning takes some 300 ms. */
const TURNED_MS = 500;

/** Where a menu's button is from `measure` to `forget`, also once the window has another size. */
export function useMenuButton() {
  const ref = useRef<View>(null);
  const [button, setButton] = useState<MenuButton>();
  const { width, height } = useWindowDimensions();
  const isOpen = button !== undefined;
  useEffect(() => {
    if (!isOpen) return;
    const follow = () => measureMenuButton(ref.current, setButton);
    follow();
    const timer = setTimeout(follow, TURNED_MS);
    return () => clearTimeout(timer);
  }, [isOpen, width, height]);

  function measure(then: () => void) {
    measureMenuButton(ref.current, (measured) => {
      setButton(measured);
      then();
    });
  }
  return { ref, button, measure, forget: () => setButton(undefined) };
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
 * scroll there, as `maxHeight` ends it at the edge of the window, or at the bar there.
 */
export function placeMenu({ button, height, windowHeight, insets }: MenuSpace) {
  const { right } = button;
  const top = button.bottom + GAP;
  const below = windowHeight - top - Math.max(insets.bottom, EDGE);
  const above = button.top - GAP - Math.max(insets.top, EDGE);
  if (height < below || (height > above && below >= above)) return { right, top, maxHeight: below };
  return { right, bottom: windowHeight - button.top + GAP, maxHeight: above };
}
