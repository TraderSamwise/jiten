/** A token as Clerk makes it, for a session of this account. Nothing in it is signed. */
export const sessionTokenOf = (userId: string, claims: object = {}) =>
  `head.${btoa(JSON.stringify({ sub: userId, ...claims }))}.sign`;
