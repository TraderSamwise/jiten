// @vitest-environment jsdom

/** Deleting a list on the Lists page, against a real user database. */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WrappedUserDb } from "@/db/user-db";
import { createTestDb } from "./test-db";

const h = vi.hoisted(() => ({
  userDb: null as unknown as WrappedUserDb,
  /** The sync under way, if any. */
  syncing: undefined as Promise<void> | undefined,
}));

vi.mock("react-native", () => {
  const Box = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return {
    View: Box,
    ScrollView: Box,
    Pressable: Box,
    TextInput: () => null,
    RefreshControl: () => null,
    Platform: { OS: "web", select: () => undefined },
    InteractionManager: {
      runAfterInteractions: (run: () => void) => {
        run();
        return { cancel() {} };
      },
    },
  };
});
vi.mock("react-native-reanimated", () => ({
  default: { View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div> },
  useSharedValue: (value: unknown) => ({ value }),
  useAnimatedStyle: () => ({}),
  withTiming: (value: unknown) => value,
}));
vi.mock("expo-router", () => ({ useRouter: () => ({ push() {} }) }));
vi.mock("expo-document-picker", () => ({}));
vi.mock("@/lib/icons", () => ({
  Pencil: () => null,
  Trash2: () => null,
  ChevronDown: () => null,
  BarChart3: () => null,
}));
vi.mock("@/components/ui/text", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
}));
vi.mock("@/components/ui/button", () => ({ Button: () => null }));
vi.mock("@/components/ui/separator", () => ({ Separator: () => null }));
vi.mock("@/components/ui/card", () => {
  const Card = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return { PressableCard: Card, CardTitle: Card, CardDescription: Card };
});
vi.mock("@/components/ProgressBar", () => ({ StudyProgressBar: () => null }));
vi.mock("@/components/SyncChoiceModal", () => ({ SyncChoiceModal: () => null }));
vi.mock("@/components/SwipeableRow", () => ({
  SwipeableRow: ({
    actions,
    children,
  }: {
    actions: { label: string; onPress: () => void }[];
    children?: React.ReactNode;
  }) => (
    <div>
      {children}
      {actions.map(({ label, onPress }) => (
        <button key={label} onClick={onPress}>
          {label}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("@/db/user-provider", () => ({ useUserDb: () => h.userDb }));
vi.mock("@/db/provider", () => ({ useDatabase: () => ({ dictDb: null }) }));
vi.mock("@/db/sync-provider", () => ({
  useSync: () => ({
    triggerSync() {},
    markDirty() {},
    withoutSync: async (task: () => Promise<unknown>) => {
      await h.syncing;
      return task();
    },
  }),
}));

import ListsIndexScreen from "@/app/(tabs)/lists/index";

const AT = "2026-01-01T00:00:00.000Z";
const alerts = vi.fn();
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const isStored = async () =>
  (await h.userDb.getAllAsync("SELECT id FROM lists WHERE deleted_at IS NULL")).length === 1;

beforeEach(async () => {
  h.userDb = createTestDb();
  h.syncing = undefined;
  alerts.mockClear();
  vi.spyOn(window, "alert").mockImplementation(alerts);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  vi.spyOn(console, "error").mockImplementation(() => {});
  await h.userDb.runAsync(
    "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'Mine', ?, ?)",
    [AT, AT],
  );
  render(<ListsIndexScreen />);
  await settle();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("takes the list off the page at once, and deletes it when no sync is under way", async () => {
  let endSync!: () => void;
  h.syncing = new Promise<void>((resolve) => (endSync = resolve));
  fireEvent.click(screen.getByText("Delete"));
  await settle();
  expect(screen.queryByText("Mine")).toBeNull();
  expect(await isStored()).toBe(true);
  endSync();
  await settle();
  expect(await isStored()).toBe(false);
  expect(alerts).not.toHaveBeenCalled();
});

it("says that the list could not be deleted, and shows it again", async () => {
  const run = h.userDb.runAsync;
  h.userDb.runAsync = async (sql, params) => {
    if (sql.startsWith("UPDATE lists")) throw new Error("Refused");
    return run(sql, params);
  };
  h.userDb.alone = (work) => work(h.userDb);
  fireEvent.click(screen.getByText("Delete"));
  await settle();
  expect(alerts).toHaveBeenCalledOnce();
  expect(screen.queryByText("Mine")).not.toBeNull();
  expect(await isStored()).toBe(true);
});
