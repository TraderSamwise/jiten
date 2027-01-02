/**
 * @vitest-environment jsdom
 */
import React from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockOpenDictDb = { name: "dict-db" };
const mockAudioDb = { name: "audio-db" };
const mockStrokesDb = { name: "strokes-db" };
const mockExtendedDb = { name: "extended-db" };

const dictDownloadMocks = vi.hoisted(() => ({
  isDictReady: vi.fn(),
  isAudioReady: vi.fn(),
  hasInstalledAudioDb: vi.fn(),
  isDictFull: vi.fn(),
  noteSmallVersion: async () => {},
  allowFetchingAnew: async () => {},
  isToFetchAnew: async () => false,
  noteDamaged: async () => {},
  noteFetchedAnew: async () => {},
  publishedAudio: () => 23,
  setDictFull: vi.fn(),
  fetchManifest: vi.fn(),
  downloadDictionary: vi.fn(),
  downloadUpdate: vi.fn(),
  downloadFullDictionary: vi.fn(),
  downloadAudio: vi.fn(),
  knownAudioPacks: vi.fn(async (): Promise<{ url: string; count: number } | null> => null),
  rememberAudioPacks: vi.fn(async () => {}),
  removeAudio: vi.fn(),
  hasStoredAudio: vi.fn(async () => false),
  checkForUpdate: vi.fn(),
  getStoredDictVersion: vi.fn(),
  setLocalVersion: vi.fn(),
  determineUpdateAction: vi.fn(),
  loadWebDictDb: vi.fn(),
  loadWebAudioDb: vi.fn(),
  isStrokesReady: vi.fn(),
  hasInstalledStrokesDb: vi.fn(),
  downloadStrokesDb: vi.fn(),
  setStrokesVersion: vi.fn(),
  openStrokesDb: vi.fn(),
  isCourseReady: vi.fn(),
  hasInstalledCourseDb: vi.fn(),
  downloadCourseDb: vi.fn(),
  setCourseVersion: vi.fn(),
  openCourseDb: vi.fn(),
  removeCourseDb: vi.fn(async () => {}),
}));

const extendedDownloadMocks = vi.hoisted(() => ({
  isExtendedReady: vi.fn(),
  hasInstalledExtendedDb: vi.fn(),
  downloadExtendedDb: vi.fn(),
  setExtendedVersion: vi.fn(),
}));

const extendedDbMocks = vi.hoisted(() => ({
  openExtendedDb: vi.fn(),
}));

const platform = vi.hoisted(() => ({ OS: "web" }));
const app = vi.hoisted(() => ({ changesTo: (_state: string) => {} }));

const webLockMocks = vi.hoisted(() => ({
  release: () => {},
  handOvers: 0,
  onOffered: (_take: () => void) => {},
}));

vi.mock("expo-file-system/legacy", () => ({
  documentDirectory: "file:///",
  getInfoAsync: async () => ({ exists: false }),
}));
vi.mock("expo-sqlite", () => ({
  openDatabaseAsync: vi.fn(),
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    Platform: platform,
    AppState: {
      addEventListener: (_event: string, listener: (state: string) => void) => {
        app.changesTo = listener;
        return { remove() {} };
      },
    },
  };
});

vi.mock("./dict-download", () => dictDownloadMocks);
vi.mock("./extended-download", () => ({ ...extendedDownloadMocks, ...extendedDbMocks }));
vi.mock("./web-lock", async (importActual) => ({
  ...(await importActual<typeof import("./web-lock")>()),
  onReleaseRequested: (callback: () => void) => {
    webLockMocks.release = () => {
      webLockMocks.handOvers++;
      callback();
    };
    return () => {};
  },
  watchHandOver: () => {
    const seen = webLockMocks.handOvers;
    return () => webLockMocks.handOvers !== seen;
  },
  onDatabaseOffered: (take: () => void) => {
    webLockMocks.onOffered(take);
    return () => {};
  },
}));
vi.mock("./dict-client-migrations", () => ({
  readFileVersion: async () => null,
  runClientDictMigrations: vi.fn(),
}));
/** Of a file that can be read. */
const getFirstAsync = async () => null;

vi.mock("@/lib/native-guard", () => ({
  isNativeModuleAvailable: vi.fn(() => false),
}));

import * as SQLite from "expo-sqlite";
import { DatabaseProvider, useDatabase } from "./provider";
import { runClientDictMigrations } from "./dict-client-migrations";
import { DICT_VERSION } from "./dict-version";

function createWrapper() {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return <DatabaseProvider>{children}</DatabaseProvider>;
  };
}

describe("DatabaseProvider", () => {
  // A provider left mounted goes on answering the document's events.
  afterEach(cleanup);

  beforeEach(() => {
    vi.clearAllMocks();

    dictDownloadMocks.isDictReady.mockResolvedValue(true);
    dictDownloadMocks.fetchManifest.mockRejectedValue(new Error("server unavailable"));
    dictDownloadMocks.checkForUpdate.mockResolvedValue(false);
    dictDownloadMocks.loadWebDictDb.mockResolvedValue(mockOpenDictDb);
    dictDownloadMocks.loadWebAudioDb.mockResolvedValue(mockAudioDb);
    dictDownloadMocks.hasInstalledAudioDb.mockResolvedValue(true);
    dictDownloadMocks.hasStoredAudio.mockResolvedValue(false);
    dictDownloadMocks.knownAudioPacks.mockResolvedValue(null);
    dictDownloadMocks.hasInstalledStrokesDb.mockResolvedValue(true);
    extendedDownloadMocks.hasInstalledExtendedDb.mockResolvedValue(true);
    dictDownloadMocks.openStrokesDb.mockResolvedValue(mockStrokesDb);
    extendedDbMocks.openExtendedDb.mockResolvedValue(mockExtendedDb);
  });

  it("opens locally installed optional DBs when manifest fetch fails", async () => {
    dictDownloadMocks.isDictFull.mockResolvedValue(true);
    const { result } = renderHook(() => useDatabase(), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isReady).toBe(true);
      expect(result.current.isDownloaded).toBe(true);
      expect(result.current.dictDb).toBe(mockOpenDictDb);
      expect(result.current.audioDb).toBe(mockAudioDb);
      expect(result.current.strokesDb).toBe(mockStrokesDb);
      expect(result.current.extendedDb).toBe(mockExtendedDb);
    });

    expect(result.current.optionalDataSource).toEqual({
      audio: "local",
      strokes: "local",
      extended: "local",
    });
    expect(result.current.backgroundStatus).toEqual([
      expect.objectContaining({ key: "audio", state: "ready" }),
      expect.objectContaining({ key: "strokes", state: "ready" }),
      expect.objectContaining({ key: "extended", state: "ready" }),
    ]);
    expect(dictDownloadMocks.fetchManifest).toHaveBeenCalledOnce();
  });

  it("opens once on native when the app becomes active before the network has answered", async () => {
    platform.OS = "ios";
    try {
      dictDownloadMocks.isDictFull.mockResolvedValue(false);
      const db = { name: "native", getFirstAsync } as unknown as SQLite.SQLiteDatabase;
      vi.mocked(SQLite.openDatabaseAsync).mockResolvedValue(db);
      const fetches: (() => void)[] = [];
      dictDownloadMocks.fetchManifest.mockImplementation(
        () => new Promise((_, reject) => fetches.push(() => reject(new Error("offline")))),
      );
      const { result } = renderHook(() => useDatabase(), { wrapper: createWrapper() });
      await waitFor(() => expect(fetches).toHaveLength(1));
      act(() => app.changesTo("active"));
      await waitFor(() => expect(fetches).toHaveLength(2));

      fetches[0]();
      await waitFor(() => expect(result.current.dictDb).toBe(db));
      const names = vi.mocked(SQLite.openDatabaseAsync).mock.calls.map(([name]) => name);
      expect(names.filter((name) => name === "dictionary.db")).toHaveLength(1);
    } finally {
      platform.OS = "web";
    }
  });

  it("opens an update on native though the user came back during its download", async () => {
    platform.OS = "ios";
    try {
      // With no full one to download, which would be opened in any case.
      dictDownloadMocks.fetchManifest.mockResolvedValueOnce({ version: DICT_VERSION });
      dictDownloadMocks.checkForUpdate.mockResolvedValue(true);
      dictDownloadMocks.isDictFull.mockResolvedValue(false);
      let installed = { name: "old", getFirstAsync };
      vi.mocked(SQLite.openDatabaseAsync).mockImplementation(
        async (file) =>
          (file === "dictionary.db" ? installed : { name: file, getFirstAsync }) as never,
      );
      let arrive = () => {};
      dictDownloadMocks.downloadUpdate.mockImplementationOnce(
        () => new Promise<void>((resolve) => (arrive = resolve)),
      );
      const { result } = renderHook(() => useDatabase(), { wrapper: createWrapper() });
      await waitFor(() => expect(result.current.downloadStatus.state).toBe("needs-download"));
      act(() => void result.current.startDownload());
      act(() => app.changesTo("active"));
      await waitFor(() => expect(result.current.dictDb).toBe(installed));
      installed = { name: "updated", getFirstAsync };
      await act(async () => arrive());
      await waitFor(() => expect(result.current.dictDb).toBe(installed));
    } finally {
      platform.OS = "web";
    }
  });

  it("opens locally installed optional DBs even when manifest fetch succeeds", async () => {
    dictDownloadMocks.fetchManifest.mockResolvedValue({
      version: 23,
      url: "https://example.com/dict.db",
      sizeBytes: 1,
      compressedSizeBytes: 1,
      miniUrl: "https://example.com/dict-mini.db",
      miniSizeBytes: 1,
      audioUrl: "https://example.com/audio.db",
      audioSizeBytes: 1,
      extended: {
        version: 3,
        sizeBytes: 1,
        url: "https://example.com/extended.db",
      },
      strokes: {
        version: 1,
        sizeBytes: 1,
        url: "https://example.com/strokes.db",
      },
    });

    const { result } = renderHook(() => useDatabase(), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isReady).toBe(true);
      expect(result.current.isDownloaded).toBe(true);
      expect(result.current.dictDb).toBe(mockOpenDictDb);
      expect(result.current.audioDb).toBe(mockAudioDb);
      expect(result.current.strokesDb).toBe(mockStrokesDb);
      expect(result.current.extendedDb).toBe(mockExtendedDb);
    });

    expect(result.current.optionalDataSource).toEqual({
      audio: "local",
      strokes: "local",
      extended: "local",
    });
  });

  it("reports optional DB open failures without blocking base dictionary startup", async () => {
    dictDownloadMocks.isDictFull.mockResolvedValue(true);
    dictDownloadMocks.loadWebAudioDb.mockRejectedValue(new Error("audio failed"));
    dictDownloadMocks.openStrokesDb.mockRejectedValue(new Error("strokes failed"));
    extendedDbMocks.openExtendedDb.mockRejectedValue(new Error("extended failed"));

    const { result } = renderHook(() => useDatabase(), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isReady).toBe(true);
      expect(result.current.isDownloaded).toBe(true);
      expect(result.current.dictDb).toBe(mockOpenDictDb);
    });

    expect(result.current.audioDb).toBeNull();
    expect(result.current.strokesDb).toBeNull();
    expect(result.current.extendedDb).toBeNull();
    expect(result.current.optionalDataSource).toEqual({
      audio: null,
      strokes: null,
      extended: null,
    });
    expect(result.current.backgroundStatus).toEqual([
      expect.objectContaining({ key: "audio", state: "error" }),
      expect.objectContaining({ key: "strokes", state: "error" }),
      expect.objectContaining({ key: "extended", state: "error" }),
    ]);
  });

  describe("the dictionary on returning to a web tab", () => {
    const finishOpens: (() => void)[] = [];
    const opened: { closeAsync: ReturnType<typeof vi.fn> }[] = [];
    const returnToTab = () =>
      act(async () => void document.dispatchEvent(new Event("visibilitychange")));

    beforeEach(() => {
      finishOpens.length = 0;
      opened.length = 0;
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
      dictDownloadMocks.loadWebDictDb.mockImplementation(() => {
        const db = { ...mockOpenDictDb, closeAsync: vi.fn(async () => {}) };
        opened.push(db);
        return new Promise((resolve) => finishOpens.push(() => resolve(db)));
      });
    });
    afterEach(() => void vi.restoreAllMocks());

    async function mountOpening() {
      const hook = renderHook(() => useDatabase(), { wrapper: createWrapper() });
      await waitFor(() => expect(finishOpens).toHaveLength(1));
      return hook;
    }

    it("is not opened again while it is still opening", async () => {
      const { result } = await mountOpening();
      await returnToTab();
      await returnToTab();
      await act(async () => finishOpens[0]());
      await waitFor(() => expect(result.current.dictDb).not.toBeNull());
      expect(dictDownloadMocks.loadWebDictDb).toHaveBeenCalledOnce();
    });

    it("is opened once however many requests are waiting for the manifest", async () => {
      const answers: (() => void)[] = [];
      dictDownloadMocks.fetchManifest.mockImplementation(
        () => new Promise((_, reject) => answers.push(() => reject(new Error("offline")))),
      );
      const { result } = renderHook(() => useDatabase(), { wrapper: createWrapper() });
      await waitFor(() => expect(answers).toHaveLength(1));
      // The first request may never be answered, so returning has to try again.
      await returnToTab();
      await waitFor(() => expect(answers).toHaveLength(2));
      await act(async () => answers[1]());
      await waitFor(() => expect(finishOpens).toHaveLength(1));
      await act(async () => answers[0]());
      await act(async () => finishOpens[0]());
      expect(result.current.dictDb).not.toBeNull();
      expect(dictDownloadMocks.loadWebDictDb).toHaveBeenCalledOnce();
    });

    it.each([
      ["after it has opened", true],
      ["while it is opening", false],
    ])("downloads by the manifest of an init that gave way %s", async (_when, opened) => {
      const answers: ((manifest?: object) => void)[] = [];
      dictDownloadMocks.isDictFull.mockResolvedValue(true);
      dictDownloadMocks.isAudioReady.mockResolvedValue(true);
      extendedDownloadMocks.isExtendedReady.mockResolvedValue(false);
      dictDownloadMocks.fetchManifest.mockImplementation(
        () =>
          new Promise((resolve, reject) =>
            answers.push((manifest) =>
              manifest ? resolve(manifest) : reject(new Error("offline")),
            ),
          ),
      );
      const { result } = renderHook(() => useDatabase(), { wrapper: createWrapper() });
      await waitFor(() => expect(answers).toHaveLength(1));
      await returnToTab();
      await waitFor(() => expect(answers).toHaveLength(2));
      await act(async () => answers[1]());
      await waitFor(() => expect(finishOpens).toHaveLength(1));
      const extended = { version: 4, sizeBytes: 1, url: "https://example.com/extended.db" };
      if (opened) await act(async () => finishOpens[0]());
      await act(async () => answers[0]({ version: 23, extended }));
      if (!opened) await act(async () => finishOpens[0]());
      await waitFor(() => expect(result.current.dictDb).not.toBeNull());
      await waitFor(() => expect(extendedDownloadMocks.downloadExtendedDb).toHaveBeenCalledOnce());
      expect(finishOpens).toHaveLength(1);
    });

    it("is open before the full one is downloaded, which then stays", async () => {
      const answers: ((manifest?: object) => void)[] = [];
      const full = { name: "full-dict" };
      dictDownloadMocks.isDictFull.mockResolvedValue(false);
      dictDownloadMocks.fetchManifest.mockImplementation(
        () =>
          new Promise((resolve, reject) =>
            answers.push((manifest) =>
              manifest ? resolve(manifest) : reject(new Error("offline")),
            ),
          ),
      );
      const { result } = renderHook(() => useDatabase(), { wrapper: createWrapper() });
      await waitFor(() => expect(answers).toHaveLength(1));
      await returnToTab();
      await waitFor(() => expect(answers).toHaveLength(2));
      await act(async () => answers[1]());
      await waitFor(() => expect(finishOpens).toHaveLength(1));
      await act(async () => answers[0]({ version: 23, url: "https://example.com/dict.db" }));
      dictDownloadMocks.loadWebDictDb.mockResolvedValue(full);
      await returnToTab();
      expect(dictDownloadMocks.downloadFullDictionary).not.toHaveBeenCalled();
      await act(async () => finishOpens[0]());
      await waitFor(() => expect(result.current.dictDb).toBe(full));
      expect(dictDownloadMocks.downloadFullDictionary).toHaveBeenCalledOnce();
    });

    it("is ready once migrated, though an init that lost the race ends later", async () => {
      const answers: (() => void)[] = [];
      dictDownloadMocks.isDictReady.mockResolvedValue(false);
      dictDownloadMocks.getStoredDictVersion.mockResolvedValue(1);
      dictDownloadMocks.determineUpdateAction.mockReturnValue({
        type: "client-migration",
        fromVersion: 1,
        toVersion: 2,
      });
      dictDownloadMocks.fetchManifest.mockImplementation(
        () => new Promise((resolve) => answers.push(() => resolve({ version: 1 }))),
      );
      const { result } = renderHook(() => useDatabase(), { wrapper: createWrapper() });
      await waitFor(() => expect(answers).toHaveLength(1));
      await returnToTab();
      await waitFor(() => expect(answers).toHaveLength(2));
      await act(async () => answers[1]());
      await waitFor(() => expect(finishOpens).toHaveLength(1));
      await act(async () => finishOpens[0]());
      await waitFor(() => expect(result.current.downloadStatus.state).toBe("ready"));
      await act(async () => answers[0]());
      expect(result.current.downloadStatus.state).toBe("ready");
      expect(finishOpens).toHaveLength(1);
    });

    it("is opened again when another tab took it while it was opening", async () => {
      await mountOpening();
      act(() => webLockMocks.release());
      await returnToTab();
      await waitFor(() => expect(finishOpens).toHaveLength(2));
      // The first one ending does not let a third begin.
      await act(async () => finishOpens[0]());
      act(() => webLockMocks.release());
      await returnToTab();
      await waitFor(() => expect(finishOpens).toHaveLength(3));
      await act(async () => finishOpens[1]());
    });

    it("is not the copy whose migration was cut short by another window", async () => {
      dictDownloadMocks.isDictReady.mockResolvedValue(false);
      dictDownloadMocks.getStoredDictVersion.mockResolvedValue(1);
      dictDownloadMocks.setLocalVersion.mockResolvedValue(undefined);
      const migrated: (() => void)[] = [];
      vi.mocked(runClientDictMigrations).mockImplementation(
        () => new Promise((resolve) => migrated.push(() => resolve(DICT_VERSION))),
      );
      const { result } = await mountOpening();
      await act(async () => finishOpens[0]());
      await waitFor(() => expect(migrated).toHaveLength(1));
      act(() => webLockMocks.release());
      await returnToTab();
      await waitFor(() => expect(finishOpens).toHaveLength(2));

      await act(async () => migrated[0]());
      expect(result.current.dictDb).toBeNull();
      expect(opened[0].closeAsync).toHaveBeenCalledOnce();
      await act(async () => finishOpens[1]());
      await waitFor(() => expect(migrated).toHaveLength(2));
      await act(async () => migrated[1]());
      expect(result.current.dictDb).not.toBeNull();
      expect(result.current.downloadStatus.state).toBe("ready");
    });

    it("shows no error for an open that failed because another window took it", async () => {
      let fail = () => {};
      dictDownloadMocks.loadWebDictDb.mockImplementationOnce(
        () => new Promise((_, reject) => (fail = () => reject(new Error("Database not found")))),
      );
      const { result } = renderHook(() => useDatabase(), { wrapper: createWrapper() });
      await waitFor(() => expect(dictDownloadMocks.loadWebDictDb).toHaveBeenCalledOnce());
      act(() => webLockMocks.release());
      await returnToTab();
      await waitFor(() => expect(finishOpens).toHaveLength(1));
      await act(async () => fail());
      expect(result.current.downloadStatus.state).not.toBe("error");
      await act(async () => finishOpens[0]());
      expect(result.current.dictDb).not.toBeNull();
    });

    it("is opened again when another tab took it while the optional data was opening", async () => {
      let finishAudio = () => {};
      dictDownloadMocks.loadWebAudioDb.mockImplementationOnce(
        () => new Promise((resolve) => (finishAudio = () => resolve(mockAudioDb))),
      );
      const { result } = await mountOpening();
      await act(async () => finishOpens[0]());
      await waitFor(() => expect(result.current.dictDb).not.toBeNull());
      act(() => webLockMocks.release());
      await returnToTab();
      await waitFor(() => expect(finishOpens).toHaveLength(2));
      await act(async () => finishAudio());
    });

    it("plays from no pack while the file with all recordings is opened again", async () => {
      dictDownloadMocks.knownAudioPacks.mockResolvedValue({ url: "packs", count: 1 });
      dictDownloadMocks.hasStoredAudio.mockResolvedValue(true);
      const opens: (() => void)[] = [];
      dictDownloadMocks.loadWebAudioDb.mockImplementation(
        () => new Promise((resolve) => opens.push(() => resolve(mockAudioDb))),
      );
      const { result } = await mountOpening();
      await act(async () => finishOpens[0]());
      await waitFor(() => expect(opens).toHaveLength(1));
      act(() => webLockMocks.release());
      await returnToTab();
      await waitFor(() => expect(finishOpens).toHaveLength(2));
      await act(async () => finishOpens[1]());
      await waitFor(() => expect(opens).toHaveLength(2));
      await act(async () => opens[0]());
      expect([result.current.dictDb === null, result.current.recordings]).toEqual([false, null]);
      await act(async () => opens[1]());
      await waitFor(() => expect(result.current.recordings?.isFetched).toBe(false));
    });

    it("shows no error for optional data that failed because another window took it", async () => {
      dictDownloadMocks.fetchManifest.mockImplementation(() => new Promise(() => {}));
      let fail = () => {};
      dictDownloadMocks.hasInstalledAudioDb.mockImplementationOnce(
        () => new Promise((_, reject) => (fail = () => reject(new Error("read failed")))),
      );
      const { result } = await mountOpening();
      await act(async () => finishOpens[0]());
      await waitFor(() => expect(dictDownloadMocks.hasInstalledAudioDb).toHaveBeenCalledOnce());
      act(() => webLockMocks.release());
      await returnToTab();
      await act(async () => fail());
      expect(result.current.downloadStatus.state).not.toBe("error");
    });

    it("tries a failed download again once the run it was in has ended", async () => {
      dictDownloadMocks.isDictFull.mockResolvedValue(false);
      dictDownloadMocks.isAudioReady.mockResolvedValue(false);
      dictDownloadMocks.fetchManifest.mockResolvedValue({
        version: 23,
        url: "https://example.com/dict.db",
        audioUrl: "https://example.com/audio.db",
      });
      dictDownloadMocks.downloadFullDictionary.mockRejectedValueOnce(new Error("offline"));
      let endAudio = () => {};
      dictDownloadMocks.downloadAudio.mockImplementationOnce(
        () => new Promise((_, reject) => (endAudio = () => reject(new Error("offline")))),
      );
      const { result } = await mountOpening();
      act(() => result.current.triggerBackgroundDownloads());
      await act(async () => finishOpens[0]());
      await waitFor(() => expect(dictDownloadMocks.downloadAudio).toHaveBeenCalledOnce());

      act(() => webLockMocks.release());
      act(() => result.current.takeDatabaseHere());
      await waitFor(() => expect(finishOpens).toHaveLength(2));
      await act(async () => finishOpens[1]());
      expect(dictDownloadMocks.downloadFullDictionary).toHaveBeenCalledOnce();
      await act(async () => endAudio());
      await waitFor(() =>
        expect(dictDownloadMocks.downloadFullDictionary).toHaveBeenCalledTimes(2),
      );
    });

    it("goes on with a download that another window cut off", async () => {
      dictDownloadMocks.isDictFull.mockResolvedValue(false);
      dictDownloadMocks.fetchManifest.mockResolvedValue({
        version: 23,
        url: "https://example.com/dict.db",
      });
      let cutOff = () => {};
      dictDownloadMocks.downloadFullDictionary.mockImplementationOnce(
        () => new Promise((_, reject) => (cutOff = () => reject(new Error("cut off")))),
      );
      let offered = () => {};
      webLockMocks.onOffered = (take) => (offered = take);
      const { result } = await mountOpening();
      await returnToTab();
      await act(async () => finishOpens[0]());
      await waitFor(() => expect(dictDownloadMocks.downloadFullDictionary).toHaveBeenCalledOnce());
      act(() => webLockMocks.release());
      await act(async () => cutOff());

      act(() => offered());
      await waitFor(() => expect(finishOpens).toHaveLength(2));
      await act(async () => finishOpens[1]());
      await waitFor(() =>
        expect(dictDownloadMocks.downloadFullDictionary).toHaveBeenCalledTimes(2),
      );
      expect(result.current.dictDb).not.toBeNull();
    });

    it("is not opened again after a page was frozen while it was opening", async () => {
      await mountOpening();
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 600_000);
      await returnToTab();
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(finishOpens).toHaveLength(1);
    });

    it("is opened again on a return if an open never ended, and once if it ends after all", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
      try {
        const { result } = await mountOpening();
        await act(() => vi.advanceTimersByTimeAsync(20_000));
        await returnToTab();
        expect(finishOpens).toHaveLength(1);
        await act(() => vi.advanceTimersByTimeAsync(11_000));
        await returnToTab();
        await waitFor(() => expect(finishOpens).toHaveLength(2));

        await act(async () => finishOpens[0]());
        expect(result.current.dictDb).toBeNull();
        expect(opened[0].closeAsync).toHaveBeenCalledOnce();
        await act(async () => finishOpens[1]());
        expect(result.current.dictDb).toBe(opened[1]);
        expect(opened[1].closeAsync).not.toHaveBeenCalled();
        expect(result.current.downloadStatus.state).toBe("ready");
      } finally {
        vi.useRealTimers();
      }
    });

    describe("while a downloaded one is put in its place", () => {
      const manifest = { version: DICT_VERSION, url: "https://example.com/dict.db" };
      /** The steps of the download, each of which ends when the test says so. */
      let arrive = () => {};
      let store = () => {};
      let storing = false;

      async function download(
        _manifest: unknown,
        _onProgress: unknown,
        onStatusChange?: (status: string) => void | Promise<void>,
      ) {
        await new Promise<void>((resolve) => (arrive = resolve));
        await onStatusChange?.("saving");
        storing = true;
        await new Promise<void>((resolve) => (store = resolve));
      }

      beforeEach(() => {
        storing = false;
        dictDownloadMocks.fetchManifest.mockResolvedValue(manifest);
        dictDownloadMocks.downloadDictionary.mockImplementation(async (...args) => {
          await download(...(args as Parameters<typeof download>));
          dictDownloadMocks.isDictReady.mockResolvedValue(true);
        });
        dictDownloadMocks.downloadFullDictionary.mockImplementation(download);
        dictDownloadMocks.downloadUpdate.mockImplementation(async (...args) => {
          await download(...(args as Parameters<typeof download>));
          dictDownloadMocks.isDictFull.mockResolvedValue(true);
        });
      });

      type Request = { resolve: (m: object) => void; reject: (err: Error) => void };
      function holdRequests() {
        const requests: Request[] = [];
        dictDownloadMocks.fetchManifest.mockImplementation(
          () => new Promise((resolve, reject) => requests.push({ resolve, reject })),
        );
        return requests;
      }

      async function downloadFirst() {
        dictDownloadMocks.isDictReady.mockResolvedValue(false);
        dictDownloadMocks.getStoredDictVersion.mockResolvedValue(null);
        dictDownloadMocks.determineUpdateAction.mockReturnValue({
          type: "full-download",
          manifest,
        });
        const hook = renderHook(() => useDatabase(), { wrapper: createWrapper() });
        await waitFor(() =>
          expect(hook.result.current.downloadStatus.state).toBe("needs-download"),
        );
        act(() => void hook.result.current.startDownload());
        await act(async () => arrive());
        await waitFor(() => expect(storing).toBe(true));
        return hook;
      }

      it("is opened once when the user comes back during the open of a first download", async () => {
        const { result } = await downloadFirst();
        await act(async () => store());
        await waitFor(() => expect(finishOpens).toHaveLength(1));
        await returnToTab();
        await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
        expect(finishOpens).toHaveLength(1);
        await act(async () => finishOpens[0]());
        expect(result.current.dictDb).toBe(opened[0]);
        expect(result.current.downloadStatus.state).toBe("ready");
      });

      it("is opened once when the user comes back just before that open", async () => {
        const { result } = await downloadFirst();
        dictDownloadMocks.isDictReady.mockResolvedValue(true);
        await returnToTab();
        await waitFor(() => expect(finishOpens).toHaveLength(1));
        await act(async () => store());
        await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
        expect(finishOpens).toHaveLength(1);
        await act(async () => finishOpens[0]());
        expect(result.current.dictDb).toBe(opened[0]);
        expect(result.current.isDownloaded).toBe(true);
        expect(result.current.downloadStatus.state).toBe("ready");
      });

      /** A hand-over does not stop the download. */
      async function loseWhileDownloading() {
        dictDownloadMocks.isDictFull.mockResolvedValue(false);
        const hook = await mountOpening();
        act(() => hook.result.current.triggerBackgroundDownloads());
        await act(async () => finishOpens[0]());
        await waitFor(() =>
          expect(dictDownloadMocks.downloadFullDictionary).toHaveBeenCalledOnce(),
        );
        act(() => webLockMocks.release());
        return hook;
      }

      it("is open before the full one takes its place", async () => {
        const { result } = await loseWhileDownloading();
        await returnToTab();
        await waitFor(() => expect(finishOpens).toHaveLength(2));
        await act(async () => arrive());
        await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
        expect(storing).toBe(false);

        await act(async () => finishOpens[1]());
        await waitFor(() => expect(storing).toBe(true));
        await act(async () => store());
        await waitFor(() => expect(finishOpens).toHaveLength(3));
        await act(async () => finishOpens[2]());
        expect(result.current.dictDb).toBe(opened[2]);
      });

      describe("and an open never ends", () => {
        beforeEach(
          () =>
            void vi.useFakeTimers({
              toFake: ["setTimeout", "clearTimeout"],
              shouldAdvanceTime: true,
            }),
        );
        afterEach(() => void vi.useRealTimers());

        it("is replaced by the full one, though the user stays on the tab", async () => {
          const { result } = await loseWhileDownloading();
          act(() => result.current.takeDatabaseHere());
          await waitFor(() => expect(finishOpens).toHaveLength(2));
          await act(async () => arrive());
          await act(() => vi.advanceTimersByTimeAsync(31_000));
          expect(storing).toBe(true);
          await act(async () => store());
          await waitFor(() => expect(finishOpens).toHaveLength(3));

          await act(async () => finishOpens[1]());
          expect(opened[1].closeAsync).toHaveBeenCalledOnce();
          await act(async () => finishOpens[2]());
          expect(result.current.dictDb).toBe(opened[2]);
        });

        it("is replaced by an update, though the user stays on the tab", async () => {
          dictDownloadMocks.checkForUpdate.mockResolvedValue(true);
          dictDownloadMocks.isDictFull.mockResolvedValue(true);
          const { result } = await mountOpening();
          await act(async () => finishOpens[0]());
          await waitFor(() => expect(result.current.downloadStatus.state).toBe("needs-download"));
          act(() => void result.current.startDownload());
          // Another window takes the databases, and the open on the return never ends.
          act(() => webLockMocks.release());
          await returnToTab();
          await waitFor(() => expect(finishOpens).toHaveLength(2));
          await act(async () => arrive());
          await act(() => vi.advanceTimersByTimeAsync(31_000));
          expect(storing).toBe(true);
          dictDownloadMocks.checkForUpdate.mockResolvedValue(false);
          await act(async () => store());
          await waitFor(() => expect(finishOpens).toHaveLength(3));

          await act(async () => finishOpens[1]());
          expect(opened[1].closeAsync).toHaveBeenCalledOnce();
          await act(async () => finishOpens[2]());
          expect(result.current.dictDb).toBe(opened[2]);
          expect(result.current.downloadStatus.state).toBe("ready");
        });
      });

      it("is opened with its retries if the download ends before the user's return has begun to", async () => {
        const { result } = await loseWhileDownloading();
        await act(async () => arrive());
        await waitFor(() => expect(storing).toBe(true));
        let answer = () => {};
        dictDownloadMocks.fetchManifest.mockImplementationOnce(
          () => new Promise((resolve) => (answer = () => resolve(manifest))),
        );
        let fail = () => {};
        dictDownloadMocks.loadWebDictDb.mockImplementationOnce(
          () =>
            new Promise((_, reject) => {
              fail = () => reject(new Error("createSyncAccessHandle"));
            }),
        );
        await returnToTab();
        await act(async () => store());
        await waitFor(() => expect(dictDownloadMocks.loadWebDictDb).toHaveBeenCalledTimes(2));
        await act(async () => answer());
        await act(async () => fail());
        await waitFor(() => expect(finishOpens.length).toBeGreaterThan(1));
        await act(async () => finishOpens[1]());
        expect(result.current.dictDb).toBe(opened[1]);
      });

      it("is opened on a return if the open after a first download failed", async () => {
        dictDownloadMocks.loadWebDictDb.mockRejectedValueOnce(new Error("no memory"));
        const { result } = await downloadFirst();
        await act(async () => store());
        await waitFor(() => expect(result.current.downloadStatus.state).toBe("error"));
        await returnToTab();
        await waitFor(() => expect(finishOpens).toHaveLength(1));
        await act(async () => finishOpens[0]());
        expect(result.current.dictDb).toBe(opened[0]);
      });

      it("does not run again if nothing failed in the run that went on", async () => {
        dictDownloadMocks.fetchManifest.mockResolvedValue({
          ...manifest,
          audioUrl: "https://example.com/audio.db",
        });
        dictDownloadMocks.hasInstalledAudioDb.mockResolvedValue(false);
        dictDownloadMocks.isAudioReady.mockResolvedValue(true);
        const { result } = await loseWhileDownloading();
        await returnToTab();
        await waitFor(() => expect(finishOpens).toHaveLength(2));
        await act(async () => finishOpens[1]());
        await act(async () => arrive());
        await waitFor(() => expect(storing).toBe(true));
        dictDownloadMocks.isDictFull.mockResolvedValue(true);
        await act(async () => store());
        await waitFor(() => expect(finishOpens).toHaveLength(3));
        await act(async () => finishOpens[2]());
        await waitFor(() => expect(result.current.audioDb).toBe(mockAudioDb));
        await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
        expect(dictDownloadMocks.isAudioReady).toHaveBeenCalledOnce();
      });

      it("is updated once, though the user came back and the full one was due meanwhile", async () => {
        dictDownloadMocks.checkForUpdate.mockResolvedValue(true);
        dictDownloadMocks.isDictFull.mockResolvedValue(false);
        const { result } = await mountOpening();
        await act(async () => finishOpens[0]());
        await waitFor(() => expect(result.current.downloadStatus.state).toBe("needs-download"));
        act(() => void result.current.startDownload());
        act(() => webLockMocks.release());
        await returnToTab();
        await waitFor(() => expect(finishOpens).toHaveLength(2));
        await act(async () => finishOpens[1]());
        act(() => result.current.triggerBackgroundDownloads());
        await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
        expect(result.current.downloadStatus.state).not.toBe("needs-download");
        expect(dictDownloadMocks.downloadFullDictionary).not.toHaveBeenCalled();
        await act(async () => arrive());
        await waitFor(() => expect(storing).toBe(true));
        await act(async () => store());
        await waitFor(() => expect(finishOpens).toHaveLength(3));
        await act(async () => finishOpens[2]());
        await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
        expect(dictDownloadMocks.downloadUpdate).toHaveBeenCalledOnce();
        expect(dictDownloadMocks.downloadFullDictionary).not.toHaveBeenCalled();
      });

      it("is opened by Retry, if it failed to on a return, while the full one is on its way", async () => {
        dictDownloadMocks.checkForUpdate.mockResolvedValue(true);
        const { result } = await loseWhileDownloading();
        dictDownloadMocks.loadWebDictDb.mockRejectedValueOnce(new Error("no memory"));
        await returnToTab();
        await waitFor(() => expect(result.current.downloadStatus.state).toBe("error"));
        await act(async () => void result.current.retryManifest());
        await waitFor(() => expect(finishOpens).toHaveLength(2));
        await act(async () => finishOpens[1]());
        expect(result.current.dictDb).toBe(opened[1]);
        // In case the full one, which brings the update, does not come.
        expect(result.current.downloadStatus).toMatchObject({ update: manifest });
      });

      it("stays on offer when a request fails after an earlier one was answered", async () => {
        dictDownloadMocks.isDictReady.mockResolvedValue(false);
        dictDownloadMocks.determineUpdateAction.mockReturnValue({ type: "full-download" });
        const requests = holdRequests();
        const { result } = renderHook(() => useDatabase(), { wrapper: createWrapper() });
        await waitFor(() => expect(requests).toHaveLength(1));
        await returnToTab();
        await waitFor(() => expect(requests).toHaveLength(2));
        await act(async () => requests[0].resolve(manifest));
        await act(async () => requests[1].reject(new Error("timed out")));
        expect(result.current.downloadStatus.state).toBe("needs-download");
      });

      it.each([
        ["brings the list", (requests: Request[]) => requests[0].resolve(manifest)],
        ["fails", (requests: Request[]) => requests[0].reject(new Error("offline"))],
      ])("goes on when a request of the user's return %s late", async (_, end) => {
        dictDownloadMocks.isDictReady.mockResolvedValue(false);
        dictDownloadMocks.determineUpdateAction.mockReturnValue({ type: "full-download" });
        const { result } = renderHook(() => useDatabase(), { wrapper: createWrapper() });
        await waitFor(() => expect(result.current.downloadStatus.state).toBe("needs-download"));
        act(() => void result.current.startDownload());
        const during = holdRequests();
        await returnToTab();
        await act(async () => end(during));
        expect(result.current.downloadStatus.state).toBe("downloading");

        const after = holdRequests();
        await returnToTab();
        await act(async () => arrive());
        await waitFor(() => expect(storing).toBe(true));
        await act(async () => store());
        await waitFor(() => expect(finishOpens).toHaveLength(1));
        await act(async () => end(after));
        expect(result.current.downloadStatus.state).toBe("preparing");
        await act(async () => finishOpens[0]());
        expect(result.current.downloadStatus.state).toBe("ready");
      });

      /** The open of the user's return, and the one after it. */
      async function failOnReturn() {
        const hook = await mountOpening();
        await act(async () => finishOpens[0]());
        act(() => webLockMocks.release());
        for (let i = 0; i < 2; i++)
          dictDownloadMocks.loadWebDictDb.mockRejectedValueOnce(new Error("no memory"));
        await returnToTab();
        await waitFor(() => expect(hook.result.current.downloadStatus.state).toBe("error"));
        return hook;
      }

      it("is opened by Retry, and not offered anew, if it did not open at the start", async () => {
        dictDownloadMocks.loadWebDictDb.mockRejectedValueOnce(new Error("no memory"));
        const { result } = renderHook(() => useDatabase(), { wrapper: createWrapper() });
        await waitFor(() => expect(result.current.downloadStatus.state).toBe("error"));
        act(() => void result.current.retryManifest());
        await waitFor(() => expect(finishOpens).toHaveLength(1));
        await act(async () => finishOpens[0]());
        expect(result.current.dictDb).toBe(opened[0]);
        expect(result.current.downloadStatus.state).toBe("ready");
        expect(dictDownloadMocks.downloadDictionary).not.toHaveBeenCalled();
      });

      it("is opened by Retry if it did not open after its first download", async () => {
        dictDownloadMocks.loadWebDictDb.mockRejectedValueOnce(new Error("no memory"));
        const { result } = await downloadFirst();
        await act(async () => store());
        await waitFor(() => expect(result.current.downloadStatus.state).toBe("error"));
        act(() => void result.current.retryManifest());
        await waitFor(() => expect(finishOpens).toHaveLength(1));
        await act(async () => finishOpens[0]());
        expect(result.current.downloadStatus.state).toBe("ready");
        expect(dictDownloadMocks.downloadDictionary).toHaveBeenCalledOnce();
      });

      const NOT_LOADED = new Error("Error: SQLite could not be loaded: CompileError: (code 10)");
      const told = {
        state: "error",
        message: expect.stringContaining("A part of Jiten could not be loaded."),
        mustReload: true,
      };

      it("is told at once to need a reload if SQLite did not arrive, each time", async () => {
        for (let i = 0; i < 3; i++)
          dictDownloadMocks.loadWebDictDb.mockRejectedValueOnce(NOT_LOADED);
        const { result } = renderHook(() => useDatabase(), { wrapper: createWrapper() });
        await waitFor(() => expect(result.current.downloadStatus).toMatchObject(told));
        for (let i = 0; i < 2; i++) await returnToTab();
        expect(result.current.downloadStatus).toMatchObject(told);
      });

      it("is not blamed on the connection if there was no memory for SQLite", async () => {
        const reason = "RangeError: WebAssembly.Memory(): could not allocate memory";
        const err = new Error(`Error: SQLite could not be loaded: ${reason}`);
        dictDownloadMocks.loadWebDictDb.mockRejectedValueOnce(err);
        const { result } = renderHook(() => useDatabase(), { wrapper: createWrapper() });
        const message = expect.stringContaining("There is not enough memory to open Jiten.");
        await waitFor(() =>
          expect(result.current.downloadStatus).toMatchObject({ message, mustReload: true }),
        );
      });

      it("says when what arrived is stored, as only then may the page go", async () => {
        const { result } = await downloadFirst();
        expect(result.current.downloadStatus).toEqual({ state: "preparing", isStoring: true });
        await act(async () => store());
        expect(result.current.downloadStatus).toEqual({ state: "preparing" });
      });

      it("says so too if a return to the tab is opening it by then", async () => {
        const { result } = await downloadFirst();
        dictDownloadMocks.isDictReady.mockResolvedValue(true);
        await returnToTab();
        await waitFor(() => expect(finishOpens).toHaveLength(1));
        expect(result.current.downloadStatus).toEqual({ state: "preparing", isStoring: true });
        await act(async () => store());
        expect(result.current.downloadStatus).toEqual({ state: "preparing" });
        await act(async () => finishOpens[0]());
        expect(result.current.downloadStatus).toEqual({ state: "ready" });
      });

      it("is told so after its first download as well", async () => {
        dictDownloadMocks.loadWebDictDb.mockRejectedValueOnce(NOT_LOADED);
        const { result } = await downloadFirst();
        await act(async () => store());
        await waitFor(() => expect(result.current.downloadStatus).toMatchObject(told));
      });

      it("can be downloaded anew if it does not open, though another open is under way", async () => {
        const { result } = await failOnReturn();
        await act(() => result.current.retryManifest());
        expect(result.current.downloadStatus.state).toBe("error");
        await returnToTab();
        await waitFor(() => expect(finishOpens).toHaveLength(2));
        await act(() => result.current.retryManifest());
        expect(result.current.downloadStatus.state).toBe("needs-download");
      });

      it("can be downloaded anew if it does not open after a hand-over", async () => {
        const { result } = await failOnReturn();
        await act(() => result.current.retryManifest());
        expect(result.current.downloadStatus.state).toBe("error");
        await act(() => result.current.retryManifest());
        expect(result.current.downloadStatus.state).toBe("needs-download");
        // The start-up screen shows "Reconnecting" otherwise.
        expect(result.current.isDownloaded).toBe(false);
      });

      it("is not fetched again after an update that came during the other downloads", async () => {
        const extended = { version: 4, sizeBytes: 1, url: "https://example.com/extended.db" };
        dictDownloadMocks.fetchManifest.mockResolvedValue({ ...manifest, extended });
        dictDownloadMocks.checkForUpdate.mockResolvedValue(true);
        dictDownloadMocks.isDictFull.mockResolvedValue(true);
        extendedDownloadMocks.isExtendedReady.mockResolvedValue(false);
        let finishExtended = () => {};
        extendedDownloadMocks.downloadExtendedDb.mockImplementationOnce(
          () => new Promise<void>((resolve) => (finishExtended = resolve)),
        );
        const { result } = await mountOpening();
        act(() => result.current.triggerBackgroundDownloads());
        await act(async () => finishOpens[0]());
        await waitFor(() =>
          expect(extendedDownloadMocks.downloadExtendedDb).toHaveBeenCalledOnce(),
        );
        act(() => void result.current.startDownload());
        await waitFor(() => expect(dictDownloadMocks.downloadUpdate).toHaveBeenCalledOnce());
        await act(async () => arrive());
        await waitFor(() => expect(storing).toBe(true));
        await act(async () => store());
        await waitFor(() => expect(finishOpens).toHaveLength(2));
        await act(async () => finishOpens[1]());
        extendedDownloadMocks.isExtendedReady.mockResolvedValue(true);
        await act(async () => finishExtended());
        await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
        expect(dictDownloadMocks.downloadFullDictionary).not.toHaveBeenCalled();
      });

      it("is not opened again when it was opened from the full one", async () => {
        const { result } = await loseWhileDownloading();
        await act(async () => arrive());
        await waitFor(() => expect(storing).toBe(true));
        await returnToTab();
        await waitFor(() => expect(finishOpens).toHaveLength(2));
        await act(async () => store());
        await waitFor(() => expect(dictDownloadMocks.setDictFull).toHaveBeenCalledOnce());
        await act(async () => finishOpens[1]());
        await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
        expect(finishOpens).toHaveLength(2);
        expect(result.current.dictDb).toBe(opened[1]);
      });
    });
  });

  /** On web each open is a whole copy, 198 MB for the audio, in a memory of 2 GB. */
  describe("the audio and the stroke data on returning to the app", () => {
    const manifest = {
      version: 23,
      audioUrl: "https://example.com/audio.db",
      strokes: { version: 3, sizeBytes: 1, url: "https://example.com/strokes.db" },
    };

    beforeEach(() => {
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
      dictDownloadMocks.fetchManifest.mockResolvedValue(manifest);
      dictDownloadMocks.isDictFull.mockResolvedValue(true);
      dictDownloadMocks.isAudioReady.mockResolvedValue(true);
      dictDownloadMocks.isStrokesReady.mockResolvedValue(true);
      dictDownloadMocks.loadWebAudioDb.mockImplementation(async () => ({ name: "audio" }));
      dictDownloadMocks.openStrokesDb.mockImplementation(async () => ({ name: "strokes" }));
    });
    afterEach(() => void vi.restoreAllMocks());

    const pause = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    async function returnToTab() {
      await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
      await pause();
    }
    async function start() {
      const hook = renderHook(() => useDatabase(), { wrapper: createWrapper() });
      await waitFor(() => expect(hook.result.current.strokesDb).not.toBeNull());
      act(() => hook.result.current.triggerBackgroundDownloads());
      await waitFor(() => expect(hook.result.current.optionalDataSource.strokes).toBe("manifest"));
      await pause();
      return hook;
    }

    it("are not opened again", async () => {
      const { result } = await start();
      const { audioDb, strokesDb } = result.current;
      for (let i = 0; i < 3; i++) await returnToTab();
      expect(dictDownloadMocks.loadWebAudioDb).toHaveBeenCalledOnce();
      expect(dictDownloadMocks.openStrokesDb).toHaveBeenCalledOnce();
      expect(result.current.audioDb).toBe(audioDb);
      expect(result.current.strokesDb).toBe(strokesDb);
      expect(result.current.optionalDataSource).toMatchObject({
        audio: "manifest",
        strokes: "manifest",
      });
    });

    it("are opened again if that failed", async () => {
      dictDownloadMocks.loadWebAudioDb.mockRejectedValueOnce(new Error("no memory"));
      dictDownloadMocks.loadWebAudioDb.mockRejectedValueOnce(new Error("no memory"));
      const { result } = await start();
      expect(result.current.audioDb).toBeNull();
      await returnToTab();
      expect(result.current.audioDb).toEqual({ name: "audio" });
    });

    it("are opened from the file that a download has just put in place", async () => {
      dictDownloadMocks.isAudioReady.mockResolvedValue(false);
      dictDownloadMocks.isStrokesReady.mockResolvedValue(false);
      dictDownloadMocks.downloadAudio.mockImplementation(async () => {
        dictDownloadMocks.isAudioReady.mockResolvedValue(true);
        dictDownloadMocks.loadWebAudioDb.mockImplementation(async () => ({ name: "new audio" }));
      });
      dictDownloadMocks.downloadStrokesDb.mockImplementation(async () => {
        dictDownloadMocks.isStrokesReady.mockResolvedValue(true);
        dictDownloadMocks.openStrokesDb.mockImplementation(async () => ({ name: "new strokes" }));
      });
      const { result } = await start();
      expect(result.current.audioDb).toEqual({ name: "new audio" });
      expect(result.current.strokesDb).toEqual({ name: "new strokes" });
    });

    it("are opened again after another window had the databases", async () => {
      const { result } = await start();
      const { audioDb, strokesDb } = result.current;
      act(() => webLockMocks.release());
      expect(result.current.audioDb).toBeNull();
      await returnToTab();
      await waitFor(() => expect(result.current.strokesDb).not.toBeNull());
      await pause();
      expect(result.current.audioDb).not.toBe(audioDb);
      expect(result.current.strokesDb).not.toBe(strokesDb);
      expect(dictDownloadMocks.loadWebAudioDb).toHaveBeenCalledTimes(2);
      expect(dictDownloadMocks.openStrokesDb).toHaveBeenCalledTimes(2);
    });
  });

  /** The reader resolves the open page again for every new handle. */
  describe("the extended DB on returning to the app", () => {
    const manifest = {
      version: 23,
      extended: { version: 4, sizeBytes: 1, url: "https://example.com/extended.db" },
    };

    async function mountWithExtended() {
      dictDownloadMocks.fetchManifest.mockResolvedValue(manifest);
      dictDownloadMocks.isDictFull.mockResolvedValue(true);
      dictDownloadMocks.isAudioReady.mockResolvedValue(true);
      extendedDbMocks.openExtendedDb.mockImplementation(async () => ({ name: "extended-db" }));
      const hook = renderHook(() => useDatabase(), { wrapper: createWrapper() });
      await waitFor(() => expect(hook.result.current.optionalDataSource.extended).toBe("local"));
      return hook;
    }

    it("keeps the handle while the installed file is current", async () => {
      extendedDownloadMocks.isExtendedReady.mockResolvedValue(true);
      const { result } = await mountWithExtended();
      const opened = result.current.extendedDb;

      act(() => result.current.triggerBackgroundDownloads());
      await waitFor(() => expect(result.current.optionalDataSource.extended).toBe("manifest"));

      expect(result.current.extendedDb).toBe(opened);
      expect(extendedDbMocks.openExtendedDb).toHaveBeenCalledOnce();
    });

    it("checks the files once, however many accounts ask", async () => {
      extendedDownloadMocks.isExtendedReady.mockResolvedValue(true);
      const { result } = await mountWithExtended();
      act(() => result.current.triggerBackgroundDownloads());
      await waitFor(() => expect(result.current.optionalDataSource.extended).toBe("manifest"));
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

      act(() => result.current.triggerBackgroundDownloads());
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(extendedDownloadMocks.isExtendedReady).toHaveBeenCalledOnce();

      // Coming back to the app is what tries again.
      const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
      act(() => void document.dispatchEvent(new Event("visibilitychange")));
      visible.mockRestore();
      await waitFor(() => expect(extendedDownloadMocks.isExtendedReady).toHaveBeenCalledTimes(2));
    });

    it("tries a failed download again when another window hands the databases back", async () => {
      extendedDownloadMocks.isExtendedReady.mockResolvedValue(false);
      extendedDownloadMocks.downloadExtendedDb.mockRejectedValueOnce(new Error("offline"));
      let offered = () => {};
      webLockMocks.onOffered = (take) => (offered = take);
      const { result } = await mountWithExtended();
      act(() => result.current.triggerBackgroundDownloads());
      await waitFor(() => expect(extendedDownloadMocks.downloadExtendedDb).toHaveBeenCalledOnce());
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

      // Both windows are in view, so the page is not told that it is shown again.
      act(() => webLockMocks.release());
      act(() => offered());
      act(() => result.current.triggerBackgroundDownloads());
      await waitFor(() =>
        expect(extendedDownloadMocks.downloadExtendedDb).toHaveBeenCalledTimes(2),
      );
    });

    it("opens a new handle when a new file was downloaded", async () => {
      extendedDownloadMocks.isExtendedReady.mockResolvedValue(false);
      const { result } = await mountWithExtended();
      const opened = result.current.extendedDb;

      act(() => result.current.triggerBackgroundDownloads());
      await waitFor(() => expect(result.current.optionalDataSource.extended).toBe("manifest"));

      expect(extendedDownloadMocks.downloadExtendedDb).toHaveBeenCalledOnce();
      expect(result.current.extendedDb).not.toBe(opened);
    });

    it("does not let a slow local open replace the file a download just opened", async () => {
      const downloaded = { name: "new-file" };
      let finishLocal: (() => void) | undefined;
      extendedDownloadMocks.isExtendedReady.mockResolvedValue(false);
      const { result } = await mountWithExtended();
      extendedDbMocks.openExtendedDb
        .mockImplementationOnce(
          () => new Promise((resolve) => (finishLocal = () => resolve({ name: "old-file" }))),
        )
        .mockResolvedValueOnce(downloaded);
      extendedDownloadMocks.downloadExtendedDb.mockImplementationOnce(async () => {
        await waitFor(() => expect(finishLocal).toBeDefined());
        extendedDownloadMocks.isExtendedReady.mockResolvedValue(true);
      });

      // Another tab takes the databases, and this one opens them again.
      act(() => webLockMocks.release());
      expect(result.current.extendedDb).toBeNull();
      const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
      act(() => void document.dispatchEvent(new Event("visibilitychange")));
      visible.mockRestore();
      await waitFor(() => expect(result.current.extendedDb).toBe(downloaded));

      await act(async () => finishLocal!());
      expect(result.current.extendedDb).toBe(downloaded);
    });

    it("opens the file once when a tab takes the databases back", async () => {
      extendedDownloadMocks.isExtendedReady.mockResolvedValue(true);
      const { result } = await mountWithExtended();
      const finishOpens: (() => void)[] = [];
      extendedDbMocks.openExtendedDb.mockClear();
      extendedDbMocks.openExtendedDb.mockImplementation(
        () => new Promise((resolve) => finishOpens.push(() => resolve({ name: "reopened" }))),
      );
      const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
      act(() => webLockMocks.release());
      act(() => void document.dispatchEvent(new Event("visibilitychange")));
      // Both the local install and the background check have asked for it by now.
      await waitFor(() => expect(finishOpens.length).toBeGreaterThan(0));
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(extendedDownloadMocks.hasInstalledExtendedDb).toHaveBeenCalledTimes(2);
      expect(extendedDownloadMocks.isExtendedReady).toHaveBeenCalled();

      await act(async () => finishOpens.forEach((finish) => finish()));
      visible.mockRestore();
      expect(result.current.extendedDb).toEqual({ name: "reopened" });
      expect(extendedDbMocks.openExtendedDb).toHaveBeenCalledOnce();
    });

    it("does not keep a handle that was closed while it was opening", async () => {
      extendedDownloadMocks.isExtendedReady.mockResolvedValue(true);
      const { result } = await mountWithExtended();
      const finishOpens: (() => void)[] = [];
      extendedDbMocks.openExtendedDb.mockImplementation(
        () => new Promise((resolve) => finishOpens.push(() => resolve({ name: "closed" }))),
      );
      const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
      act(() => webLockMocks.release());
      act(() => void document.dispatchEvent(new Event("visibilitychange")));
      await waitFor(() => expect(finishOpens).toHaveLength(1));

      act(() => webLockMocks.release());
      extendedDbMocks.openExtendedDb.mockImplementation(async () => ({ name: "extended-db" }));
      for (const finish of finishOpens) {
        await act(async () => finish());
        expect(result.current.extendedDb).not.toEqual({ name: "closed" });
      }

      act(() => void document.dispatchEvent(new Event("visibilitychange")));
      await waitFor(() => expect(result.current.extendedDb).toEqual({ name: "extended-db" }));
      visible.mockRestore();
    });
  });
});
