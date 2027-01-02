// @vitest-environment jsdom

/**
 * A file that another app gives to this one, on its way into the library or the lists: the
 * address as expo-router takes it, the real page and the real database. Only the phone's file
 * system and its questions are stand-ins.
 */
import React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { extractExpoPathFromURL } from "expo-router/build/fork/extractPathFromURL";
import { parseQueryParams } from "expo-router/build/fork/getStateFromPath-forks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNativeTestDb } from "@/test/native-user-db";

const h = vi.hoisted(() => ({
  db: null as any,
  platform: { OS: "ios" },
  params: {} as Record<string, string>,
  replace: vi.fn(),
  dispatch: vi.fn(),
  alert: vi.fn(),
  confirm: vi.fn(),
  triggerSync: vi.fn(),
  files: new Map<string, Uint8Array>(),
  /** What the app keeps outside its databases. */
  kept: new Map<string, string>(),
  /** What Android says before a file is copied, if it does not know better. */
  saidSize: undefined as number | undefined,
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  ActivityIndicator: () => null,
  Platform: h.platform,
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => h.kept.get(key) ?? null,
    setItem: async (key: string, value: string) => void h.kept.set(key, value),
  },
}));
vi.mock("expo-file-system/legacy", () => {
  const read = (uri: string) => {
    const bytes = h.files.get(uri);
    if (!bytes) throw new Error(`No file ${uri}`);
    return bytes;
  };
  return {
    cacheDirectory: "file:///cache/",
    EncodingType: { Base64: "base64" },
    getInfoAsync: async (uri: string) => {
      const size = h.files.get(uri)?.length;
      if (size === undefined) return { exists: false };
      return { exists: true, size: uri.startsWith("content:") ? (h.saidSize ?? size) : size };
    },
    // As in expo-file-system 19.0.21, whose Android reads no other app's file by itself.
    readAsStringAsync: async (uri: string) => {
      if (uri.startsWith("content:")) throw new Error(`Unsupported scheme for location '${uri}'.`);
      return Buffer.from(read(uri)).toString("base64");
    },
    copyAsync: async ({ from, to }: { from: string; to: string }) =>
      void h.files.set(to, read(from)),
    deleteAsync: async (uri: string) => void h.files.delete(uri),
  };
});
vi.mock("expo-router", () => ({
  useLocalSearchParams: () => h.params,
  useRouter: () => ({ replace: h.replace }),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ dispatch: h.dispatch }),
  CommonActions: { reset: (state: unknown) => state },
}));
vi.mock("@/components/ui/text", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
}));
vi.mock("@/components/ui/announced-text", () => ({
  AnnouncedText: ({ children }: { children?: React.ReactNode }) => <p>{children}</p>,
}));
vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));
vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));
vi.mock("@/lib/confirm", () => ({ alert: h.alert, confirm: h.confirm }));
vi.mock("@/db/user-provider", () => ({ useUserDb: () => h.db }));
vi.mock("@/db/sync-provider", () => ({
  useSync: () => ({
    triggerSync: h.triggerSync,
    syncStatus: "disabled",
    withoutSync: (work: () => Promise<unknown>) => work(),
  }),
}));

type Intent = typeof import("@/app/+native-intent");
type Page = typeof import("@/app/import-file");
let intent: Intent;
let Screen: Page["default"];

const INBOX = "file:///private/var/mobile/Containers/Data/Application/A1/Documents/Inbox/";
const inInbox = (name: string) => INBOX + encodeURIComponent(name);
const TEXT = `吾輩は猫である。名前はまだ無い。${"どこで生れたかとんと見当がつかぬ。".repeat(20)}`;
const LIST = {
  format: "jiten-list-v2",
  exportedAt: "",
  list: { name: "動物", flashcardMode: "srs", frontFaces: ["kanji"], backFaces: ["english"] },
  entries: [{ entryId: 1, addedAt: "2026-01-01T00:00:00.000Z" }],
};
const put = (uri: string, text: string | Uint8Array) =>
  h.files.set(uri, typeof text === "string" ? new TextEncoder().encode(text) : text);

/** The app as the system starts it, without what it had in memory. */
async function start() {
  cleanup();
  vi.resetModules();
  intent = await import("@/app/+native-intent");
  Screen = (await import("@/app/import-file")).default;
}
/** The system gives an address to the app, and expo-router opens the page it leads to. */
function give(address: string, initial = false) {
  const path = intent.redirectSystemPath({ path: address, initial });
  const [page, query] = extractExpoPathFromURL([], path).split("?");
  expect(page.replace(/^\//, "")).toBe("import-file");
  h.params = parseQueryParams(`x?${query}`, { name: "import-file" } as any, {}) as any;
}
const places = () => h.replace.mock.calls.length + h.dispatch.mock.calls.length;
async function open(address: string, initial = false) {
  const before = places();
  give(address, initial);
  const view = render(<Screen />);
  await waitFor(() => expect(places()).toBe(before + 1));
  return view;
}
const books = () => h.db.getAllAsync("SELECT id, title, raw_content AS text FROM books");
const lists = () => h.db.getAllAsync("SELECT id, name FROM lists");
/** The page on top of its tab that the app shows at last. */
const shown = () => {
  const { index, routes } = h.dispatch.mock.lastCall![0].routes[0].state;
  const { name, state } = routes[index];
  return [name, state.routes[1].name, Object.values(state.routes[1].params)[0]];
};

beforeEach(async () => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  h.kept.clear();
  h.platform.OS = "ios";
  h.confirm.mockResolvedValue(true);
  h.files.clear();
  h.saidSize = undefined;
  h.db = createNativeTestDb();
  await start();
});
afterEach(() => {
  cleanup();
  h.db.close();
  vi.restoreAllMocks();
});

it("leaves every other link as it is", () => {
  for (const path of ["jiten:///import-article?article=_7B_7D", "jiten://dictionary/word/1", "/"])
    expect(intent.redirectSystemPath({ path, initial: true })).toBe(path);
});

describe("a text", () => {
  const address = inInbox("猫 #1.txt");
  beforeEach(() => void put(address, TEXT));

  it.each([true, false])(
    "is stored and opened once the user agrees (started by it: %s)",
    async (initial) => {
      let agree!: (yes: boolean) => void;
      h.confirm.mockReturnValue(new Promise((resolve) => (agree = resolve)));
      give(address, initial);
      render(<Screen />);
      await waitFor(() => expect(h.confirm).toHaveBeenCalledOnce());
      expect(h.confirm).toHaveBeenCalledWith(
        "Import this book?",
        expect.stringMatching(/^"猫 #1\.txt", 356 characters\n\n吾輩は猫である。/),
      );
      expect(await books()).toEqual([]);
      await act(async () => agree(true));
      await waitFor(() => expect(h.dispatch).toHaveBeenCalledOnce());
      const [book] = await books();
      expect(book).toMatchObject({ title: "猫 #1", text: TEXT });
      expect(shown()).toEqual(["reader", "[bookId]", book.id]);
      expect(h.triggerSync).toHaveBeenCalledOnce();
      expect(h.files.size).toBe(0);
    },
  );

  it("is not stored if the user does not want it, and the copy goes", async () => {
    h.confirm.mockResolvedValue(false);
    await open(address);
    expect([await books(), h.files.size]).toEqual([[], 0]);
    expect(h.replace).toHaveBeenCalledWith("/reader");
    expect(h.alert).not.toHaveBeenCalled();
  });

  it("that is here already opens the same book", async () => {
    await open(address);
    put(address, TEXT);
    await open(address);
    expect(await books()).toHaveLength(1);
    expect(shown()[2]).toBe((await books())[0].id);
  });

  it("is not asked about again if the app starts afresh for an update", async () => {
    await open(address, true);
    const [book] = await books();
    await start();
    await open(address, true);
    expect(h.confirm).toHaveBeenCalledOnce();
    expect(shown()[2]).toBe(book.id);
    expect(h.alert).not.toHaveBeenCalled();
    // Opened by hand it is another time.
    await open(address);
    expect(h.alert).toHaveBeenCalledWith(
      "File not opened",
      expect.stringMatching(/not there any more/),
    );
  });

  it("that the app was done with long ago leads to the same book without a word", async () => {
    await open(address, true);
    await start();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60 * 60_000);
    await open(address, true);
    expect(shown()[2]).toBe((await books())[0].id);
    expect([h.alert.mock.calls, h.confirm.mock.calls.length]).toEqual([[], 1]);
  });

  it("is asked about if it only has the name of the one before", async () => {
    h.confirm.mockResolvedValueOnce(false);
    await open(address, true);
    await start();
    put(address, "犬がいる。");
    await open(address, true);
    expect(h.confirm).toHaveBeenCalledTimes(2);
    expect((await books()).map(({ text }: { text: string }) => text)).toEqual(["犬がいる。"]);
  });

  it("says in plain words that the account changed meanwhile", async () => {
    h.confirm.mockImplementation(async () => {
      h.db.getFirstAsync = async () => {
        throw new Error("Null connection: the account has changed");
      };
      return true;
    });
    await open(address);
    expect(h.alert).toHaveBeenCalledWith(
      "File not opened",
      expect.stringMatching(/account changed/),
    );
  });

  it("is asked about again if the app started afresh before the answer", async () => {
    h.confirm.mockReturnValueOnce(new Promise(() => {}));
    give(address, true);
    render(<Screen />);
    await waitFor(() => expect(h.confirm).toHaveBeenCalledOnce());
    await start();
    await open(address, true);
    expect(await books()).toHaveLength(1);
  });

  it("does not take the place of another file that was opened since", async () => {
    let agree!: (yes: boolean) => void;
    h.confirm.mockReturnValueOnce(new Promise((resolve) => (agree = resolve)));
    give(address);
    const { rerender } = render(<Screen />);
    await waitFor(() => expect(h.confirm).toHaveBeenCalledOnce());
    put(inInbox("犬.txt"), "犬がいる。");
    give(inInbox("犬.txt"));
    rerender(<Screen />);
    await waitFor(() => expect(h.dispatch).toHaveBeenCalledOnce());
    await act(async () => agree(true));
    await waitFor(async () => expect(await books()).toHaveLength(2));
    await waitFor(() => expect(h.files.size).toBe(0));
    expect(h.dispatch).toHaveBeenCalledOnce();
  });

  it.each([
    [
      "is no text",
      new Uint8Array([0x25, 0x50, 0x44, 0x46, 0, 1, 2, 0xff, 0xfe, 0]),
      /not a plain text file/,
    ],
    ["is empty", "", /no text in this file/],
    ["is much too large", new Uint8Array(50_000_001), /51 MB.*up to 50 MB/],
  ])("that %s says why, and the copy goes", async (_what, bytes, reason) => {
    put(address, bytes);
    await open(address);
    expect(h.alert).toHaveBeenCalledWith("File not opened", expect.stringMatching(reason));
    expect(h.confirm).not.toHaveBeenCalled();
    expect([await books(), h.files.size]).toEqual([[], 0]);
  });

  it("says why it could not be stored", async () => {
    await h.db.runAsync(
      "CREATE TRIGGER full BEFORE INSERT ON books BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    await open(address);
    expect(h.alert).toHaveBeenCalledWith("File not opened", expect.any(String));
  });
});

describe("a list", () => {
  const address = inInbox("動物.jiten");

  it.each(["動物.jiten", "動物.txt", "動物"])("is stored and opened, as %s", async (name) => {
    put(inInbox(name), JSON.stringify(LIST));
    await open(inInbox(name));
    expect(h.confirm).toHaveBeenCalledExactlyOnceWith(
      "Import List",
      expect.stringContaining("動物"),
    );
    const [list] = await lists();
    expect(shown()).toEqual(["lists", "[id]", list.id]);
    expect([list.name, await books(), h.files.size]).toEqual(["動物", [], 0]);
  });

  it("is not stored if the user does not want it", async () => {
    h.confirm.mockResolvedValue(false);
    put(address, JSON.stringify(LIST));
    await open(address);
    expect(await lists()).toEqual([]);
    expect(h.replace).toHaveBeenCalledWith("/lists");
  });

  it("that is damaged says so, and is not taken for a book", async () => {
    put(address, JSON.stringify(LIST).slice(0, 80));
    await open(address);
    expect(h.alert).toHaveBeenCalledWith("Import Error", expect.stringMatching(/damaged/));
    expect([await lists(), await books()]).toEqual([[], []]);
  });
});

it("leads from a backup to Settings, and changes nothing", async () => {
  // As the app writes one.
  for (const name of ["backup.jiten", "backup.txt"]) {
    put(inInbox(name), `{"version":3,"tables":{"lists":[]}}`);
    await open(inInbox(name));
    expect(h.alert).toHaveBeenLastCalledWith(
      "This is a backup",
      expect.stringMatching(/Import Data/),
    );
    expect(h.replace).toHaveBeenLastCalledWith("/settings");
  }
  expect(h.confirm).not.toHaveBeenCalled();
});

describe("on Android", () => {
  beforeEach(() => void (h.platform.OS = "android"));
  const GMAIL = "content://gmail-ls/me/messages/1/attachments/0.1/BEST/false";

  it("reads another app's file from a copy, which goes, and calls a book without a name by its first words", async () => {
    put(GMAIL, TEXT);
    await open(GMAIL);
    expect((await books())[0].title).toMatch(/^吾輩は猫である。/);
    expect([...h.files.keys()]).toEqual([GMAIL]);
  });

  it("takes the name from an address that has one", async () => {
    const address =
      "content://com.android.externalstorage.documents/document/primary%3ADownload%2F%E7%8C%AB.txt";
    put(address, TEXT);
    await open(address);
    expect((await books())[0].title).toBe("猫");
  });

  it("asks again about a file that starts the app afresh later, and not at once", async () => {
    put(GMAIL, TEXT);
    await open(GMAIL, true);
    await start();
    await open(GMAIL, true);
    expect(h.confirm).toHaveBeenCalledOnce();
    await start();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6 * 60_000);
    await open(GMAIL, true);
    expect(h.confirm).toHaveBeenCalledTimes(2);
    expect(await books()).toHaveLength(1);
  });

  it("refuses one that is much too large, also if Android did not know it before", async () => {
    put(GMAIL, new Uint8Array(50_000_001));
    h.saidSize = 0;
    await open(GMAIL);
    expect(h.alert).toHaveBeenCalledWith("File not opened", expect.stringMatching(/51 MB/));
    expect([...h.files.keys()]).toEqual([GMAIL]);
  });
});

it.each([
  ["ios", "file:///private/var/mobile/Containers/Data/Application/A1/Library/other.txt"],
  ["ios", `${INBOX}../SQLite/user.txt`],
  ["ios", `${INBOX}..%2FSQLite%2Fuser.txt`],
  ["ios", `${INBOX}%zz.txt`],
  ["android", "file:///data/data/tokyo.jiten.mobile/files/other.txt"],
])("opens no file from elsewhere (%s, %s)", async (os, address) => {
  h.platform.OS = os;
  put(address, TEXT);
  await open(address);
  expect(h.alert).toHaveBeenCalledWith("File not opened", expect.stringMatching(/from that place/));
  expect(h.files.size).toBe(1);
});

it("goes to the library if a link names a file that nobody gave", async () => {
  for (const params of [{}, { number: "7" }, { number: INBOX }] as Record<string, string>[]) {
    h.params = params;
    render(<Screen />);
    await waitFor(() => expect(h.replace).toHaveBeenLastCalledWith("/reader"));
    cleanup();
    h.replace.mockClear();
  }
});

it("says that the file is not open yet while the library does not open", async () => {
  vi.useFakeTimers();
  const { db } = h;
  h.db = null;
  put(inInbox("猫.txt"), TEXT);
  give(inInbox("猫.txt"));
  render(<Screen />);
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(screen.getByText(/your library has not opened/)).toBeTruthy();
  vi.useRealTimers();
  h.db = db;
});
