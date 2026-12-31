import { create } from "zustand";
import type { WrappedUserDb } from "@/db/user-db";

interface BuiltInListsState {
  /** The database whose built-in lists are known to be complete. */
  madeIn: WrappedUserDb | null;
  /** Also those of the course. */
  withCourse: boolean;
  /** Goes up when they are to be made anew. */
  clears: number;
  /** Goes up when they are gone themselves, and not only what says that they were made. */
  deletions: number;
}

export const useBuiltInListsStore = create<BuiltInListsState>(() => ({
  madeIn: null,
  withCourse: false,
  clears: 0,
  deletions: 0,
}));

/** For whatever clears the seeding flags. The pages that are open then ask for the lists again. */
export const forgetBuiltInLists = ({ areGone }: { areGone: boolean }) =>
  useBuiltInListsStore.setState(({ clears, deletions }) => ({
    madeIn: null,
    clears: clears + 1,
    deletions: deletions + (areGone ? 1 : 0),
  }));
