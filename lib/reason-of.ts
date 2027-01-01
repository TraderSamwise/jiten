/** For the end of a message that says what failed. Drizzle's own names only the query. */
export function reasonOf(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const isOfQuery = err.message.startsWith("Failed query:") && err.cause instanceof Error;
  return isOfQuery ? reasonOf(err.cause) : err.message;
}
