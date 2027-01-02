import { useRef, useState } from "react";
import type { WordList } from "@/db/types";
import { useUserDb } from "@/db/user-provider";
import { createList } from "@/lib/create-list";

/**
 * `creating` lasts until the list is stored, which waits for a restore, an import or a sync. What
 * is typed or tapped meanwhile would be lost, so the field and the button are off.
 */
export function useCreateList() {
  const userDb = useUserDb();
  // Two taps can come before the button is off.
  const busy = useRef(false);
  const [creating, setCreating] = useState(false);

  /** Null if there was nothing to create. */
  async function create(name: string): Promise<WordList | null> {
    if (!userDb || busy.current) return null;
    busy.current = true;
    setCreating(true);
    try {
      return await createList(userDb, name);
    } finally {
      busy.current = false;
      setCreating(false);
    }
  }

  /** Not before the library is open, which can take seconds while the dictionary is fetched. */
  return { create, creating, canCreate: userDb !== null && !creating };
}
