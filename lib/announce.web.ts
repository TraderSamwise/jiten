import { JAPANESE } from "@/lib/japanese-lang";

const JAPANESE_RUN = new RegExp(`(${JAPANESE.source}+)`);

const SHOWN_MS = 10_000;

// A browser only reads what comes into a region that was there before.
const region = typeof document === "undefined" ? null : document.createElement("div");
if (region) {
  region.setAttribute("aria-live", "polite");
  region.style.cssText =
    "position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap";
  document.body?.append(region);
}

/** Lets a screen reader say what changed away from its focus. */
export function announce(message: string): () => void {
  if (!region) return () => {};
  if (!region.isConnected) document.body.append(region);
  // A new element each time, or the same message twice would be read once.
  const line = document.createElement("div");
  for (const part of message.split(JAPANESE_RUN)) {
    const span = document.createElement("span");
    if (JAPANESE.test(part)) span.lang = "ja";
    span.textContent = part;
    line.append(span);
  }
  region.replaceChildren(line);
  // Or who reads on past the end of the page would find it there.
  setTimeout(() => line.remove(), SHOWN_MS);
  return () => line.remove();
}
