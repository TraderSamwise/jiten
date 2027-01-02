import { isDatabaseElsewhere, subscribeToHandOver } from "@/db/web-lock";

/** Where the user was when another window took the databases, with which the pages go. */
let left: string | null = null;

const address = () => window.location.pathname + window.location.search;

// At once, as expo-router writes "/" over the address when the pages have gone.
if (typeof document !== "undefined")
  subscribeToHandOver(() => {
    if (isDatabaseElsewhere()) {
      // Gone once more before they were back, they are still to go to the one noted first.
      if (address() !== "/") left = address();
      // A tab that was opened behind the other window had no pages yet. They begin with its address.
    } else if (left === address()) left = null;
  });

/** For the start page, which the pages begin with once the databases are back. Only the first time. */
export function takeLeftPage(): string | null {
  const page = left;
  left = null;
  return page;
}
