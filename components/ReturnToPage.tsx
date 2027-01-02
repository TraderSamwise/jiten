import { useEffect } from "react";
import { useRouter } from "expo-router";
import { isDatabaseElsewhere, subscribeToHandOver } from "@/db/web-lock";

const address = () => window.location.pathname + window.location.search;

/** Where the user was when another window took the databases, with which the pages go. */
let left: string | null = null;

// At once, as expo-router writes "/" over the address when the pages have gone.
if (typeof document !== "undefined")
  subscribeToHandOver(() => {
    if (isDatabaseElsewhere()) left ??= address();
  });

/** Opens that page again once the databases are back. Beside the pages, as `LeaveAuthScreen` is. */
export function ReturnToPage() {
  const router = useRouter();

  useEffect(() => {
    const page = left;
    left = null;
    if (page !== null && page !== address()) router.replace(page as any);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the pages come
  }, []);

  return null;
}
