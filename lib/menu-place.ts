/** Kept between a menu and the edge of the window, or what it belongs to. */
const GAP = 8;

interface MenuSpace {
  /** Where the menu starts if it opens downwards. */
  top: number;
  /** With everything in it. Next to nothing until that is measured. */
  height: number;
  windowHeight: number;
  insets: { top: number; bottom: number };
}

/**
 * Below its button if a menu fits there, else above it, else where there is more room. It has to
 * scroll there, as `maxHeight` ends it at the edge of the window.
 */
export function placeMenu({ top, height, windowHeight, insets }: MenuSpace) {
  const below = windowHeight - top - GAP;
  if (height < below) return { top, maxHeight: below };
  const above = top - GAP - Math.max(insets.top, GAP);
  const belowBar = below - insets.bottom;
  if (height > above && belowBar >= above) return { top, maxHeight: belowBar };
  return { bottom: windowHeight - top + GAP, maxHeight: above };
}
