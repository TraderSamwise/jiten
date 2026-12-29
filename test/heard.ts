/** The texts and names that a screen reader finds in a page, in their order, without what is hidden. */
export function heard(root: Element): string[] {
  const { getComputedStyle, Node } = root.ownerDocument.defaultView!;
  const found: string[] = [];
  const visit = (element: Element) => {
    const { display, visibility } = getComputedStyle(element);
    if (display === "none" || element.getAttribute("aria-hidden") === "true") return;
    const name = visibility === "hidden" ? null : element.getAttribute("aria-label");
    // Of a button the name is all there is.
    if (name) found.push(name);
    if (name && element.matches("button")) return;
    for (const child of element.childNodes) {
      if (child.nodeType === Node.ELEMENT_NODE) visit(child as Element);
      else if (visibility !== "hidden" && child.textContent!.trim()) found.push(child.textContent!);
    }
  };
  visit(root);
  return found;
}
