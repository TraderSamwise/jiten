/** Whether it is laid out but not seen. By inline styles, as computed ones take jsdom seconds. */
export function isInvisible(element: Element | null): boolean {
  const own = (element as HTMLElement | null)?.style?.visibility;
  if (!element || (own && own !== "inherit")) return own === "hidden";
  return isInvisible(element.parentElement);
}

/** The texts and names that a screen reader finds in a page, in their order, without what is hidden. */
export function heard(root: Element): string[] {
  const { Node } = root.ownerDocument.defaultView!;
  const found: string[] = [];
  const visit = (element: Element) => {
    if ((element as HTMLElement).style?.display === "none") return;
    if (element.getAttribute("aria-hidden") === "true") return;
    const isSeen = !isInvisible(element);
    const name = isSeen && element.getAttribute("aria-label");
    if (name) found.push(name);
    // Of a button the name is all there is.
    if (name && element.matches("button")) return;
    for (const child of element.childNodes) {
      if (child.nodeType === Node.ELEMENT_NODE) visit(child as Element);
      else if (isSeen && child.textContent!.trim()) found.push(child.textContent!);
    }
  };
  visit(root);
  return found;
}
