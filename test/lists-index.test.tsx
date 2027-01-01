// @vitest-environment jsdom

/** Deleting, importing and refreshing lists on the Lists page, against a real user database. */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reportStorageFull } from "@/db/storage-full";
import type { WrappedUserDb } from "@/db/user-db";
import { createTestDb } from "./test-db";

const h = vi.hoisted(() => ({
  userDb: null as unknown as WrappedUserDb,
  push: (_path: string) => {},
  syncWithChoice: async (_choice: string) => {},
  choose: null as ((choice: string) => void) | null,
  syncStatus: "idle",
  /** Of the file that is picked, in bytes. */
  size: undefined as number | undefined,
}));

vi.mock("react-native", async () => {
  const { AppState } = await vi.importActual<any>("./__mocks__/react-native");
  const Box = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return {
    AppState,
    View: Box,
    ScrollView: ({
      children,
      refreshControl,
    }: {
      children?: React.ReactNode;
      refreshControl?: React.ReactNode;
    }) => (
      <div>
        {refreshControl}
        {children}
      </div>
    ),
    Pressable: Box,
    TextInput: () => null,
    ActivityIndicator: () => null,
    RefreshControl: ({ refreshing, onRefresh }: { refreshing: boolean; onRefresh: () => void }) => (
      <button onClick={onRefresh}>{refreshing ? "refreshing" : "refresh"}</button>
    ),
    Platform: { OS: "web", select: () => undefined },
    InteractionManager: {
      runAfterInteractions: (run: () => void) => {
        run();
        return { cancel() {} };
      },
    },
    useWindowDimensions: () => ({ width: 400, height: 800 }),
  };
});
vi.mock("react-native-reanimated", () => ({
  default: { View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div> },
  useSharedValue: (value: unknown) => ({ value }),
  useAnimatedStyle: () => ({}),
  withTiming: (value: unknown) => value,
}));
vi.mock("expo-router", () => ({
  useRouter: () => ({ push: (path: string) => h.push(path) }),
  useFocusEffect: (effect: React.EffectCallback) => React.useEffect(effect, [effect]),
}));
vi.mock("expo-document-picker", () => ({
  getDocumentAsync: async () => ({ canceled: false, assets: [{ uri: "file", size: h.size }] }),
}));
vi.mock("@/lib/icons", () => ({
  Pencil: () => null,
  Trash2: () => null,
  ChevronDown: () => null,
  BarChart3: () => null,
}));
vi.mock("@/components/ui/text", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
vi.mock("@/components/ui/separator", () => ({ Separator: () => null }));
vi.mock("@/components/ui/card", () => {
  const Card = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return { PressableCard: Card, CardTitle: Card, CardDescription: Card };
});
vi.mock("@/components/CustomHeaderScreen", () => ({ CustomHeaderScreen: () => null }));
vi.mock("@/lib/navigation", () => ({}));
vi.mock("@/components/ProgressBar", () => ({ StudyProgressBar: () => null }));
vi.mock("@/components/SyncChoiceModal", () => ({
  SyncChoiceModal: ({ onChoice }: { onChoice: (choice: string) => void }) => {
    h.choose = onChoice;
    return null;
  },
}));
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
    isDirty: true,
    syncStatus: h.syncStatus,
    syncWithChoice: (choice: string) => h.syncWithChoice(choice),
    withoutSync: (task: () => Promise<unknown>) => task(),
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
  h.syncStatus = "idle";
  vi.restoreAllMocks();
});

it("deletes the list, and takes it off the page", async () => {
  fireEvent.click(screen.getByText("Delete"));
  await settle();
  expect(screen.queryByText("Mine")).toBeNull();
  expect(await isStored()).toBe(false);
  expect(alerts).not.toHaveBeenCalled();
});

it("says that the list could not be deleted, and keeps it on the page", async () => {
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

describe("an import", () => {
  const LEFT = new Error("Null connection: the account has changed");
  const file = {
    format: "jiten-list-v2",
    exportedAt: "",
    list: { name: "New", flashcardMode: "srs", frontFaces: ["kanji"], backFaces: ["english"] },
    entries: [{ entryId: 1, addedAt: AT }],
  };
  const lists = () => h.userDb.getAllAsync("SELECT name FROM lists ORDER BY name");
  let push: ReturnType<typeof vi.fn<(path: string) => void>>;

  beforeEach(() => {
    push = vi.fn();
    h.push = push;
    h.size = 1000;
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(file)));
  });
  afterEach(() => void vi.unstubAllGlobals());

  /** The account leaves as soon as the import is stored. Returns how it comes back. */
  function leaveAfterImport() {
    const { getAllAsync, alone } = h.userDb;
    h.userDb.alone = async (work) => {
      const result = await alone(work);
      h.userDb.getAllAsync = async () => {
        throw LEFT;
      };
      return result;
    };
    return () => Object.assign(h.userDb, { getAllAsync, alone });
  }

  it("opens the list", async () => {
    fireEvent.click(screen.getByText("Import"));
    await settle();
    expect(push).toHaveBeenCalledOnce();
    expect(alerts).not.toHaveBeenCalled();
  });

  it("reads a list with an unusual line end in its name", async () => {
    const pasted = { ...file, list: { ...file.list, name: "New\u2028\x85list" } };
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(pasted)));
    fireEvent.click(screen.getByText("Import"));
    await settle();
    expect(push).toHaveBeenCalledOnce();
  });

  it("reads a file that an editor has saved in UTF-16", async () => {
    const bytes = new Uint8Array(Buffer.from(`\ufeff${JSON.stringify(file)}`, "utf16le"));
    vi.stubGlobal("fetch", async () => new Response(bytes));
    fireEvent.click(screen.getByText("Import"));
    await settle();
    expect(push).toHaveBeenCalledOnce();
  });

  it("does not read a file that is too large for a list, as a backup can be", async () => {
    h.size = 200_000_000;
    const read = vi.fn();
    vi.stubGlobal("fetch", read);
    fireEvent.click(screen.getByText("Import"));
    await settle();
    expect(alerts).toHaveBeenCalledWith(expect.stringMatching(/too large.*backup.*Settings/));
    expect(read).not.toHaveBeenCalled();
  });

  it("says in plain words that a file is no list", async () => {
    vi.stubGlobal("fetch", async () => new Response(new Uint8Array([0x89, 0x50, 0xff, 0])));
    fireEvent.click(screen.getByText("Import"));
    await settle();
    expect(alerts).toHaveBeenCalledWith(expect.stringContaining("This is not a list from Jiten"));
  });

  it.each([
    ["has no cards", []],
    ["has no card that can be read", [{ entryId: 1, due: null }]],
  ])("keeps the place in a list studied in order that %s", async (_what, srsCards) => {
    const inOrder = {
      ...file,
      list: { ...file.list, flashcardMode: "add_order" },
      studyHistory: { studyPosition: 1, srsCards },
    };
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(inOrder)));
    fireEvent.click(screen.getByText("Import"));
    await settle();
    expect(
      await h.userDb.getAllAsync("SELECT study_position AS place FROM lists WHERE name = 'New'"),
    ).toEqual([{ place: 1 }]);
  });

  it("keeps the place of a list that is studied in simple SRS by now, and has no card yet", async () => {
    const simple = {
      ...file,
      list: { ...file.list, flashcardMode: "simple_srs" },
      simpleSrsData: { studyPosition: 1, cards: [] },
    };
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(simple)));
    fireEvent.click(screen.getByText("Import"));
    await settle();
    expect(
      await h.userDb.getAllAsync("SELECT study_position AS place FROM lists WHERE name = 'New'"),
    ).toEqual([{ place: 1 }]);
  });

  it("is not called failed if the account changed once it was stored", async () => {
    const comeBack = leaveAfterImport();
    fireEvent.click(screen.getByText("Import"));
    await settle();
    comeBack();
    expect(await lists()).toEqual([{ name: "Mine" }, { name: "New" }]);
    expect(alerts).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it("is said not to have begun if the account changed before", async () => {
    h.userDb.getAllAsync = async () => {
      throw LEFT;
    };
    fireEvent.click(screen.getByText("Import"));
    await settle();
    expect(alerts).toHaveBeenCalledWith(expect.stringContaining("before the import began"));
    expect(push).not.toHaveBeenCalled();
  });
});

it.each([
  ["database or disk is full", "no storage left"],
  ["Write refused", "Write refused"],
])("says why a refresh did not work, and ends it (%s)", async (reason, said) => {
  h.syncWithChoice = async () => {
    throw new Error(reason);
  };
  await act(async () => h.choose!("use-cloud"));
  await settle();
  expect(alerts).toHaveBeenCalledWith(expect.stringContaining(said));
  expect(screen.queryByText("refreshing")).toBeNull();
  expect(screen.getByText("refresh")).toBeTruthy();
});

it("shows what is left if the device was cleared and the download failed", async () => {
  h.syncWithChoice = async () => {
    await h.userDb.runAsync("DELETE FROM lists");
    throw new Error("This device was cleared, but the download failed");
  };
  expect(screen.queryByText("Mine")).not.toBeNull();
  await act(async () => h.choose!("use-cloud"));
  await settle();
  expect(screen.queryByText("Mine")).toBeNull();
  expect(alerts).toHaveBeenCalledOnce();
});

it("says only once that the storage is full", async () => {
  h.syncWithChoice = async () => {
    const err = new Error("database or disk is full");
    reportStorageFull(err); // as the database does for a write of the app's own
    throw err;
  };
  await act(async () => h.choose!("merge"));
  await settle();
  expect(alerts).toHaveBeenCalledOnce();
});

it("counts the due cards again when someone without an account pulls the page down", async () => {
  h.syncStatus = "disabled";
  await h.userDb.runAsync("UPDATE lists SET flashcard_mode = 'srs'");
  await h.userDb.runAsync(
    `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
       scheduled_days, reps, lapses, state, created_at, updated_at)
     VALUES ('c', 1, 'l', ?, 1, 1, 1, 1, 1, 0, 2, '', '')`,
    [AT],
  );
  cleanup();
  render(<ListsIndexScreen />);
  await settle();
  expect(screen.queryByText("1 due")).not.toBeNull();
  await h.userDb.runAsync("DELETE FROM srs_cards");
  fireEvent.click(screen.getByText("refresh"));
  await settle();
  expect(screen.queryByText("1 due")).toBeNull();
});

it("says that the lists are not open if one is to be imported meanwhile", async () => {
  cleanup();
  h.userDb = null as unknown as WrappedUserDb;
  render(<ListsIndexScreen />);
  fireEvent.click(screen.getByText("Import"));
  expect(alerts).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/lists are not open/));
});
