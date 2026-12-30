/** What a token says, which is not verified here. Null if it cannot be read. */
export function claimsOf(token: string): Record<string, unknown> | null {
  try {
    const [, claims] = token.split(".");
    return JSON.parse(atob(claims.replace(/-/g, "+").replace(/_/g, "/")));
  } catch {
    return null;
  }
}
