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
  setDictFull: vi.fn(),
  clearDictFull: vi.fn(),
  fetchManifest: vi.fn(),
  downloadDictionary: vi.fn(),
  downloadFullDictionary: vi.fn(),
  downloadAudio: vi.fn(),
  checkForUpdate: vi.fn(),
  getStoredDictVersion: vi.fn(),
  setLocalVersion: vi.fn(),
  determineUpdateAction: vi.fn(),
  loadWebDictDb: vi.fn(),
  loadWebAudioDb: vi.fn(),
  storeDbBytes: vi.fn(),
  isStrokesReady: vi.fn(),
  hasInstalledStrokesDb: vi.fn(),
  downloadStrokesDb: vi.fn(),
  setStrokesVersion: vi.fn(),
  openStrokesDb: vi.fn(),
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
  onOffered: (_take: () => void) => {},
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
vi.mock("./extended-download", () => extendedDownloadMocks);
vi.mock("./extended-db", () => extendedDbMocks);
vi.mock("./web-lock", async (importActual) => ({
  ...(await importActual<typeof import("./web-lock")>()),
  onReleaseRequested: (callback: () => void) => {
    webLockMocks.release = callback;
    return () => {};
  },
  onDatabaseOffered: (take: () => void) => {
    webLockMocks.onOffered(take);
    return () => {};
  },
}));
vi.mock("./dict-client-migrations", () => ({
  runClientDictMigrations: vi.fn(),
}));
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
    dictDownloadMocks.hasInstalledStrokesDb.mockResolvedValue(true);
    extendedDownloadMocks.hasInstalledExtendedDb.mockResolvedValue(true);
    dictDownloadMocks.openStrokesDb.mockResolvedValue(mockStrokesDb);
    extendedDbMocks.openExtendedDb.mockResolvedValue(mockExtendedDb);
  });

  it("opens locally installed optional DBs when manifest fetch fails", async () => {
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
    expect(dictDownloadMocks.hasInstalledAudioDb).toHaveBeenCalledOnce();
    expect(dictDownloadMocks.hasInstalledStrokesDb).toHaveBeenCalledOnce();
    expect(extendedDownloadMocks.hasInstalledExtendedDb).toHaveBeenCalledOnce();
  });

  it("goes on with the first start on native when the app becomes active meanwhile", async () => {
    platform.OS = "ios";
    try {
      const db = { name: "native" } as unknown as SQLite.SQLiteDatabase;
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
    const returnToTab = () =>
      act(async () => void document.dispatchEvent(new Event("visibilitychange")));

    beforeEach(() => {
      finishOpens.length = 0;
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
      dictDownloadMocks.loadWebDictDb.mockImplementation(
        () => new Promise((resolve) => finishOpens.push(() => resolve({ ...mockOpenDictDb }))),
      );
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

    it("is opened once however many inits are waiting for the manifest", async () => {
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

    it("shows no error for optional data that failed because another window took it", async () => {
      let fail = () => {};
      dictDownloadMocks.hasInstalledAudioDb.mockImplementationOnce(
        () => new Promise((_, reject) => (fail = () => reject(new Error("read failed")))),
      );
      const { result } = await mountOpening();
      await act(async () => finishOpens[0]());
      await waitFor(() => expect(dictDownloadMocks.hasInstalledAudioDb).toHaveBeenCalledOnce());
      act(() => webLockMocks.release());
      dictDownloadMocks.fetchManifest.mockImplementation(() => new Promise(() => {}));
      await returnToTab();
      await act(async () => fail());
      expect(result.current.downloadStatus.state).not.toBe("error");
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
