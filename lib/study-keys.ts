/** Which keys of the browser are the study page's. It listens to the whole document. */

const isDialogOpen = () => document.querySelector('[aria-modal="true"]') !== null;

const isTextField = (element: Element | null) =>
  !!element?.closest("input, textarea, select, [contenteditable='true']");

/** Of an input method that is writing Japanese, for example. */
export const isComposing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;

/**
 * Whether a key turns or rates the card. `isInView`: the card is on the screen, not another page or a spinner.
 * `isTurned`: the answer shows, so that the card's own text field is done with.
 */
export function isStudyKey(
  e: KeyboardEvent,
  { isInView, isTurned }: { isInView: boolean; isTurned: boolean },
): boolean {
  if (!isInView || isDialogOpen()) return false;
  if (isComposing(e) || e.metaKey || e.ctrlKey || e.altKey) return false;

  const focused = document.activeElement;
  if (isTextField(focused)) return isTurned;
  // Space too, though a button without a role ignores it: it must not do what another one says.
  const isOnControl = !!focused && (focused as HTMLElement).tabIndex >= 0;
  return !(isOnControl && (e.key === "Enter" || e.key === " "));
}

/** Lets go of what has the focus, so that the keys are the study page's. Returns what had it. */
export function dropFocus(): HTMLElement | null {
  if (isDialogOpen()) return null;
  const focused = document.activeElement as HTMLElement | null;
  focused?.blur();
  return focused;
}

/** Has a click, unlike Tab, not leave the focus on a button, which would then keep Enter. */
export function keepFocusOffClicked(e: MouseEvent) {
  if (isDialogOpen() || isTextField(e.target as Element)) return;
  e.preventDefault();
  dropFocus();
}
