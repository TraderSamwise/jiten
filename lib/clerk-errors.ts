type ClerkError = {
  longMessage?: string;
  long_message?: string;
  message?: string;
};

/** Without a connection at the start, Clerk may not load at all until the next one. */
export const NOT_LOADED =
  "The sign-in service has not loaded yet. Check your connection and try again. If that does not help, close Jiten and open it again.";

export function clerkErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === "object" && "errors" in err) {
    const first = (err as { errors?: ClerkError[] }).errors?.[0];
    return first?.longMessage ?? first?.long_message ?? first?.message ?? fallback;
  }
  return fallback;
}
