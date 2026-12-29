import { create } from "zustand";
import type { WrappedUserDb } from "@/db/user-db";

interface BuiltInListsState {
  /** The database whose built-in lists are known to be complete. */
  madeIn: WrappedUserDb | null;
  /** Goes up when they are to be made anew. */
  clears: number;
}

export const useBuiltInListsStore = create<BuiltInListsState>(() => ({ madeIn: null, clears: 0 }));

/** For whatever clears the seeding flags. The pages that are open then ask for the lists again. */
export const forgetBuiltInLists = () =>
  useBuiltInListsStore.setState(({ clears }) => ({ madeIn: null, clears: clears + 1 }));
