import { vi } from "vitest";

/**
 * Makes `normalize()` answer as Hermes does on an iPhone: in NFKC a half-width ﾞ or ﾟ becomes a
 * mark that joins nothing. All else is as in Node, as a run of Hermes over all of Unicode showed.
 */
export function normalizeAsOnIPhone() {
  const normalize = String.prototype.normalize;
  return vi.spyOn(String.prototype, "normalize").mockImplementation(function (
    this: string,
    form?: string,
  ) {
    if (form !== "NFKC") return normalize.call(this, form);
    return this.split(/([ﾞﾟ])/)
      .map((part) => normalize.call(part, form))
      .join("");
  });
}
