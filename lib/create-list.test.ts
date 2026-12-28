import { beforeEach, expect, it } from "vitest";
import type { WrappedUserDb } from "@/db/user-db";
import { useListsStore } from "@/stores/lists";
import { createTestDb } from "@/test/test-db";
import { createList } from "./create-list";

let db: WrappedUserDb;
const shown = () => useListsStore.getState().lists;
const names = () => shown().map((list) => list.name);

beforeEach(async () => {
  db = createTestDb();
  await createList(db, "One");
  await useListsStore.getState().load(db);
});

it("shows a new list with the settings it is stored with", async () => {
  const { createdAt, updatedAt, ...made } = (await createList(db, "Two"))!;
  await useListsStore.getState().load(db);
  expect(shown().find((list) => list.id === made.id)).toMatchObject(made);
});

/** The lists have been read, but are only shown once released. */
function startLoading() {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const slow = {
    ...db,
    getAllAsync: async (sql: string, params?: unknown[]) => {
      const rows = await db.getAllAsync(sql, params);
      await held;
      return rows;
    },
  } as WrappedUserDb;
  const loaded = useListsStore.getState().load(slow);
  return () => (release(), loaded);
}

it("keeps a list that is created while the lists load", async () => {
  const finish = startLoading();
  await createList(db, "Two");
  await finish();
  expect(names().sort()).toEqual(["One", "Two"]);
});

it("does not bring back one that is deleted while they load", async () => {
  const finish = startLoading();
  await db.runAsync("UPDATE lists SET deleted_at = 'now'");
  useListsStore.getState().removeList(shown()[0].id);
  await finish();
  expect(names()).toEqual([]);
});

it("keeps a name that is changed while they load", async () => {
  const finish = startLoading();
  await db.runAsync("UPDATE lists SET name = 'Uno'");
  useListsStore.getState().updateList(shown()[0].id, { name: "Uno" });
  await finish();
  expect(names()).toEqual(["Uno"]);
});

it("keeps the list it has when the list's own page read it as well", async () => {
  const studyProgress = { learned: 1, learning: 0, unlearned: 0 };
  useListsStore.getState().updateList(shown()[0].id, { studyProgress });
  // The page reads no progress.
  useListsStore.getState().addList({ ...shown()[0], studyProgress: undefined });
  expect(shown().map((list) => list.studyProgress)).toEqual([studyProgress]);
});
