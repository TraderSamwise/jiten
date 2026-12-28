/**
 * Downloads that arrived whole and could not be stored in this browser. Another try would
 * end the same, after as many bytes. Kept for as long as the tab, since a browser short of
 * memory drops the page, and then a return to it loads it again.
 */
const KEY = "downloads-not-stored";

export class NotStoredError extends Error {
  constructor(cause: unknown) {
    super(
      (cause as { name?: string } | null)?.name === "QuotaExceededError"
        ? "There is not enough room for it in this browser. Free up some space, then open Jiten in a new tab to try again."
        : `It could not be stored in this browser: ${cause instanceof Error ? cause.message : cause}`,
    );
    this.name = "NotStoredError";
  }
}

const read = (): Record<string, string> => JSON.parse(sessionStorage.getItem(KEY) ?? "{}");

export const whyNotStored = (file: string): string | undefined => read()[file];

export const noteNotStored = (file: string, err: NotStoredError) =>
  sessionStorage.setItem(KEY, JSON.stringify({ ...read(), [file]: err.message }));

export const forgetNotStored = () => sessionStorage.removeItem(KEY);
