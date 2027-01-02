import { vi } from "vitest";

/**
 * Makes `normalize()` answer as Hermes does on an iPhone: in NFKC a half-width ﾞ or ﾟ becomes a
 * mark that joins nothing. Hermes agrees with Node on all other Japanese text that was compared.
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
