/** For the end of a message that says what failed. */
export const reasonOf = (err: unknown) => (err instanceof Error ? err.message : String(err));
