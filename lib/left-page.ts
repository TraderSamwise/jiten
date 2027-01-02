import { isDatabaseElsewhere, subscribeToHandOver } from "@/db/web-lock";

/** Where the user was when another window took the databases, with which the pages go. */
let left: string | null = null;

// At once, as expo-router writes "/" over the address when the pages have gone.
if (typeof document !== "undefined")
  subscribeToHandOver(() => {
    if (isDatabaseElsewhere()) left ??= window.location.pathname + window.location.search;
  });

/** For the start page, which the pages begin with once the databases are back. Only the first time. */
export function takeLeftPage(): string | null {
  const page = left;
  left = null;
  return page;
}
