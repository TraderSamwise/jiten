/**
 * @vitest-environment jsdom
 *
 * The downloaded files as the app replaces, opens and deletes them: the real provider and
 * settings screen on real files on a phone, and on a modelled IndexedDB in a browser.
 */
import Module from "node:module";
import * as fs from "fs";
import { tmpdir } from "os";
import * as path from "path";
import React from "react";
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Props = Record<string, any>;
vi.mock("react-native", async () => {
  const React = await import("react");
  const mocked = await vi.importActual<Props>("./__mocks__/react-native");
  const box = ({ children }: Props) => React.createElement("div", null, children);
  const nothing = () => null;
  return {
    ...mocked,
    View: box,
    ScrollView: box,
    Pressable: box,
    Text: box,
    Switch: nothing,
    ActivityIndicator: nothing,
    useWindowDimensions: () => ({ width: 400, height: 800 }),
  };
});

vi.mock("expo-file-system/legacy");
vi.mock("expo-sqlite");
vi.mock("@/lib/native-guard", () => ({ isNativeModuleAvailable: () => true }));
vi.mock("@/lib/confirm", () => ({
  confirm: async () => true,
  alert: (title: string, message: string) => void device.alerts.push(`${title}: ${message}`),
}));
const announce = vi.hoisted(() => vi.fn());
vi.mock("@/lib/announce", () => ({ announce }));
const captureException = vi.hoisted(() => vi.fn());
vi.mock("@/lib/sentry", () => ({ captureException }));
vi.mock("expo-updates", () => ({
  async reloadAsync() {
    device.reloads++;
    await (await import("./new-start")).startAnew();
  },
}));

// `require` does not go through the mocks above.
const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
const load = loader._load;
loader._load = (request, ...rest) => {
  if (request === "expo-sqlite") return sqlite;
  if (request === "expo-network")
    return {
      NetworkStateType: { WIFI: "WIFI" },
      getNetworkStateAsync: async () => {
        await device.askedForNetwork;
        return { type: device.onWifi ? "WIFI" : "CELLULAR" };
      },
    };
  return load(request, ...rest);
};

vi.mock("@/components/ErrorScreen", async () => {
  const React = await import("react");
  const button = ({ label, onPress }: Props) =>
    React.createElement("button", { onClick: onPress }, label);
  return {
    checkForUpdates() {},
    ErrorScreen: ({ title, primaryAction, secondaryAction }: Props) =>
      React.createElement(
        "div",
        null,
        title,
        button(primaryAction),
        secondaryAction && button(secondaryAction),
      ),
  };
});
vi.mock("@/components/DbRecoveryScreen", () => ({ DbRecoveryScreen: () => "Database Error" }));
vi.mock("expo-document-picker", () => ({}));
vi.mock("expo-router", () => ({ useRouter: () => ({}) }));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({}),
  useUser: () => ({}),
  useAccountDeletion: () => undefined,
  useIsSignedOut: () => false,
}));
vi.mock("@/lib/version", () => ({ getVersionString: () => "", getVersionCode: () => "" }));
vi.mock("@/db/sync-provider", () => ({ useSync: () => ({}) }));
vi.mock("@/db/user-provider", () => ({ useUserDb: () => null }));
vi.mock("@/lib/data-backup", () => ({}));
vi.mock("@/lib/file-transfer", () => ({}));
vi.mock("@/stores/settings", async () => {
  const { atom } = await import("jotai");
  const names = [
    "theme",
    "showRomaji",
    "showPitchAccent",
    "showPitchAccentType",
    "dayResetHour",
    "dismissedDictUpdate",
  ];
  return Object.fromEntries(names.map((name) => [`${name}Atom`, atom(0)]));
});
for (const name of [
  "DeleteAccountModal",
  "DeleteDataModal",
  "HardSyncModal",
  "PitchAccent",
  "ProgressBar",
])
  vi.doMock(`@/components/${name}`, () => ({ [name]: () => null }));
vi.mock("@/components/AiConsent", () => ({ AiSettingsCard: () => null }));
vi.mock("@/components/ui/text", async () => ({ Text: (await import("react-native")).Text }));
vi.mock("@/lib/icons", () => ({ X: () => null }));
vi.mock("@/components/ui/separator", () => ({ Separator: () => null }));
vi.mock("@/components/ui/card", async () => {
  const { View } = await import("react-native");
  return { Card: View, CardTitle: View, CardDescription: View };
});
vi.mock("@/components/ui/button", async () => {
  const React = await import("react");
  return {
    Button: ({ label, onPress }: Props) =>
      React.createElement("button", { onClick: onPress }, label),
  };
});

import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState, Platform } from "react-native";
import { DICT_BASE_VERSION, DICT_VERSION } from "@/db/dict-version";
import { DictDownloadGate } from "@/components/DictDownloadGate";
import {
  deleteDownloadedData,
  downloadCourseDb,
  downloadDictionary,
  downloadExtendedDb,
  downloadStrokesDb,
  fetchManifest,
  getStoredDictVersion,
  hasInstalledCourseDb,
  removeCourseDb,
  setCourseVersion,
  loadWebDictDb,
  sizeOfRest,
  sizeOfUpdate,
} from "@/db/dict-download";
import { forgetDamagedArrivals } from "@/db/damaged-downloads";
import { isFirstDownloadRunning } from "@/db/first-download";
import { DatabaseProvider, useDatabase } from "@/db/provider";
import { DictUpdateOffer } from "@/components/DictUpdateOffer";
import { GlobalErrorHandler } from "@/components/GlobalErrorHandler";
import { useFlagsStore } from "@/stores/flags";
import { device, fileSystem, sqlite } from "./native-files";

const app = AppState as unknown as { _simulateChange: (state: string) => void };
const storage = AsyncStorage as unknown as Props;
/** A database whose only content is `label`, in WAL mode as the published ones are. */
function databaseBytes(label: string, version?: number): Buffer {
  const file = path.join(device.root, "build.db");
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE word (label TEXT); INSERT INTO word VALUES ('${label}');
    CREATE TABLE dict_meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE kanji_characters (literal TEXT, heisig_lesson INTEGER, heisig_index INTEGER, stroke_count INTEGER, jlpt_level INTEGER);
    CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER, jlpt_level INTEGER);
    INSERT INTO entries VALUES (7, 1, 5);
    CREATE VIEW kanji AS SELECT 7 entry_id, 0 common;
    CREATE VIEW kana AS SELECT 7 entry_id, 1 common;
    CREATE TABLE frames (literal TEXT, number INTEGER, keyword TEXT, lesson INTEGER);
    INSERT INTO frames VALUES ('一', 1, '${label}', 1)`);
  if (version) db.prepare("INSERT INTO dict_meta VALUES ('version', ?)").run(String(version));
  db.close();
  const bytes = fs.readFileSync(file);
  fs.rmSync(file);
  return bytes;
}

/** As whole as the header says, and opens, but what is in a table is lost, or what tables there are. */
function damagedBytes(what: "table" | "schema" = "table"): Buffer {
  const bytes = databaseBytes("damaged");
  if (what === "schema") {
    const at = bytes.indexOf("CREATE TABLE word");
    return bytes.fill("?", at, at + 12);
  }
  const pageSize = bytes.readUInt16BE(16);
  return bytes.fill(0xff, pageSize, 2 * pageSize);
}

const FILES = {
  mini: "dictionary-mini.db",
  full: "dictionary.db",
  audio: "dictionary-audio.db",
  strokes: "dictionary-strokes.db",
  extended: "dictionary-extended.db",
  course: "dictionary-course.db",
};
const PUBLISHED = {
  version: DICT_VERSION,
  audioVersion: DICT_VERSION as number | undefined,
  audio: 1,
  strokes: 1,
  extended: 1,
  course: 1,
};
const manifest = { ...PUBLISHED };
const setStored = (entries: Record<string, string | number>) =>
  Promise.all(Object.entries(entries).map(([key, v]) => AsyncStorage.setItem(key, String(v))));
const shown = { current: null as unknown as ReturnType<typeof useDatabase> };
/** What each open database says it is. */
async function labels() {
  const { dictDb, audioDb, strokesDb, extendedDb } = shown.current;
  const read = async (db: typeof dictDb) =>
    db && (await db.getFirstAsync<{ label: string }>("SELECT label FROM word"))!.label;
  return {
    dict: await read(dictDb),
    audio: await read(audioDb),
    strokes: await read(strokesDb),
    extended: await read(extendedDb),
  };
}

function Probe({ children }: { children?: React.ReactNode }) {
  shown.current = useDatabase();
  return children;
}
const start = (children?: React.ReactNode) =>
  render(
    <DatabaseProvider>
      <Probe>{children}</Probe>
    </DatabaseProvider>,
  );
/** The app with a dictionary that is damaged, and a page that asks it for a word. */
async function askDamaged() {
  vi.stubGlobal("ErrorUtils", { setGlobalHandler() {} });
  render(
    <GlobalErrorHandler>
      <DatabaseProvider>
        <Probe>the page</Probe>
      </DatabaseProvider>
    </GlobalErrorHandler>,
  );
  const ask = async () => {
    await waitFor(() => expect(shown.current.dictDb).not.toBeNull());
    await act(() => shown.current.dictDb!.getAllAsync("SELECT label FROM word").catch(() => {}));
  };
  await ask();
  return ask;
}
/** A while, and until the browser's database has had nothing to do for some turns. */
const settle = () =>
  act(async () => {
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    await pause(60);
    for (let idle = 0; idle < 5; idle++) {
      await pause(0);
      if (ModelIndexedDb.underWay.size > 0) idle = -1;
    }
  });
const jobs = () =>
  Object.fromEntries(shown.current.backgroundStatus.map(({ key, state }) => [key, state]));

// A busy machine can take longer than the usual second to fetch and store a file.
configure({ asyncUtilTimeout: 10_000 });

const os = Platform.OS;
beforeEach(async () => {
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
  captureException.mockClear();
  Object.assign(device, { onWifi: true, downloads: [], undeletable: "", open: [], alerts: [] });
  device.free = Infinity;
  device.askedForNetwork = Promise.resolve();
  device.whileDownloading = async () => {};
  device.root = fs.mkdtempSync(path.join(tmpdir(), "dictionary-files-"));
  device.reloads = 0;
  device.refusals = [];
  device.served = Object.fromEntries(
    Object.entries(FILES).map(([key, file]) => [file, databaseBytes(`new ${key}`)]),
  );
  Object.assign(manifest, PUBLISHED);
  useFlagsStore.setState({ account: [] });
  storage._clear();
  await forgetDamagedArrivals();
  vi.stubGlobal("fetch", async (url: string) => {
    const file = path.basename(url);
    if (file !== "dict-manifest.json") {
      device.downloads.push(file);
      const status = device.refusals.shift();
      if (status) return new Response("Too many requests", { status });
      const bytes = new Uint8Array(device.served[file]);
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.subarray(0, 5000));
          controller.enqueue(bytes.subarray(5000));
          controller.close();
        },
      });
      return new Response(body);
    }
    const { version, audioVersion, audio, strokes, extended, course } = manifest;
    return Response.json({
      version,
      sizeBytes: 1,
      audioVersion,
      audioSizeBytes: audio,
      strokes: { version: strokes, sizeBytes: 1 },
      extended: { version: extended, sizeBytes: 1 },
      course: course ? { version: course, sizeBytes: 1 } : undefined,
    });
  });
});
afterEach(() => {
  cleanup();
  Platform.OS = os;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const { raw } of device.open) raw.close();
  fs.rmSync(device.root, { recursive: true, force: true });
});

const INSTALLED = {
  "dict-db-version": DICT_VERSION,
  "dict-db-format": DICT_VERSION,
  "dict-db-full": "true",
  "audio-db-version": DICT_VERSION,
  "strokes-db-version": 1,
  "ext-db-version": 1,
};

const SILENT = () => new Promise<never>(() => {});
const ENDLESS = async () => ({ ok: true, json: SILENT }) as unknown as Response;
const THE_APP = <b>the app</b>;

/**
 * The course follows its flag. The other files are installed. `comeBack` leaves the app and
 * returns to it, `hold` keeps the downloads of a file until they are released, and `stored`
 * says whether anything of its file is on the device.
 */
function followsTheFlag(device_: {
  comeBack: () => Promise<void>;
  hold: (file: string) => () => void;
  stored: () => boolean;
}) {
  const { comeBack, hold, stored } = device_;
  const setFlag = (isOn: boolean) =>
    act(async () => useFlagsStore.setState({ account: isOn ? ["rtk"] : [] }));
  /** The keyword that the shown course has, or null without one. */
  const course = () => shown.current.course?.frames.get("一")?.keyword ?? null;
  const downloads = () => device.downloads.filter((file) => file === FILES.course).length;
  const begin = async () => {
    start();
    await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
    act(() => shown.current.triggerBackgroundDownloads());
    await settle();
  };
  const isHere = () => waitFor(() => expect(course()).toBe("new course"));
  /**
   * The course is the first of a run, and the extended data the last. A run that is left goes on
   * in the next test, where nothing is installed, and downloads what that one counts.
   */
  const runHasEnded = async () => {
    await waitFor(() => expect(shown.current.optionalDataSource.extended).toBe("manifest"));
    await settle();
  };

  it("comes with the flag, without a restart, and goes with it", async () => {
    await begin();
    expect([course(), downloads(), stored(), jobs().course]).toEqual([null, 0, false, undefined]);
    await setFlag(true);
    await isHere();
    expect(await hasInstalledCourseDb()).toBe(true);
    for (let i = 0; i < 3; i++) await comeBack();
    expect(downloads()).toBe(1);

    act(() => useFlagsStore.setState({ account: [] }));
    expect(course()).toBeNull();
    await waitFor(() => expect(stored()).toBe(false));
    expect(await hasInstalledCourseDb()).toBe(false);
    expect(jobs().course).toBeUndefined();
    await setFlag(true);
    await isHere();
    expect(downloads()).toBe(2);
  });

  it("does not take a download that broke off for the course", async () => {
    const whole = device.served[FILES.course];
    device.served[FILES.course] = whole.subarray(0, whole.length - 1);
    await setFlag(true);
    await begin();
    await waitFor(() => expect(jobs().course).toBe("error"));
    expect([course(), stored(), downloads()]).toEqual([null, false, 1]);
    await runHasEnded();
    // Once for each return, and not in between.
    await comeBack();
    await settle();
    expect([course(), downloads()]).toEqual([null, 2]);
    device.served[FILES.course] = whole;
    await comeBack();
    await isHere();
    expect(device.alerts).toEqual([]);
  });

  it("does not keep it if the flag goes during the download", async () => {
    await setFlag(true);
    const release = hold(FILES.course);
    await begin();
    await waitFor(() => expect(downloads()).toBe(1));
    await setFlag(false);
    expect(course()).toBeNull();
    await act(async () => release());
    await settle();
    await waitFor(() => expect(stored()).toBe(false));
    expect([course(), await hasInstalledCourseDb()]).toEqual([null, false]);
    await comeBack();
    expect(downloads()).toBe(1);
  });

  it("goes by the account that is there when the download ends", async () => {
    await setFlag(true);
    const release = hold(FILES.course);
    await begin();
    await waitFor(() => expect(downloads()).toBe(1));
    // Signed out, and then another account that has the course.
    await setFlag(false);
    await setFlag(true);
    await act(async () => release());
    await isHere();
    await runHasEnded();
    expect([downloads(), await hasInstalledCourseDb()]).toEqual([1, true]);
  });

  it("goes on with the installed one until a newer one is there", async () => {
    await downloadCourseDb(FILES.course, 1);
    await setCourseVersion(1);
    manifest.course = 2;
    device.served[FILES.course] = databaseBytes("newer course");
    await setFlag(true);
    const release = hold(FILES.course);
    start();
    await waitFor(() => expect(course()).toBe("new course"));
    act(() => shown.current.triggerBackgroundDownloads());
    await waitFor(() => expect(downloads()).toBe(2));
    expect(course()).toBe("new course");
    await act(async () => release());
    await waitFor(() => expect(course()).toBe("newer course"));
    await comeBack();
    expect(downloads()).toBe(2);
  });

  it("opens the installed one without a connection, and says if there is none", async () => {
    const real = fetch;
    vi.stubGlobal("fetch", async () => Response.error());
    await setFlag(true);
    start();
    await waitFor(() => expect(jobs().course).toBe("error"));
    act(() => shown.current.triggerBackgroundDownloads());
    vi.stubGlobal("fetch", real);
    act(() => shown.current.retryBackgroundDownloads());
    await isHere();
    await runHasEnded();
    cleanup();

    vi.stubGlobal("fetch", async () => Response.error());
    start();
    await isHere();
    await waitFor(() => expect(jobs().course).toBe("ready"));
  });

  it("says so if none is published yet, and takes it once it is", async () => {
    manifest.course = 0;
    await setFlag(true);
    await begin();
    await waitFor(() => expect(jobs().course).toBe("error"));
    await runHasEnded();
    cleanup();
    manifest.course = 1;
    await begin();
    await isHere();
    await runHasEnded();
  });

  it("comes beside a download under way, also when it is tried again", async () => {
    await AsyncStorage.multiRemove(["audio-db-version", "ext-db-version"]);
    const release = hold(FILES.audio);
    const whole = device.served[FILES.course];
    device.served[FILES.course] = whole.subarray(0, whole.length - 1);
    start();
    await waitFor(() => expect(shown.current.dictDb).not.toBeNull());
    act(() => shown.current.triggerBackgroundDownloads());
    await waitFor(() => expect(device.downloads).toEqual([FILES.audio]));
    await setFlag(true);
    await waitFor(() => expect(jobs().course).toBe("error"));
    device.served[FILES.course] = whole;
    act(() => shown.current.retryBackgroundDownloads());
    await isHere();
    expect(jobs()).toMatchObject({ course: "ready", audio: "downloading" });
    await act(async () => release());
    await waitFor(() => expect(jobs().extended).toBe("ready"));
    expect(device.downloads).toEqual([FILES.audio, FILES.course, FILES.course, FILES.extended]);
  });

  it("stays the same object, as an open lesson would start over with another", async () => {
    await AsyncStorage.multiRemove(["audio-db-version", "ext-db-version"]);
    await setFlag(true);
    const seen = new Set<unknown>();
    start();
    await waitFor(() => expect(shown.current.dictDb).not.toBeNull());
    act(() => shown.current.triggerBackgroundDownloads());
    await isHere();
    seen.add(shown.current.course);
    await waitFor(() => expect(jobs().extended).toBe("ready"));
    seen.add(shown.current.course);
    for (let i = 0; i < 3; i++) {
      await comeBack();
      seen.add(shown.current.course);
    }
    expect(seen.size).toBe(1);
  });

  it("does not hold up the others if it cannot be deleted", async () => {
    await downloadCourseDb(FILES.course, 1);
    await AsyncStorage.removeItem("strokes-db-version");
    const remove = vi.spyOn(AsyncStorage, "removeItem").mockReturnValue(new Promise(() => {}));
    await begin();
    await waitFor(() => expect(jobs().strokes).toBe("ready"));
    expect(remove).toHaveBeenCalledWith("course-db-version");
  });

  it("deletes one that was left behind by a start that broke off", async () => {
    await downloadCourseDb(FILES.course, 1);
    expect(stored()).toBe(true);
    start();
    await waitFor(() => expect(stored()).toBe(false));
  });

  it("gets it back if another window has taken it away, and does not fight over it", async () => {
    await setFlag(true);
    await begin();
    await isHere();
    // There the flag was off until it, too, was asked again.
    await removeCourseDb();
    expect(course()).toBe("new course");
    await comeBack();
    await waitFor(() => expect(stored()).toBe(true));
    // Both may also store it, in any order.
    await Promise.all([downloadCourseDb(FILES.course, 1), comeBack()]);
    await setCourseVersion(1);
    for (let i = 0; i < 3; i++) await comeBack();
    expect([course(), downloads()]).toEqual(["new course", 3]);
  });
}

/** The dictionary is installed, as `label`, and full. `comeBack` leaves the app and returns to it. */
function opensWithoutTheNetwork(
  label: string,
  comeBack: () => Promise<void>,
  failNextOpen: () => void,
) {
  const startApp = () => start(<DictDownloadGate>{THE_APP}</DictDownloadGate>);
  const isShown = () => screen.queryByText("the app") !== null;

  it.each([
    ["the network never answers", SILENT],
    ["the answer never ends", ENDLESS],
  ])("opens the dictionary though %s", async (_, answer) => {
    vi.stubGlobal("fetch", answer);
    startApp();
    await waitFor(async () => expect((await labels()).dict).toBe(label));
    expect(isShown()).toBe(true);
    await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
  });

  it("downloads in the background by a list that comes late", async () => {
    const real = fetch;
    await AsyncStorage.removeItem("strokes-db-version");
    let answer = () => {};
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith(".json")) await new Promise<void>((resolve) => (answer = resolve));
      return real(url);
    });
    startApp();
    await waitFor(() => expect(shown.current.dictDb).not.toBeNull());
    act(() => shown.current.triggerBackgroundDownloads());
    await settle();
    expect(device.downloads).toEqual([]);
    await act(async () => answer());
    await waitFor(() => expect(jobs().strokes).toBe("ready"));
    expect((await labels()).strokes).toBe("new strokes");
  });

  it("asks again for the list on the return to the app if it did not come", async () => {
    const real = fetch;
    vi.stubGlobal("fetch", async () => Response.error());
    await AsyncStorage.removeItem("strokes-db-version");
    startApp();
    await waitFor(() => expect(shown.current.dictDb).not.toBeNull());
    act(() => shown.current.triggerBackgroundDownloads());
    await settle();
    vi.stubGlobal("fetch", real);
    await comeBack();
    await waitFor(() => expect(jobs().strokes).toBe("ready"));
  });

  it("offers an update beside the app, and keeps the old one if it fails", async () => {
    manifest.version = DICT_VERSION + 1;
    const whole = device.served[FILES.full];
    device.served[FILES.full] = whole.subarray(0, whole.length - 1);
    startApp();
    await waitFor(() =>
      expect(shown.current.downloadStatus).toMatchObject({
        state: "needs-download",
        update: { version: DICT_VERSION + 1 },
      }),
    );
    expect(isShown()).toBe(true);
    expect((await labels()).dict).toBe(label);

    announce.mockClear();
    await act(() => shown.current.startDownload());
    expect(shown.current.downloadStatus).toMatchObject({
      state: "error",
      update: { version: DICT_VERSION + 1 },
    });
    expect(announce.mock.calls).toEqual([["The dictionary was not updated."]]);
    expect(isShown()).toBe(true);
    expect((await labels()).dict).toBe(label);
    expect(await getStoredDictVersion()).toBe(DICT_VERSION);

    // The next start still has it.
    cleanup();
    startApp();
    await waitFor(async () => expect((await labels()).dict).toBe(label));

    device.served[FILES.full] = whole;
    await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
    await act(() => shown.current.startDownload());
    expect((await labels()).dict).toBe("new full");
    expect(isShown()).toBe(true);
    expect(shown.current.downloadStatus.state).toBe("ready");
    expect(await getStoredDictVersion()).toBe(DICT_VERSION + 1);
  });

  it("downloads the full dictionary and newer audio of an update only with the update", async () => {
    Object.assign(manifest, { version: DICT_VERSION + 1, audioVersion: DICT_VERSION + 1 });
    startApp();
    act(() => shown.current.triggerBackgroundDownloads());
    await waitFor(() => expect(jobs().extended).toBe("ready"));
    await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
    expect(device.downloads).toEqual([]);

    await act(() => shown.current.startDownload());
    await waitFor(async () => expect((await labels()).dict).toBe("new full"));
    await waitFor(async () => expect((await labels()).audio).toBe("new audio"));
    expect(shown.current.downloadStatus.state).toBe("ready");
    await settle();
  });

  it.each([
    ["23, as it was published", "audio-db-version", 23, 23],
    ["23, and the manifest names no version of it", "audio-db-version", 23, undefined],
    ["the dictionary's, by a build before it had its own", "audio-db-version", 28, 23],
    ["25, by one of the first builds", "dict-audio-version", 25, 23],
  ])("leaves the audio stored as %s, in an update", async (_, key, version, audioVersion) => {
    await AsyncStorage.removeItem("audio-db-version");
    await setStored({ [key]: version });
    Object.assign(manifest, { version: DICT_VERSION + 1, audioVersion });
    startApp();
    act(() => shown.current.triggerBackgroundDownloads());
    await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
    await act(() => shown.current.startDownload());
    await waitFor(async () => expect((await labels()).dict).toBe("new full"));
    await waitFor(() => expect(jobs().extended).toBe("ready"));
    await settle();
    expect(device.downloads).not.toContain(FILES.audio);
    expect((await labels()).audio).toBe("old audio");
  });

  it("takes an update with the full dictionary, if that was still to come", async () => {
    await AsyncStorage.removeItem("dict-db-full");
    manifest.version = DICT_VERSION + 1;
    startApp();
    act(() => shown.current.triggerBackgroundDownloads());
    await waitFor(async () => expect((await labels()).dict).toBe("new full"));
    await waitFor(() => expect(shown.current.downloadStatus.state).toBe("ready"));
    expect(await getStoredDictVersion()).toBe(DICT_VERSION + 1);
    expect(device.downloads).not.toContain(FILES.mini);
    // The rest would go on into the next test, and store its version there.
    await waitFor(() => expect(jobs().extended).toBe("ready"));
    await settle();
  });

  describe("with a dictionary older than this version of the app wants", () => {
    const OLD = DICT_BASE_VERSION - 1;
    const offline = () =>
      vi.stubGlobal("fetch", async () => {
        throw new TypeError("Network request failed");
      });
    const startOld = () => {
      start(
        <DictDownloadGate>
          {THE_APP}
          <DictUpdateOffer isDismissible />
        </DictDownloadGate>,
      );
      return waitFor(() => expect(isShown()).toBe(true));
    };
    const goesOn = async () => {
      expect([isShown(), (await labels()).dict]).toEqual([true, label]);
      screen.getByText(/needs a newer dictionary .* lists, books and progress are not affected/);
    };
    beforeEach(async () => {
      await setStored({ "dict-db-version": OLD });
      if (Platform.OS === "web") return;
      for (const file of ["dictionary.db", "dictionary-full.db"]) {
        const raw = new Database(path.join(device.root, "SQLite", file));
        raw.exec(`INSERT INTO dict_meta VALUES ('version', '${OLD}')`);
        raw.close();
      }
    });

    it("goes on with it without a connection, at each start, and says so", async () => {
      offline();
      for (let starts = 0; starts < 2; starts++) {
        await startOld();
        await goesOn();
        await comeBack();
        await goesOn();
        cleanup();
      }
      expect(await getStoredDictVersion()).toBe(OLD);
    });

    it("keeps it if the download breaks off, and takes the new one once that is whole", async () => {
      const whole = device.served[FILES.full];
      device.served[FILES.full] = whole.subarray(0, whole.length - 1);
      await startOld();
      fireEvent.click(await screen.findByText(/^Update/));
      await screen.findByText(/^The dictionary was not updated/);
      expect([isShown(), (await labels()).dict]).toEqual([true, label]);
      expect(await getStoredDictVersion()).toBe(OLD);
      const online = fetch;
      offline();
      cleanup();
      await startOld();
      await goesOn();

      vi.stubGlobal("fetch", online);
      device.served[FILES.full] = whole;
      await comeBack();
      fireEvent.click(await screen.findByText(/^Update/));
      await waitFor(async () => expect((await labels()).dict).toBe("new full"));
      await waitFor(() => expect(shown.current.downloadStatus.state).toBe("ready"));
      expect([isShown(), shown.current.isDictOutdated]).toEqual([true, false]);
      expect(screen.queryByText(/newer dictionary/)).toBeNull();
      expect(await getStoredDictVersion()).toBe(DICT_VERSION);
    });
  });

  it("says that an update opens at the next start if it does not open now", async () => {
    device.onWifi = false;
    manifest.version = DICT_VERSION + 1;
    startApp();
    await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
    expect((await labels()).dict).toBe(label);
    failNextOpen();
    await act(() => shown.current.startDownload());
    expect(shown.current.downloadStatus).toEqual({ state: "ready", opensAtNextStart: true });
    expect((await labels()).dict).toBe(label);
    cleanup();
    startApp();
    await waitFor(async () => expect((await labels()).dict).toBe("new full"));
    await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
  });

  const fakeTimers = () =>
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });

  it("asks for a file again that is refused, but not twice at once", async () => {
    await AsyncStorage.removeItem("strokes-db-version");
    device.refusals = [429, 403];
    fakeTimers();
    try {
      startApp();
      act(() => shown.current.triggerBackgroundDownloads());
      await waitFor(() => expect(device.downloads).toHaveLength(1));
      await comeBack();
      expect(device.downloads).toHaveLength(1);
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      await waitFor(() => expect(jobs().strokes).toBe("ready"));
    } finally {
      vi.useRealTimers();
    }
    expect(device.downloads).toEqual(Array(3).fill(FILES.strokes));
    expect((await labels()).strokes).toBe("new strokes");
  });

  describe("on a first start", () => {
    beforeEach(() => AsyncStorage.removeItem("dict-db-version"));
    afterEach(() => void vi.useRealTimers());

    /** Refuses the list so many times. Tells how often it was asked for. */
    function refuseTheList(times: number) {
      const real = fetch;
      const asked = vi.fn();
      vi.stubGlobal("fetch", async (url: string) => {
        if (!url.endsWith(".json")) return real(url);
        asked();
        return asked.mock.calls.length > times
          ? real(url)
          : new Response("You have triggered a rate limit", { status: 429 });
      });
      return asked;
    }

    it("asks again for a list that is refused", async () => {
      fakeTimers();
      const asked = refuseTheList(2);
      startApp();
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
      expect(asked).toHaveBeenCalledTimes(3);
    });

    it("says why there is no list after the third time, and asks on Retry", async () => {
      fakeTimers();
      const asked = refuseTheList(3);
      startApp();
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      await screen.findByText(/^The dictionary server has too much to do just now/);
      expect(asked).toHaveBeenCalledTimes(3);
      fireEvent.click(screen.getByText("Retry"));
      await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
    });

    it("says why there is no dictionary after the third time, and has it on Retry", async () => {
      startApp();
      await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
      device.refusals = [429, 503, 403];
      fakeTimers();
      act(() => void shown.current.startDownload());
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      await screen.findByText(/^The dictionary server has too much to do just now/);
      expect(device.downloads).toEqual(Array(3).fill(FILES.mini));
      // As "Retry" does. It was asked for already.
      await act(() => shown.current.retryManifest());
      expect((await labels()).dict).toBe("new mini");
      await settle();
    });

    it("says in plain words that there is no connection", async () => {
      const real = fetch;
      vi.stubGlobal("fetch", async () => {
        throw new TypeError("Network request failed");
      });
      startApp();
      await screen.findByText(
        "Jiten could not reach its dictionary server. Check your connection, then tap Retry.",
      );
      expect(document.body.textContent).not.toMatch(/http|Network request/);
      vi.stubGlobal("fetch", real);
      fireEvent.click(screen.getByText("Retry"));
      await screen.findByText(/^Download Dictionary/);
    });

    it("says in plain words that the download broke off, and begins it again", async () => {
      const real = fetch;
      const lost = async () => {
        throw new Error("unexpected end of stream");
      };
      startApp();
      await screen.findByText(/^Download Dictionary/);
      device.whileDownloading = lost;
      vi.stubGlobal("fetch", (url: string) => (url.endsWith(".json") ? real(url) : lost()));
      fireEvent.click(screen.getByText(/^Download Dictionary/));
      await screen.findByText("The download broke off. Check your connection, then try again.");
      // All that is left of the reason.
      expect(console.warn).toHaveBeenCalledWith(
        "[DB] A download broke off:",
        expect.objectContaining({ message: "unexpected end of stream" }),
      );
      device.whileDownloading = async () => {};
      vi.stubGlobal("fetch", real);
      fireEvent.click(screen.getByText("Retry"));
      await waitFor(() => expect(isShown()).toBe(true));
      await settle();
    });

    it("says so if nothing more arrives", async () => {
      startApp();
      await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
      const real = fetch;
      let arrive = () => {};
      const wait = () => new Promise<void>((resolve) => (arrive = resolve));
      device.whileDownloading = wait;
      vi.stubGlobal("fetch", async (url: string) => {
        await wait();
        return real(url);
      });
      fakeTimers();
      act(() => void shown.current.startDownload());
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(screen.queryByText(/^Nothing has arrived/)).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(6_000));
      screen.getByText(/^Nothing has arrived for a while/);
      device.whileDownloading = async () => {};
      vi.stubGlobal("fetch", real);
      await act(async () => arrive());
      await waitFor(() => expect(isShown()).toBe(true));
      await settle();
    });

    it.each([
      ["the network never answers", SILENT],
      ["the answer never ends", ENDLESS],
    ])("ends in an error if %s, and goes on from it", async (_, answer) => {
      const real = fetch;
      fakeTimers();
      vi.stubGlobal("fetch", answer);
      startApp();
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(shown.current.downloadStatus.state).toBe("error");
      vi.stubGlobal("fetch", real);
      fireEvent.click(screen.getByText("Retry"));
      await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
    });

    it("keeps the download on offer when an earlier request runs out of time", async () => {
      const real = fetch;
      fakeTimers();
      vi.stubGlobal("fetch", SILENT);
      startApp();
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      vi.stubGlobal("fetch", real);
      await comeBack();
      await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(shown.current.downloadStatus.state).toBe("needs-download");
    });

    it("goes on with the download when the user comes back, and asks for it once", async () => {
      startApp();
      await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
      const real = fetch;
      let list = () => {};
      let arrive = () => {};
      const wait = () => new Promise<void>((resolve) => (arrive = resolve));
      device.whileDownloading = wait;
      vi.stubGlobal("fetch", async (url: string) => {
        if (url.endsWith(".json")) await new Promise<void>((resolve) => (list = resolve));
        else await wait();
        return real(url);
      });
      // Its request for the list is answered only once the download has begun.
      await comeBack();
      const { startDownload } = shown.current;
      act(() => {
        startDownload();
        startDownload();
      });
      await settle();
      await act(async () => list());
      await comeBack();
      expect(shown.current.downloadStatus.state).toBe("downloading");
      device.whileDownloading = async () => {};
      vi.stubGlobal("fetch", real);
      await act(async () => arrive());
      await waitFor(() => expect(isShown()).toBe(true));
      // The rest would go on into the next test, and store the full dictionary there.
      await waitFor(() => expect(shown.current.optionalDataSource.extended).toBe("manifest"));
      expect(device.downloads.filter((file) => file === FILES.mini)).toHaveLength(1);
    });
  });
}

describe.each(["ios", "android"] as const)("on %s", (platform) => {
  const sqliteDir = () => path.join(device.root, "SQLite");

  beforeEach(async () => {
    Platform.OS = platform;
    fs.mkdirSync(sqliteDir());
    const old = { ...FILES, mini: "dictionary.db", full: "dictionary-full.db" };
    // Only a test with its flag has the course.
    for (const [key, file] of Object.entries(old).filter(([key]) => key !== "course"))
      fs.writeFileSync(path.join(sqliteDir(), file), databaseBytes(`old ${key}`));
    await setStored(INSTALLED);
  });

  it("downloads several files at the same moment", async () => {
    const files = [FILES.course, FILES.strokes, FILES.extended];
    await Promise.all([
      downloadCourseDb(FILES.course, 1),
      downloadStrokesDb(FILES.strokes, 1),
      downloadExtendedDb(FILES.extended, 1),
    ]);
    for (const file of files)
      expect(fs.readFileSync(path.join(sqliteDir(), file))).toEqual(device.served[file]);
  });

  it("opens the installed files after a dictionary update on mobile data", async () => {
    device.onWifi = false;
    manifest.version = DICT_VERSION + 1;
    start();
    await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
    act(() => shown.current.triggerBackgroundDownloads());
    await act(() => shown.current.startDownload());
    await settle();
    expect(await labels()).toEqual({
      dict: "new full",
      audio: "old audio",
      strokes: "old strokes",
      extended: "old extended",
    });
    expect(device.downloads).toEqual(["dictionary.db"]);
  });

  it("opens the old full dictionary for as long as the new one cannot take its place", async () => {
    device.onWifi = false;
    fs.writeFileSync(path.join(sqliteDir(), "dictionary-full.db.ready"), databaseBytes("new full"));
    const move = vi.spyOn(fileSystem, "moveAsync").mockRejectedValue(new Error("no"));
    start();
    await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
    expect((await labels()).dict).toBe("old full");
    cleanup();
    move.mockRestore();
    start();
    await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
    expect((await labels()).dict).toBe("new full");
  });

  describe("with a small dictionary that is older than the full one", () => {
    const PUBLISHED_NOW = DICT_VERSION + 1;
    const pathOf = (file: string) => path.join(sqliteDir(), file);
    const begin = async () => {
      start();
      const isSettled = () => !/checking|preparing/.test(shown.current.downloadStatus.state);
      await waitFor(() => expect(isSettled()).toBe(true));
      act(() => shown.current.triggerBackgroundDownloads());
      await settle();
    };
    /** The full one opens from the `n`th time on. */
    const openFrom = (n: number) => {
      const open = sqlite.openDatabaseAsync;
      let tries = 0;
      vi.spyOn(sqlite, "openDatabaseAsync").mockImplementation(async (name, options) => {
        if (name === "dictionary-full.db" && ++tries < n) throw new Error("disk I/O error");
        return open(name, options);
      });
    };
    const smallOf = (version: number) =>
      fs.writeFileSync(pathOf("dictionary.db"), databaseBytes("old mini", version));
    beforeEach(async () => {
      device.onWifi = false;
      manifest.version = PUBLISHED_NOW;
      await setStored({ "dict-db-version": PUBLISHED_NOW });
      smallOf(DICT_VERSION);
    });

    it("opens the small one if the full one is lost, and offers the update", async () => {
      fs.rmSync(pathOf("dictionary-full.db"));
      await begin();
      expect((await labels()).dict).toBe("old mini");
      expect(shown.current.downloadStatus).toMatchObject({ update: { version: PUBLISHED_NOW } });
      expect([jobs()["full-dict"], device.downloads]).toEqual(["deferred", []]);
    });

    it("opens a small one that is older than the app wants, and offers the newer one", async () => {
      fs.rmSync(pathOf("dictionary-full.db"));
      smallOf(DICT_BASE_VERSION - 1);
      await begin();
      expect((await labels()).dict).toBe("old mini");
      expect(shown.current).toMatchObject({
        isDictOutdated: true,
        downloadStatus: { update: { version: PUBLISHED_NOW } },
      });
      expect(device.downloads).toEqual([]);
    });

    it("opens the full one again after a start at which it did not open", async () => {
      openFrom(2);
      await begin();
      expect((await labels()).dict).toBe("old mini");
      // Its words are missed meanwhile, and can be had at once.
      expect([jobs()["full-dict"], device.downloads]).toEqual(["deferred", []]);
      cleanup();
      await begin();
      expect((await labels()).dict).toBe("old full");
      expect(shown.current.downloadStatus.state).toBe("ready");
      expect(jobs()["full-dict"]).toBeUndefined();
    });

    it("keeps the full one that did not open, and has an older small one meanwhile", async () => {
      smallOf(DICT_BASE_VERSION - 1);
      openFrom(2);
      await begin();
      expect((await labels()).dict).toBe("old mini");
      expect(jobs()["full-dict"]).toBe("deferred");
      cleanup();
      await begin();
      expect((await labels()).dict).toBe("old full");
      expect(shown.current).toMatchObject({
        isDictOutdated: false,
        downloadStatus: { state: "ready" },
      });
    });

    it("goes by the file if the app ended before it noted the update", async () => {
      await setStored({ "dict-db-version": DICT_BASE_VERSION - 1 });
      fs.writeFileSync(pathOf("dictionary-full.db"), databaseBytes("old full", PUBLISHED_NOW));
      await begin();
      expect((await labels()).dict).toBe("old full");
      expect(shown.current.isDictOutdated).toBe(false);
      expect(await getStoredDictVersion()).toBe(PUBLISHED_NOW);
    });

    it("goes by the record for a full one that does not tell its version", async () => {
      await setStored({ "dict-db-version": DICT_BASE_VERSION - 1 });
      fs.writeFileSync(pathOf("dictionary-full.db"), databaseBytes("old full"));
      await begin();
      expect((await labels()).dict).toBe("old full");
      expect(shown.current.isDictOutdated).toBe(true);
      expect(await getStoredDictVersion()).toBe(DICT_BASE_VERSION - 1);
    });

    it("calls it older no more once the full one has come by itself, on Wi-Fi", async () => {
      fs.rmSync(pathOf("dictionary-full.db"));
      await AsyncStorage.removeItem("dict-db-full");
      await setStored({ "dict-db-version": DICT_BASE_VERSION - 1 });
      smallOf(DICT_BASE_VERSION - 1);
      device.onWifi = true;
      await begin();
      await waitFor(() => expect(jobs()["full-dict"]).toBe("ready"));
      expect((await labels()).dict).toBe("new full");
      expect(shown.current.isDictOutdated).toBe(false);
    });

    it("brings the full one up to date at the next start, if the app is newer", async () => {
      await setStored({ "dict-db-version": DICT_BASE_VERSION });
      for (const [file, label] of [
        ["dictionary.db", "old mini"],
        ["dictionary-full.db", "old full"],
      ])
        fs.writeFileSync(pathOf(file), databaseBytes(label, DICT_BASE_VERSION));
      openFrom(2);
      const origins = () =>
        shown.current.dictDb!.getAllAsync("SELECT glyph_origin FROM kanji_characters");
      for (const label of ["old mini", "old full", "old full"]) {
        await begin();
        expect((await labels()).dict).toBe(label);
        expect(await origins()).toEqual([]);
        cleanup();
      }
    });

    it.each([
      ["a new one cannot take its place", "dictionary-full.db.ready"],
      ["an older build gave it up", "dictionary-full.db"],
    ])("takes no full one for lost of which %s", async (_, file) => {
      const full = fs.readFileSync(pathOf("dictionary-full.db"));
      fs.rmSync(pathOf("dictionary-full.db"));
      fs.writeFileSync(pathOf(file), full);
      if (file === "dictionary-full.db") await AsyncStorage.removeItem("dict-db-full");
      smallOf(DICT_BASE_VERSION - 1);
      const move = vi.spyOn(fileSystem, "moveAsync").mockRejectedValue(new Error("no"));
      await begin();
      expect(await AsyncStorage.getItem("dict-db-version")).toBe(String(PUBLISHED_NOW));
      expect(fs.existsSync(pathOf(file))).toBe(true);
      cleanup();
      move.mockRestore();
      await setStored({ "dict-db-full": "true" });
      await begin();
      expect((await labels()).dict).toBe("old full");
      expect([shown.current.downloadStatus.state, device.downloads]).toEqual(["ready", []]);
    });

    it("says that the full one is missing if it did not open, without a connection too", async () => {
      openFrom(2);
      vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Network request failed")));
      await begin();
      expect(jobs()["full-dict"]).toBe("error");
    });

    it("does not fetch an update again that is there and does not open", async () => {
      manifest.version = PUBLISHED_NOW + 1;
      await begin();
      openFrom(Infinity);
      await act(() => shown.current.startDownload());
      expect(shown.current.downloadStatus).toEqual({ state: "ready", opensAtNextStart: true });
      device.onWifi = true;
      for (let i = 0; i < 2; i++) {
        await act(async () => app._simulateChange("background"));
        await act(async () => app._simulateChange("active"));
        await settle();
      }
      expect(device.downloads).toEqual([FILES.full]);
    });

    it("opens after an update of the app though there is no room to note it", async () => {
      await setStored({ "dict-db-version": DICT_BASE_VERSION });
      const setItem = AsyncStorage.setItem;
      vi.spyOn(AsyncStorage, "setItem").mockImplementation(async (key, value) => {
        if (key.startsWith("dict-db")) throw new Error("database or disk is full");
        return setItem(key, value);
      });
      await begin();
      expect((await labels()).dict).toBe("old full");
      expect(shown.current.downloadStatus.state).not.toBe("error");
    });

    it("says that the phone is full, and opens once there is room", async () => {
      const open = sqlite.openDatabaseAsync;
      let isFull = true;
      device.free = 0;
      // As SQLite does: the file opens, and the first read fails.
      vi.spyOn(sqlite, "openDatabaseAsync").mockImplementation(async (name, options) => {
        const db = (await open(name, options)) as { getFirstAsync: (sql: string) => unknown };
        const read = db.getFirstAsync;
        const getFirstAsync = async (sql: string, ...rest: []) => {
          if (isFull) throw new Error("disk I/O error");
          return read(sql, ...rest);
        };
        return { ...db, getFirstAsync };
      });
      start(<DictDownloadGate>{THE_APP}</DictDownloadGate>);
      await screen.findByText(/There is no storage left on this device. Free up some space/);
      expect(shown.current.dictDb).toBeNull();
      // Sentry hears why, of both files.
      expect(captureException.mock.calls).toEqual([
        [
          expect.objectContaining({ message: "disk I/O error" }),
          { tags: { type: "database", source: "dictionary_init" } },
        ],
        [expect.objectContaining({ cause: captureException.mock.calls[0][0] }), expect.anything()],
      ]);

      isFull = false;
      device.free = Infinity;
      act(() => app._simulateChange("background"));
      act(() => app._simulateChange("active"));
      await screen.findByText("the app");
      expect((await labels()).dict).toBe("old full");
      expect(device.downloads).toEqual([]);
    });

    it("opens a good one though its first read fails", async () => {
      const open = sqlite.openDatabaseAsync;
      let failures = 1;
      smallOf(DICT_BASE_VERSION - 1);
      vi.spyOn(sqlite, "openDatabaseAsync").mockImplementation(async (name, options) => {
        const db = (await open(name, options)) as { getFirstAsync: (sql: string) => unknown };
        const read = db.getFirstAsync;
        const getFirstAsync = async (sql: string, ...rest: []) => {
          if (name === "dictionary-full.db" && failures-- > 0) throw new Error("disk I/O error");
          return read(sql, ...rest);
        };
        return { ...db, getFirstAsync };
      });
      await begin();
      expect(failures).toBeLessThan(0);
      expect((await labels()).dict).toBe("old full");
      expect(captureException).not.toHaveBeenCalled();
    });

    it("does not blame a dictionary if something else fails", async () => {
      vi.spyOn(AsyncStorage, "getItem").mockRejectedValue(new Error("the storage cannot be read"));
      start();
      await waitFor(() => expect(shown.current.downloadStatus.state).toBe("error"));
      expect(shown.current.downloadStatus).toMatchObject({ message: "the storage cannot be read" });
    });

    it("says how to get one if the full one never opens and neither does the small one", async () => {
      const online = fetch;
      vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Network request failed")));
      const open = sqlite.openDatabaseAsync;
      const broken = vi.spyOn(sqlite, "openDatabaseAsync");
      broken.mockImplementation(async (name, options) => {
        if (name.startsWith("dictionary")) throw new Error("disk I/O error");
        return open(name, options);
      });
      const press = async (name: string | RegExp) => {
        await act(async () => void fireEvent.click(screen.getByText(name)));
        await settle();
      };
      for (let i = 0; i < 2; i++) {
        cleanup();
        start(<DictDownloadGate>{THE_APP}</DictDownloadGate>);
        await screen.findByText(/does not open. Connect to the internet, then tap Retry/);
        await press("Retry");
        expect(screen.getByText(/could not reach its dictionary server. Check/)).toBeTruthy();
      }
      vi.stubGlobal("fetch", online);
      broken.mockRestore();
      await press("Retry");
      expect(device.downloads).toEqual([]);
      await press(/^Download Dictionary/);
      await screen.findByText("the app");
      expect((await labels()).dict).toBe("new mini");
    });

    it("fetches a full one anew that does not open, on Wi-Fi", async () => {
      device.onWifi = true;
      fs.writeFileSync(pathOf("dictionary-full.db"), "no database");
      openFrom(2);
      await begin();
      await waitFor(() => expect(jobs()["full-dict"]).toBe("ready"));
      expect((await labels()).dict).toBe("new full");
      expect(device.downloads.filter((file) => file === FILES.full)).toHaveLength(1);
    });
  });

  it("names the recordings in the size of an update only if they come with it", async () => {
    const MB = 1024 * 1024;
    const update = { version: 99, url: "", sizeBytes: 100 * MB, audioVersion: 99 };
    const withAudio = { ...update, audioSizeBytes: 200 * MB };
    expect(await sizeOfUpdate(withAudio)).toBe("300 MB");
    device.onWifi = false;
    expect(await sizeOfUpdate(withAudio)).toBe("100 MB");
  });

  it("can be updated after a tap at which the version could not be read", async () => {
    device.onWifi = false;
    manifest.version = DICT_VERSION + 1;
    start();
    await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
    const read = vi.spyOn(AsyncStorage, "getItem").mockRejectedValue(new Error("read failed"));
    await act(() => shown.current.startDownload());
    expect(shown.current.downloadStatus.state).toBe("error");
    read.mockRestore();
    await act(() => shown.current.startDownload());
    expect((await labels()).dict).toBe("new full");
  });

  it("fetches no update again that came while the app was drawn anew", async () => {
    device.onWifi = false;
    manifest.version = DICT_VERSION + 1;
    let arrive = () => {};
    device.whileDownloading = () => new Promise<void>((resolve) => (arrive = resolve));
    start();
    await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
    act(() => void shown.current.startDownload());
    await settle();
    cleanup();
    start();
    await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
    await act(async () => arrive());
    await settle();
    await act(() => shown.current.startDownload());
    expect(shown.current.downloadStatus).toEqual({ state: "ready" });
    expect((await labels()).dict).toBe("new full");
    expect(device.downloads).toEqual([FILES.full]);
  });

  describe("a file of the right size that is damaged", () => {
    const PARTS = ["audio", "strokes", "extended"] as const;
    const each = <T,>(value: (part: (typeof PARTS)[number]) => T) =>
      Object.fromEntries(PARTS.map((part) => [part, value(part)]));
    const begin = async () => {
      start();
      await settle();
      act(() => shown.current.triggerBackgroundDownloads());
      await settle();
    };

    it("does not take the place of one that is installed, and is fetched again", async () => {
      const sound = { ...device.served };
      for (const part of PARTS) device.served[FILES[part]] = damagedBytes();
      const newer = { strokes: 2, extended: 2, version: DICT_VERSION };
      Object.assign(manifest, newer, { audioVersion: DICT_VERSION + 1 });
      await begin();
      expect(await labels()).toMatchObject(each((part) => `old ${part}`));
      expect(jobs()).toEqual(each(() => "error"));
      device.served = sound;
      act(() => shown.current.retryBackgroundDownloads());
      await waitFor(() => expect(jobs()).toEqual(each(() => "ready")));
      expect(await labels()).toMatchObject(each((part) => `new ${part}`));
    });

    it("is fetched twice at most however often the app starts, and Settings says why", async () => {
      const { default: SettingsScreen } = await import("@/app/(tabs)/settings");
      device.served[FILES.strokes] = damagedBytes();
      manifest.strokes = 2;
      for (let i = 0; i < 4; i++) {
        cleanup();
        await begin();
        await comeBack();
      }
      expect(await labels()).toMatchObject({ strokes: "old strokes" });
      expect(device.downloads).toEqual([FILES.strokes, FILES.strokes]);
      cleanup();
      start(<SettingsScreen />);
      await settle();
      act(() => shown.current.triggerBackgroundDownloads());
      await screen.findByText(
        /Stroke order: The download arrived damaged twice, so it is not repeated/,
      );

      // The user can have it once more, and a newer one comes by itself.
      fireEvent.click(screen.getByText("Try again"));
      await waitFor(() => expect(device.downloads).toHaveLength(3));
      await settle();
      device.served[FILES.strokes] = databaseBytes("newest strokes");
      manifest.strokes = 3;
      cleanup();
      await begin();
      await waitFor(async () => expect((await labels()).strokes).toBe("newest strokes"));
      expect(device.downloads).toHaveLength(4);
    });

    it("is fetched twice at most while the phone can store nothing", async () => {
      device.served[FILES.strokes] = damagedBytes();
      manifest.strokes = 2;
      const setItem = AsyncStorage.setItem;
      vi.spyOn(AsyncStorage, "setItem").mockImplementation(async (key, value) => {
        if (key === "downloads-damaged") throw new Error("database or disk is full");
        return setItem(key, value);
      });
      await begin();
      for (let i = 0; i < 4; i++) await comeBack();
      expect(device.downloads).toEqual([FILES.strokes, FILES.strokes]);
      const strokes = shown.current.backgroundStatus.find(({ key }) => key === "strokes");
      expect(strokes).toMatchObject({
        state: "error",
        reason: expect.stringMatching(/damaged twice/),
      });
    });

    it("is fetched anew though an update of the dictionary is on offer", async () => {
      fs.writeFileSync(path.join(sqliteDir(), FILES.audio), damagedBytes());
      manifest.version = DICT_VERSION + 1;
      await begin();
      await shown.current.audioDb!.getFirstAsync("SELECT label FROM word").catch(() => {});
      cleanup();
      await begin();
      await waitFor(async () => expect((await labels()).audio).toBe("new audio"));
      expect(shown.current.downloadStatus.state).toBe("needs-download");
      expect(device.downloads).toEqual([FILES.audio]);
    });

    it("says nothing of the file that has taken its place", async () => {
      fs.writeFileSync(path.join(sqliteDir(), FILES.strokes), damagedBytes());
      manifest.strokes = 2;
      await begin();
      const old = device.open.find(({ name }) => name === FILES.strokes)!;
      expect(old).toBeDefined();
      await waitFor(async () => expect((await labels()).strokes).toBe("new strokes"));
      // A page can still ask the one that was open before.
      const read = (old.db as NonNullable<typeof shown.current.strokesDb>).getFirstAsync;
      await expect(read("SELECT label FROM word")).rejects.toThrow("malformed");
      cleanup();
      await begin();
      expect(device.downloads).toEqual([FILES.strokes]);
    });

    it("is no first dictionary", async () => {
      storage._clear();
      device.served[FILES.mini] = damagedBytes();
      start();
      await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
      await act(() => shown.current.startDownload());
      expect(shown.current.downloadStatus).toMatchObject({
        state: "error",
        message: expect.stringMatching(/arrived damaged/),
      });
      expect(await getStoredDictVersion()).toBeNull();
    });

    it("is fetched anew on Wi-Fi once that shows, and in use until then", async () => {
      device.onWifi = false;
      for (const part of PARTS)
        fs.writeFileSync(path.join(sqliteDir(), FILES[part]), damagedBytes());
      await begin();
      const { audioDb, strokesDb, extendedDb } = shown.current;
      for (const db of [audioDb, strokesDb, extendedDb])
        await expect(db!.getFirstAsync("SELECT label FROM word")).rejects.toThrow("malformed");
      cleanup();
      await begin();
      expect(shown.current.extendedDb).not.toBeNull();
      expect(device.downloads).toEqual([]);

      cleanup();
      device.onWifi = true;
      await begin();
      await waitFor(async () =>
        expect(await labels()).toMatchObject(each((part) => `new ${part}`)),
      );
      cleanup();
      await begin();
      expect(device.downloads).toHaveLength(3);
    });
  });

  describe("an update of the full dictionary that does not come through", () => {
    const cut = (bytes: Buffer) => bytes.subarray(0, 100);
    it.each<[string, () => void, RegExp | null]>([
      [
        "broke off",
        () => void (device.served[FILES.full] = cut(device.served[FILES.full])),
        /did not arrive whole/,
      ],
      ["finds no room", () => void (device.free = 0), /not enough room .*Full dictionary/],
      ["is damaged", () => device.served[FILES.full].fill(0xff, 4096), /arrived damaged/],
      [
        "is still under way",
        () => void (device.whileDownloading = () => new Promise(() => {})),
        null,
      ],
    ])("leaves every word there if it %s, now and at the next start", async (_, fail, reason) => {
      device.onWifi = false;
      manifest.version = DICT_VERSION + 1;
      start();
      await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
      act(() => shown.current.triggerBackgroundDownloads());
      fail();
      act(() => void shown.current.startDownload());
      await settle();
      if (reason)
        expect(shown.current.downloadStatus).toMatchObject({
          state: "error",
          message: expect.stringMatching(reason),
          update: { version: DICT_VERSION + 1 },
        });
      expect((await labels()).dict).toBe("old full");
      cleanup();
      start();
      await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
      expect((await labels()).dict).toBe("old full");
      expect(await getStoredDictVersion()).toBe(DICT_VERSION);
    });
  });

  it("reads new files as soon as they are downloaded", async () => {
    Object.assign(manifest, { strokes: 2, extended: 2 });
    await setStored({ "audio-db-version": DICT_VERSION - 1 });
    start();
    await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
    expect(await labels()).toMatchObject({ audio: "old audio", strokes: "old strokes" });
    act(() => shown.current.triggerBackgroundDownloads());
    await waitFor(() => expect(jobs().extended).toBe("ready"));
    await waitFor(() => expect(device.downloads).toHaveLength(3));
    await settle();
    expect(await labels()).toMatchObject({
      audio: "new audio",
      strokes: "new strokes",
      extended: "new extended",
    });
  });

  it("reads an update though the user left the app and came back during its download", async () => {
    device.onWifi = false;
    manifest.version = DICT_VERSION + 1;
    await setStored({ "dict-db-full": "" });
    start();
    await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
    let arrive = () => {};
    device.whileDownloading = () => new Promise((resolve) => (arrive = resolve));
    act(() => void shown.current.startDownload());
    vi.stubGlobal("fetch", async () => Response.error());
    act(() => app._simulateChange("active"));
    await waitFor(() => expect(shown.current.dictDb).not.toBeNull());
    expect((await labels()).dict).toBe("old mini");
    await act(async () => arrive());
    await settle();
    expect((await labels()).dict).toBe("new full");
  });

  const comeBack = async () => {
    act(() => app._simulateChange("active"));
    await settle();
  };

  describe("the course", () => {
    followsTheFlag({
      comeBack,
      hold: (file) => {
        let release = () => {};
        const held = new Promise<void>((resolve) => (release = resolve));
        device.whileDownloading = () =>
          device.downloads.at(-1) === file ? held : Promise.resolve();
        return release;
      },
      stored: () => fs.existsSync(path.join(device.root, "SQLite", FILES.course)),
    });

    it("says that it waits for Wi-Fi if the flag comes while that is asked", async () => {
      device.onWifi = false;
      let answer = () => {};
      device.askedForNetwork = new Promise((resolve) => (answer = resolve));
      start();
      await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
      act(() => shown.current.triggerBackgroundDownloads());
      await settle();
      await act(async () => useFlagsStore.setState({ account: ["rtk"] }));
      await act(async () => answer());
      await waitFor(() => expect(jobs().course).toBe("deferred"));
    });

    it("waits for Wi-Fi if that has gone during the other downloads", async () => {
      await AsyncStorage.removeItem("audio-db-version");
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      device.whileDownloading = () => held;
      start();
      await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
      act(() => shown.current.triggerBackgroundDownloads());
      await waitFor(() => expect(device.downloads).toEqual([FILES.audio]));
      device.onWifi = false;
      await act(async () => useFlagsStore.setState({ account: ["rtk"] }));
      await waitFor(() => expect(jobs().course).toBe("deferred"));
      expect(device.downloads).toEqual([FILES.audio]);
      device.onWifi = true;
      await comeBack();
      await act(async () => release());
      await waitFor(() => expect(shown.current.course).not.toBeNull());
    });

    it("is ready once it is open, though a question for Wi-Fi is answered later", async () => {
      await AsyncStorage.removeItem("audio-db-version");
      act(() => useFlagsStore.setState({ account: ["rtk"] }));
      const releases: Record<string, () => void> = {};
      device.whileDownloading = () =>
        new Promise((resolve) => (releases[device.downloads.at(-1)!] = resolve));
      start();
      await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
      act(() => shown.current.triggerBackgroundDownloads());
      await waitFor(() => expect(device.downloads).toEqual([FILES.course]));
      let answer = () => {};
      device.askedForNetwork = new Promise((resolve) => (answer = resolve));
      await comeBack();
      await act(async () => releases[FILES.course]());
      await waitFor(() => expect(jobs()).toMatchObject({ course: "ready", audio: "downloading" }));
      device.onWifi = false;
      await act(async () => answer());
      await settle();
      expect(jobs().course).toBe("ready");
      await act(async () => releases[FILES.audio]());
    });

    it("waits for Wi-Fi", async () => {
      device.onWifi = false;
      act(() => useFlagsStore.setState({ account: ["rtk"] }));
      start();
      await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
      act(() => shown.current.triggerBackgroundDownloads());
      await waitFor(() => expect(jobs().course).toBe("deferred"));
      await comeBack();
      expect([device.downloads, shown.current.course]).toEqual([[], null]);
      device.onWifi = true;
      await comeBack();
      await waitFor(() => expect(shown.current.course).not.toBeNull());
      expect(device.downloads).toEqual([FILES.course]);
    });

    describe("on mobile data, asked for with the button", () => {
      const askForIt = async () => {
        await waitFor(() => expect(jobs().course).toBe("deferred"));
        await act(async () => shown.current.courseDownload!.startNow());
      };
      const isHere = () => waitFor(() => expect(shown.current.course).not.toBeNull());
      beforeEach(async () => {
        device.onWifi = false;
        // All of them have something to fetch.
        Object.assign(manifest, { strokes: 2, extended: 2 });
        await AsyncStorage.removeItem("audio-db-version");
        useFlagsStore.setState({ account: ["rtk"] });
        start();
        await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
        act(() => shown.current.triggerBackgroundDownloads());
      });

      it("comes alone, and the other files go on waiting for Wi-Fi", async () => {
        await askForIt();
        await isHere();
        await settle();
        expect(device.downloads).toEqual([FILES.course]);
        expect(jobs()).toMatchObject({ course: "ready", audio: "deferred", strokes: "deferred" });
        device.onWifi = true;
        await comeBack();
        await waitFor(() => expect(jobs().extended).toBe("ready"));
        expect(device.downloads).toEqual([
          ...[FILES.course, FILES.audio, FILES.strokes, FILES.extended],
        ]);
      });

      it("lets the others go on once it is there, if there is Wi-Fi by then", async () => {
        let release = () => {};
        const held = new Promise<void>((resolve) => (release = resolve));
        device.whileDownloading = () =>
          device.downloads.at(-1) === FILES.course ? held : Promise.resolve();
        await askForIt();
        await waitFor(() => expect(device.downloads).toEqual([FILES.course]));
        device.onWifi = true;
        await comeBack();
        await act(async () => release());
        await waitFor(() => expect(shown.current.course).not.toBeNull());
        await waitFor(() => expect(jobs().extended).toBe("ready"));
        expect(device.downloads.filter((file) => file === FILES.course)).toHaveLength(1);
        expect(device.downloads).toContain(FILES.audio);
      });

      it("says so if the phone has no room for it", async () => {
        device.free = 0;
        await askForIt();
        await waitFor(() => expect(jobs().course).toBe("error"));
        await waitFor(() =>
          expect(device.alerts).toEqual([expect.stringMatching(/room for: Course/)]),
        );
      });

      it("is tried again after a download that broke off, also on the return to the app", async () => {
        const bytes = device.served[FILES.course];
        device.served[FILES.course] = bytes.subarray(0, 5000);
        await askForIt();
        await waitFor(() => expect(jobs().course).toBe("error"));
        device.served[FILES.course] = bytes;
        await comeBack();
        await isHere();
        expect(device.downloads).toEqual([FILES.course, FILES.course]);
      });

      it("was asked for once, so that a newer one waits for Wi-Fi", async () => {
        await askForIt();
        await isHere();
        manifest.course = 2;
        cleanup();
        start();
        await isHere();
        act(() => shown.current.triggerBackgroundDownloads());
        await waitFor(() => expect(jobs().course).toBe("deferred"));
        await comeBack();
        expect(device.downloads).toEqual([FILES.course]);
      });

      it("has to be asked for again once its flag was gone", async () => {
        await askForIt();
        await isHere();
        await act(async () => useFlagsStore.setState({ account: [] }));
        await waitFor(() => expect(shown.current.course).toBeNull());
        await act(async () => useFlagsStore.setState({ account: ["rtk"] }));
        await waitFor(() => expect(jobs().course).toBe("deferred"));
        await settle();
        expect(device.downloads).toEqual([FILES.course]);
      });
    });
  });

  describe("the full dictionary on mobile data, asked for with the button", () => {
    const askForIt = () => act(async () => shown.current.fullDownload!.startNow());
    const isHere = () => waitFor(async () => expect((await labels()).dict).toBe("new full"));
    beforeEach(async () => {
      device.onWifi = false;
      Object.assign(manifest, { strokes: 2, extended: 2 });
      await AsyncStorage.multiRemove(["dict-db-full", "audio-db-version"]);
      start();
      await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
      act(() => shown.current.triggerBackgroundDownloads());
      await waitFor(() => expect(jobs()["full-dict"]).toBe("deferred"));
    });

    it("comes alone, and the other files go on waiting for Wi-Fi", async () => {
      await comeBack();
      expect(device.downloads).toEqual([]);
      await askForIt();
      await isHere();
      await settle();
      await comeBack();
      expect(device.downloads).toEqual([FILES.full]);
      expect(jobs()).toMatchObject({ audio: "deferred", strokes: "deferred" });
      device.onWifi = true;
      await comeBack();
      await waitFor(() => expect(jobs().extended).toBe("ready"));
      expect(device.downloads).toEqual([FILES.full, FILES.audio, FILES.strokes, FILES.extended]);
    });

    it("leaves the course to come at once as well, if that is asked for", async () => {
      await act(async () => useFlagsStore.setState({ account: ["rtk"] }));
      await waitFor(() => expect(jobs().course).toBe("deferred"));
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      device.whileDownloading = () =>
        device.downloads.at(-1) === FILES.full ? held : Promise.resolve();
      await askForIt();
      await waitFor(() => expect(jobs()["full-dict"]).toBe("downloading"));
      await act(async () => shown.current.courseDownload!.startNow());
      await waitFor(() => expect(shown.current.course).not.toBeNull());
      expect(jobs()["full-dict"]).toBe("downloading");
      await act(async () => release());
      await isHere();
      await settle();
      expect(device.downloads).toEqual([FILES.full, FILES.course]);
    });

    it("is offered in Settings", async () => {
      const { default: SettingsScreen } = await import("@/app/(tabs)/settings");
      cleanup();
      start(<SettingsScreen />);
      await waitFor(() => expect(shown.current.dictDb).not.toBeNull());
      // The dictionaries of this file have one word, which makes each of them a small one.
      act(() => shown.current.triggerBackgroundDownloads());
      fireEvent.click(await screen.findByText(/^Download now/));
      await isHere();
    });

    it("is tried again after a download that broke off, also on the return to the app", async () => {
      const bytes = device.served[FILES.full];
      device.served[FILES.full] = bytes.subarray(0, 5000);
      await askForIt();
      await waitFor(() => expect(jobs()["full-dict"]).toBe("error"));
      device.served[FILES.full] = bytes;
      await comeBack();
      await isHere();
      expect(device.downloads).toEqual([FILES.full, FILES.full]);
    });

    it("says why if there is no room for it, each time it is tried", async () => {
      device.free = 0;
      const full = () => shown.current.backgroundStatus.find(({ key }) => key === "full-dict")!;
      await askForIt();
      for (let i = 0; i < 2; i++) {
        await waitFor(() => expect(full().reason).toMatch(/not enough room.*Full dictionary/));
        await act(async () => shown.current.retryBackgroundDownloads());
        await settle();
      }
      expect(device.alerts).toEqual([expect.stringMatching(/room for: Full dictionary/)]);
      device.free = Infinity;
      await act(async () => shown.current.retryBackgroundDownloads());
      await isHere();
      expect(full().reason).toBeUndefined();
    });
  });

  describe("the full dictionary tried again beside a file that is on its way", () => {
    /** Holds the downloads of a file until they are released. */
    const hold = (...files: string[]) => {
      const releases: Record<string, () => void> = {};
      const held = Object.fromEntries(
        files.map((file) => [file, new Promise<void>((resolve) => (releases[file] = resolve))]),
      );
      device.whileDownloading = async () => held[device.downloads.at(-1)!];
      return releases;
    };
    /** Up to the moment in which it has failed and the recordings are on their way. */
    const begin = async () => {
      await AsyncStorage.multiRemove(["dict-db-full", "audio-db-version"]);
      start();
      await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
      act(() => shown.current.triggerBackgroundDownloads());
      await waitFor(() =>
        expect(jobs()).toMatchObject({ "full-dict": "error", audio: "downloading" }),
      );
    };
    const again = () => act(async () => shown.current.retryBackgroundDownloads());
    const isHere = () => waitFor(async () => expect((await labels()).dict).toBe("new full"));
    const fullDownloads = () => device.downloads.filter((file) => file === FILES.full).length;

    it("comes at once", async () => {
      const bytes = device.served[FILES.full];
      device.served[FILES.full] = bytes.subarray(0, 5000);
      const release = hold(FILES.audio);
      await begin();
      device.served[FILES.full] = bytes;
      await again();
      await isHere();
      expect(jobs().audio).toBe("downloading");
      await act(async () => release[FILES.audio]());
      await waitFor(() => expect(jobs().extended).toBe("ready"));
      expect(device.downloads).toEqual([FILES.full, FILES.audio, FILES.full]);
    });

    it("comes once, though the next run began before it was there", async () => {
      const bytes = device.served[FILES.full];
      device.served[FILES.full] = bytes.subarray(0, 5000);
      let release = hold(FILES.audio);
      await begin();
      const releaseAudio = release[FILES.audio];
      device.served[FILES.full] = bytes;
      release = hold(FILES.full);
      await again();
      await waitFor(() => expect(fullDownloads()).toBe(2));
      // The next run has looked whether it is there, and asks for the network by now.
      let answer = () => {};
      device.askedForNetwork = new Promise((resolve) => (answer = resolve));
      await act(async () => releaseAudio());
      await waitFor(() => expect(jobs().extended).toBe("ready"));
      await settle();
      await act(async () => release[FILES.full]());
      await isHere();
      await act(async () => answer());
      await settle();
      expect(fullDownloads()).toBe(2);
      expect(jobs()["full-dict"]).toBe("ready");
      expect(shown.current.dictDb).not.toBeNull();
    });

    it("is not told to have no room once it had", async () => {
      vi.spyOn(fileSystem, "getFreeDiskStorageAsync").mockResolvedValueOnce(0);
      const release = hold(FILES.audio);
      await begin();
      await again();
      await isHere();
      await act(async () => release[FILES.audio]());
      await waitFor(() => expect(jobs().extended).toBe("ready"));
      await settle();
      expect(device.alerts).toEqual([]);
    });
  });

  describe("before the network", () =>
    opensWithoutTheNetwork("old full", comeBack, () => {
      const open = sqlite.openDatabaseAsync;
      let hasFailed = false;
      // Of the installed files: a download is opened before it becomes one.
      vi.spyOn(sqlite, "openDatabaseAsync").mockImplementation(async (name, options) => {
        if (hasFailed || name.endsWith(".download")) return open(name, options);
        hasFailed = true;
        throw new Error("disk I/O error");
      });
    }));

  it.each([DICT_BASE_VERSION, DICT_VERSION - 1, DICT_VERSION])(
    "keeps the audio that an earlier build stored as version %i",
    async (version) => {
      Object.assign(manifest, { version: DICT_BASE_VERSION, audioVersion: undefined });
      await AsyncStorage.removeItem("audio-db-version");
      await setStored({ "dict-audio-version": version });
      start();
      act(() => shown.current.triggerBackgroundDownloads());
      await waitFor(() => expect(jobs().extended).toBe("ready"));
      expect(device.downloads).toEqual([]);
      expect((await labels()).audio).toBe("old audio");

      // What is published next may have the number that such a build kept for the one before.
      manifest.audioVersion = DICT_BASE_VERSION + 1;
      await comeBack();
      cleanup();
      start();
      await comeBack();
      await waitFor(() => expect(device.downloads).toEqual(["dictionary-audio.db"]));
      await waitFor(async () => expect((await labels()).audio).toBe("new audio"));
      cleanup();
      start();
      await settle();
      await comeBack();
      expect(device.downloads).toHaveLength(1);
    },
  );

  it.each([
    ["an error page", () => Buffer.from("<html>Sign in to this network</html>".repeat(9))],
    ["a file that was cut off", (whole: Buffer) => whole.subarray(0, whole.length - 1)],
    ["nothing", () => Buffer.alloc(0)],
  ])("does not install %s, and tries again on the return to the app", async (_, spoil) => {
    manifest.strokes = 2;
    const whole = device.served[FILES.strokes];
    device.served[FILES.strokes] = spoil(whole);
    start();
    act(() => shown.current.triggerBackgroundDownloads());
    await waitFor(() => expect(jobs().extended).toBe("ready"));
    expect(jobs().strokes).toBe("error");
    expect((await labels()).strokes).toBe("old strokes");
    device.served[FILES.strokes] = whole;
    await comeBack();
    await waitFor(async () => expect((await labels()).strokes).toBe("new strokes"));
  });

  it.each([
    ["leaves none", () => void (device.free = 0)],
    [
      "was enough for the system to fail",
      () => {
        throw new Error('Error Domain=NSPOSIXErrorDomain Code=28 "デバイスに空き領域がありません"');
      },
    ],
  ])("says that there is no room if something else %s during the download", async (_, take) => {
    manifest.version = DICT_VERSION + 1;
    start();
    await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
    device.whileDownloading = async () => take();
    await act(() => shown.current.startDownload());
    expect(shown.current.downloadStatus).toMatchObject({
      state: "error",
      message: expect.stringMatching(
        /^There is not enough room on this device for: Full dictionary/,
      ),
    });
  });

  it.each([
    ["the first download", null, true],
    ["an update of one older than the app wants", DICT_BASE_VERSION - 1, false],
    ["an update beside the app", DICT_VERSION, false],
  ])("knows whether the app may be started anew during %s", async (_, version, is) => {
    if (version) await setStored({ "dict-db-version": version });
    else await AsyncStorage.removeItem("dict-db-version");
    manifest.version = DICT_VERSION + 1;
    start();
    await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
    expect(isFirstDownloadRunning()).toBe(false);
    const during: boolean[] = [];
    device.whileDownloading = async () => void during.push(isFirstDownloadRunning());
    await act(() => shown.current.startDownload());
    expect([during[0], isFirstDownloadRunning()]).toEqual([is, false]);
  });

  it("offers the dictionary again after an error page came in its place", async () => {
    manifest.version = DICT_VERSION + 1;
    device.served[FILES.full] = Buffer.from("<html>Sign in</html>");
    start();
    await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
    await act(() => shown.current.startDownload());
    expect(shown.current.downloadStatus.state).toBe("error");
    device.served[FILES.full] = databaseBytes("new full");
    await act(() => shown.current.retryManifest());
    await act(() => shown.current.startDownload());
    expect((await labels()).dict).toBe("new full");
  });

  describe.each([
    ["is gone", (file: string) => fs.rmSync(file)],
    // As it was left by a build that opened a file that was gone.
    ["is empty", (file: string) => fs.writeFileSync(file, "")],
  ])("when the full dictionary %s", (_, lose) => {
    beforeEach(() => {
      manifest.version = DICT_BASE_VERSION;
      lose(path.join(sqliteDir(), "dictionary-full.db"));
    });

    it("opens the small one, brought up to date, until the full one is back", async () => {
      start();
      await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
      expect((await labels()).dict).toBe("old mini");
      const { dictDb } = shown.current;
      await dictDb!.getFirstAsync("SELECT glyph_origin FROM kanji_characters");
      act(() => shown.current.triggerBackgroundDownloads());
      await waitFor(() => expect(jobs()["full-dict"]).toBe("ready"));
      await waitFor(async () => expect((await labels()).dict).toBe("new full"));
    });

    it("downloads the small one if that is lost as well", async () => {
      lose(path.join(sqliteDir(), "dictionary.db"));
      start();
      await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
      await act(() => shown.current.startDownload());
      expect((await labels()).dict).toBe("new mini");
    });
  });

  it("goes on with a download when the app leaves the foreground", async () => {
    await AsyncStorage.removeItem("audio-db-version");
    let arrive = () => {};
    device.whileDownloading = () => new Promise((resolve) => (arrive = resolve));
    start();
    act(() => shown.current.triggerBackgroundDownloads());
    await waitFor(() => expect(device.downloads).toHaveLength(1));
    act(() => app._simulateChange("inactive"));
    act(() => app._simulateChange("background"));
    await settle();
    await comeBack();
    arrive();
    await waitFor(async () => expect((await labels()).audio).toBe("new audio"));
    expect(device.downloads).toEqual(["dictionary-audio.db"]);
  });

  describe("without room for a file", () => {
    beforeEach(async () => {
      await AsyncStorage.removeItem("audio-db-version");
      manifest.audio = 1_000_000;
      device.served[FILES.audio] = Buffer.concat([databaseBytes("new audio"), Buffer.alloc(1e6)]);
      device.free = 500_000;
    });

    it("says so once and downloads it when there is room", async () => {
      manifest.extended = 2;
      start();
      act(() => shown.current.triggerBackgroundDownloads());
      await waitFor(() => expect(jobs().extended).toBe("ready"));
      for (let i = 0; i < 3; i++) await comeBack();
      cleanup();
      start();
      await settle();
      await comeBack();
      expect(device.downloads).toEqual(["dictionary-extended.db"]);
      expect(device.alerts).toEqual([expect.stringMatching(/room.*Audio/s)]);

      device.free = Infinity;
      await comeBack();
      await waitFor(async () => expect((await labels()).audio).toBe("new audio"));
      expect(device.alerts).toHaveLength(1);
    });

    it("says so once though it cannot even store that it did", async () => {
      const setItem = AsyncStorage.setItem;
      vi.spyOn(AsyncStorage, "setItem").mockImplementation(async (key, value) => {
        if (key === "downloads-no-room") throw new Error("database or disk is full");
        return setItem(key, value);
      });
      start();
      act(() => shown.current.triggerBackgroundDownloads());
      await waitFor(() => expect(device.alerts).toHaveLength(1));
      for (let i = 0; i < 2; i++) await comeBack();
      expect(device.alerts).toHaveLength(1);
      expect(device.downloads).toEqual([]);
    });

    it("says so once though it cannot even read whether it did", async () => {
      const getItem = AsyncStorage.getItem;
      vi.spyOn(AsyncStorage, "getItem").mockImplementation(async (key) => {
        if (key === "downloads-no-room") throw new Error("read failed");
        return getItem(key);
      });
      start();
      act(() => shown.current.triggerBackgroundDownloads());
      await waitFor(() => expect(device.alerts).toHaveLength(1));
      for (let i = 0; i < 2; i++) await comeBack();
      expect(device.alerts).toHaveLength(1);
    });

    it("says so again if the phone is full another time", async () => {
      start();
      act(() => shown.current.triggerBackgroundDownloads());
      await waitFor(() => expect(device.alerts).toHaveLength(1));
      device.free = Infinity;
      await comeBack();
      await waitFor(() => expect(jobs().audio).toBe("ready"));
      device.free = 500_000;
      manifest.audioVersion = ++manifest.version;
      await comeBack();
      cleanup();
      await setStored({ "dict-db-version": manifest.version });
      start();
      await settle();
      await comeBack();
      await waitFor(() => expect(device.alerts).toHaveLength(2));
    });
  });

  describe("Reset Dictionary", () => {
    async function reset() {
      fs.writeFileSync(path.join(sqliteDir(), "user.db"), "the user's");
      const { default: SettingsScreen } = await import("@/app/(tabs)/settings");
      start(<SettingsScreen />);
      await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
      for (const suffix of ["-wal", "-shm"])
        fs.writeFileSync(path.join(sqliteDir(), `dictionary.db${suffix}`), "");
      fireEvent.click(screen.getByText("Reset Dictionary"));
      await waitFor(() => expect(device.reloads + device.alerts.length).toBe(1));
    }

    it("deletes every downloaded file, open or not, and nothing else", async () => {
      await reset();
      expect(fs.readdirSync(sqliteDir())).toEqual(["user.db"]);
      expect(await storage.multiGet(Object.keys(INSTALLED))).toEqual(
        Object.keys(INSTALLED).map((key) => [key, null]),
      );
      expect(device.reloads).toBe(1);
      expect(device.alerts).toEqual([]);
    });

    it("deletes the rest and says so if a file cannot be deleted", async () => {
      device.undeletable = "dictionary.db";
      await reset();
      const left = fs.readdirSync(sqliteDir()).filter((file) => !/-(wal|shm)$/.test(file));
      expect(left).toEqual(["dictionary.db", "user.db"]);
      expect(device.alerts).toEqual([expect.stringContaining("dictionary.db")]);
    });
  });

  describe("a damaged dictionary", () => {
    beforeEach(() => {
      fs.writeFileSync(path.join(sqliteDir(), "dictionary-full.db"), damagedBytes());
      fs.writeFileSync(path.join(sqliteDir(), "user.db"), "the user's");
    });
    const load = async () => {
      fireEvent.click(screen.getByText("Load the dictionary again"));
      await waitFor(() => expect(device.reloads + device.alerts.length).toBe(1));
    };

    it("is told of, and loaded again without touching the user's database", async () => {
      await askDamaged();
      expect(screen.getByText("The dictionary is damaged")).toBeTruthy();
      expect(screen.queryByText("Database Error")).toBeNull();
      await load();
      expect(fs.readdirSync(sqliteDir())).toEqual(["user.db"]);
      expect(fs.readFileSync(path.join(sqliteDir(), "user.db"), "utf8")).toBe("the user's");
      expect([device.reloads, device.alerts]).toEqual([1, []]);
    });

    it("stays as long as no other can be loaded", async () => {
      await askDamaged();
      vi.stubGlobal("fetch", async () => Response.error());
      await load();
      expect(device.alerts).toEqual([expect.stringMatching(/^Nothing was deleted: .*connection/)]);
      expect(fs.readdirSync(sqliteDir())).toContain("dictionary-full.db");
    });

    it("is told of too if its schema is what is damaged", async () => {
      fs.writeFileSync(path.join(sqliteDir(), "dictionary-full.db"), damagedBytes("schema"));
      await askDamaged();
      expect(screen.getByText("The dictionary is damaged")).toBeTruthy();
    });

    it("is told of once to whoever goes on with it", async () => {
      const ask = await askDamaged();
      fireEvent.click(screen.getByText("Not now"));
      await ask();
      expect(screen.getByText("the page")).toBeTruthy();
    });
  });

  describe("a run that cannot find out what is there", () => {
    /** What cannot be read now, and for how many times. */
    let refused: Record<string, number>;
    beforeEach(async () => {
      refused = {};
      const getItem = AsyncStorage.getItem;
      vi.spyOn(AsyncStorage, "getItem").mockImplementation(async (key) => {
        if (refused[key]-- > 0) throw new Error("read failed");
        return getItem(key);
      });
      useFlagsStore.setState({ account: ["rtk"] });
    });
    const begin = async () => {
      start();
      await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
    };

    it("tells of the full dictionary as of any other file, and takes the rest", async () => {
      await AsyncStorage.removeItem("dict-db-full");
      await begin();
      refused["dict-db-full"] = Infinity;
      act(() => shown.current.triggerBackgroundDownloads());
      await waitFor(() => expect(jobs()).toMatchObject({ course: "ready", extended: "ready" }));
      await settle();
      expect(jobs()["full-dict"]).toBe("error");
      refused = {};
      await comeBack();
      await waitFor(async () => expect((await labels()).dict).toBe("new full"));
      expect(jobs()["full-dict"]).toBe("ready");
    });

    it.each(["course-db-version", "dict-db-full", "downloads-no-room"])(
      "goes on with what is missing after a return though %s cannot be read in the end",
      async (key) => {
        Object.assign(manifest, { strokes: 2, extended: 2 });
        const whole = device.served[FILES.strokes];
        device.served[FILES.strokes] = whole.subarray(0, 5000);
        let release = () => {};
        const held = new Promise<void>((resolve) => (release = resolve));
        device.whileDownloading = () =>
          device.downloads.at(-1) === FILES.extended ? held : Promise.resolve();
        await begin();
        act(() => shown.current.triggerBackgroundDownloads());
        await waitFor(() => expect(device.downloads).toContain(FILES.extended));
        expect(jobs()).toMatchObject({ course: "ready", strokes: "error" });
        device.served[FILES.strokes] = whole;
        await comeBack();
        refused[key] = 1;
        await act(async () => release());
        await waitFor(() => expect(jobs()).toMatchObject({ strokes: "ready", extended: "ready" }));
        expect(refused[key]).toBeLessThan(1);
      },
    );

    it("tells of it if that was asked for on mobile data", async () => {
      await AsyncStorage.removeItem("dict-db-full");
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      device.whileDownloading = () => held;
      device.onWifi = false;
      await begin();
      act(() => shown.current.triggerBackgroundDownloads());
      await waitFor(() => expect(jobs()["full-dict"]).toBe("deferred"));
      // The course is on its way, so the run goes on.
      await act(async () => shown.current.courseDownload!.startNow());
      await waitFor(() => expect(device.downloads).toEqual([FILES.course]));
      refused["dict-db-full"] = Infinity;
      await act(async () => shown.current.fullDownload!.startNow());
      await waitFor(() => expect(jobs()["full-dict"]).toBe("error"));
      refused = {};
      await act(async () => release());
      await comeBack();
      await waitFor(async () => expect((await labels()).dict).toBe("new full"));
    });
  });

  it("says in Settings that the recordings could not be downloaded, until they are there", async () => {
    const { default: SettingsScreen } = await import("@/app/(tabs)/settings");
    await AsyncStorage.removeItem("audio-db-version");
    const whole = device.served[FILES.audio];
    device.served[FILES.audio] = whole.subarray(0, 5000);
    start(<SettingsScreen />);
    await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
    act(() => shown.current.triggerBackgroundDownloads());
    await screen.findByText("Could not be loaded: Audio.");
    device.served[FILES.audio] = whole;
    fireEvent.click(screen.getByText("Try again"));
    await waitFor(async () => expect((await labels()).audio).toBe("new audio"));
    expect(screen.queryByText(/Could not be loaded/)).toBeNull();
  });

  it("says in Settings which files wait for Wi-Fi, and not of newer ones beside those in use", async () => {
    const { default: SettingsScreen } = await import("@/app/(tabs)/settings");
    await AsyncStorage.removeItem("audio-db-version");
    manifest.strokes = 2;
    device.onWifi = false;
    start(<SettingsScreen />);
    await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
    act(() => shown.current.triggerBackgroundDownloads());
    await screen.findByText("Will be downloaded once you are on Wi-Fi: Audio.");
    expect(jobs().strokes).toBe("deferred");
    expect(screen.queryByText("Try again")).toBeNull();
    device.onWifi = true;
    await comeBack();
    await waitFor(async () => expect((await labels()).audio).toBe("new audio"));
    expect(screen.queryByText(/once you are on Wi-Fi/)).toBeNull();
  });

  it("says nothing of it in Settings while an installed file is in use", async () => {
    const { default: SettingsScreen } = await import("@/app/(tabs)/settings");
    manifest.strokes = 2;
    device.served[FILES.strokes] = device.served[FILES.strokes].subarray(0, 5000);
    start(<SettingsScreen />);
    await waitFor(() => expect(shown.current.strokesDb).not.toBeNull());
    act(() => shown.current.triggerBackgroundDownloads());
    await waitFor(() => expect(jobs()).toMatchObject({ strokes: "error", extended: "ready" }));
    expect((await labels()).strokes).toBe("old strokes");
    expect(screen.queryByText(/Could not be loaded/)).toBeNull();
  });

  it("leaves the course on its way if an older request for the list fails", async () => {
    useFlagsStore.setState({ account: ["rtk"] });
    await AsyncStorage.removeItem("dict-db-full");
    const real = fetch;
    let fail = () => {};
    vi.stubGlobal("fetch", () => new Promise((_, reject) => (fail = () => reject(new Error("x")))));
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    device.whileDownloading = () => held;
    start();
    await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
    act(() => shown.current.triggerBackgroundDownloads());
    vi.stubGlobal("fetch", real);
    await comeBack();
    await waitFor(() => expect(device.downloads).toEqual([FILES.full]));
    await act(async () => fail());
    await settle();
    expect(jobs()).toMatchObject({ "full-dict": "downloading", course: "pending" });
    await act(async () => release());
    await waitFor(() => expect(jobs()).toMatchObject({ "full-dict": "ready", course: "ready" }));
  });

  it("tells of what is missing if the list of the files does not come, and not of the rest", async () => {
    const real = fetch;
    vi.stubGlobal("fetch", async () => Response.error());
    await AsyncStorage.multiRemove(["dict-db-full", "ext-db-version"]);
    start();
    await waitFor(() => expect(shown.current.strokesDb).not.toBeNull());
    act(() => shown.current.triggerBackgroundDownloads());
    await settle();
    expect(jobs()).toEqual({
      "full-dict": "error",
      audio: "ready",
      strokes: "ready",
      extended: "error",
    });
    vi.stubGlobal("fetch", real);
    await act(async () => shown.current.retryBackgroundDownloads());
    await waitFor(async () =>
      expect(await labels()).toMatchObject({ dict: "new full", extended: "new extended" }),
    );
  });

  it("opens what it can if a look at one of the files fails", async () => {
    const getItem = AsyncStorage.getItem;
    vi.spyOn(AsyncStorage, "getItem").mockImplementation(async (key) => {
      if (key === "audio-db-version") throw new Error("read failed");
      return getItem(key);
    });
    vi.stubGlobal("fetch", async () => Response.error());
    start();
    await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
    expect(await labels()).toMatchObject({ audio: null, strokes: "old strokes" });
  });
});

/** Another window that gives the databases up at once: with none, each open waits 300 ms. */
class OtherWindow {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  postMessage(message: { type: string }) {
    if (message.type === "please-release")
      queueMicrotask(() => this.onmessage?.({ data: { type: "released" } }));
  }
  close() {}
}

/** Values by key, and room for so many bytes of them. */
class ModelIndexedDb {
  readonly values = new Map<string, unknown>();
  room = Infinity;
  /** Ends the next writes with these. */
  failures: DOMException[] = [];
  /**
   * The ends of requests and transactions that are still to come. For one test: those that wait for
   * a faked timer never come once it puts that away.
   */
  static readonly underWay = new Set<() => void>();
  private later(end: () => void) {
    ModelIndexedDb.underWay.add(end);
    setTimeout(() => {
      ModelIndexedDb.underWay.delete(end);
      end();
    });
  }

  size = (values = this.values) =>
    [...values.values()].reduce<number>(
      (sum, value) => sum + ((value as Uint8Array).byteLength ?? 0),
      0,
    );

  open = () =>
    this.answer({
      transaction: (_: string, mode: string) => this.transaction(mode === "readwrite"),
      close() {},
    });

  private answer(result: unknown) {
    const request: Props = { result };
    this.later(() => request.onsuccess?.());
    return request;
  }

  /**
   * What it changes is done as it ends, to what is there by then: with a copy from its beginning
   * put back, one that only read would undo what another has stored meanwhile.
   */
  private transaction(writes: boolean) {
    const next = new Map(this.values);
    const changes: ((values: Map<string, unknown>) => void)[] = [];
    const change = (each: (values: Map<string, unknown>) => void) => {
      each(next);
      changes.push(each);
    };
    const tx: Props = { error: null, abort: () => (aborted = true) };
    let aborted = false;
    const store = {
      get: (key: string) => this.answer(next.get(key)),
      put: (value: unknown, key: string) => change((values) => values.set(key, value)),
      delete: (key: string | { lower: string; upper: string }) =>
        change((values) => {
          for (const each of [...values.keys()])
            if (typeof key === "string" ? each === key : each >= key.lower && each <= key.upper)
              values.delete(each);
        }),
      clear: () => change((values) => values.clear()),
    };
    this.later(() => {
      if (aborted) return tx.onabort?.();
      if (!writes) return tx.oncomplete?.();
      const failure = writes ? this.failures.shift() : undefined;
      const after = new Map(this.values);
      for (const each of changes) each(after);
      if (!failure && this.size(after) <= this.room) {
        this.values.clear();
        after.forEach((value, key) => this.values.set(key, value));
        return tx.oncomplete?.();
      }
      // A request that fails ends the transaction, which has no error of its own until then.
      tx.onerror?.();
      tx.error = failure ?? new DOMException("The quota has been exceeded.", "QuotaExceededError");
      tx.onabort?.();
    });
    return Object.assign(tx, { objectStore: () => store });
  }

  store(key: string, bytes: Uint8Array) {
    this.values.set(`${key}:meta`, { numChunks: 1, totalBytes: bytes.byteLength });
    this.values.set(`${key}:chunk:0`, bytes);
  }
}

describe("in a browser", () => {
  let idb: ModelIndexedDb;
  const returnToTab = async () => {
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    await settle();
  };

  beforeEach(async () => {
    Platform.OS = "web";
    vi.stubGlobal("BroadcastChannel", OtherWindow);
    vi.stubGlobal("IDBKeyRange", {
      bound: (lower: string, upper: string) => ({ lower, upper }),
    });
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    sessionStorage.clear();
    ModelIndexedDb.underWay.clear();
    idb = new ModelIndexedDb();
    vi.stubGlobal("indexedDB", idb);
    for (const key of ["dictionary", "dictionary-strokes", "dictionary-extended"])
      idb.store(key, new Uint8Array(databaseBytes(`old ${key}`)));
    await setStored(INSTALLED);
    await AsyncStorage.removeItem("audio-db-version");
  });

  it.each([
    ["of this version beside this one", DICT_VERSION, "beside"],
    // As the one that is published, whose version stays when it is brought up to date.
    ["of an older version beside this one", DICT_BASE_VERSION, "beside"],
    ["while the list of files is on its way", DICT_BASE_VERSION, "meanwhile"],
    ["that does not open on the return to this one", DICT_VERSION, "before"],
  ])(
    "begins no download again if another window brought a dictionary %s",
    async (_, version, when) => {
      // Or a newer one would be offered beside it.
      manifest.version = version;
      idb.values.clear();
      for (const key of Object.keys(INSTALLED)) await AsyncStorage.removeItem(key);
      const installed = new Uint8Array(databaseBytes("brought"));
      start(<DictDownloadGate>{THE_APP}</DictDownloadGate>);
      await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
      const real = fetch;
      vi.stubGlobal("fetch", async () => Promise.reject(new TypeError("Failed to fetch")));
      await act(() => shown.current.startDownload());
      expect(shown.current.downloadStatus.state).toBe("error");
      const bring = async () => {
        idb.store("dictionary", installed);
        await setStored({ ...INSTALLED, "dict-db-version": version });
      };
      vi.stubGlobal("fetch", async (url: string) => {
        if (when === "meanwhile") await bring();
        return real(url);
      });
      if (when !== "meanwhile") await bring();
      if (when === "before") {
        const open = vi.spyOn(sqlite, "deserializeDatabaseAsync");
        for (let i = 0; i < 2; i++) open.mockRejectedValueOnce(new Error("no memory"));
        const failed = { state: "error", message: "no memory" };
        await returnToTab();
        expect(shown.current.downloadStatus).toMatchObject(failed);
        await act(() => shown.current.retryManifest());
        expect(shown.current.downloadStatus).toMatchObject(failed);
      }
      await act(() => shown.current.retryManifest());
      expect(shown.current.downloadStatus.state).toBe(
        when === "before" ? "needs-download" : "ready",
      );
      if (when !== "before") expect((await labels()).dict).toBe("brought");
      expect(device.downloads).toEqual([]);
      expect(await AsyncStorage.getItem("dict-db-full")).toBe(INSTALLED["dict-db-full"]);
    },
  );

  /** After it the network is still gone. */
  const breakOffFirst = async () => {
    manifest.version = DICT_BASE_VERSION;
    idb.values.clear();
    for (const key of Object.keys(INSTALLED)) await AsyncStorage.removeItem(key);
    start(<DictDownloadGate>{THE_APP}</DictDownloadGate>);
    await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
    vi.stubGlobal("fetch", async () => Promise.reject(new TypeError("Failed to fetch")));
    await act(() => shown.current.startDownload());
    expect(shown.current.downloadStatus.state).toBe("error");
  };
  const bringFromElsewhere = () => {
    idb.store("dictionary", new Uint8Array(databaseBytes("brought")));
    return setStored({ ...INSTALLED, "dict-db-version": DICT_BASE_VERSION });
  };

  it("opens what another window brought without a connection", async () => {
    await breakOffFirst();
    await bringFromElsewhere();
    await act(() => shown.current.retryManifest());
    expect(shown.current.downloadStatus.state).toBe("ready");
    expect((await labels()).dict).toBe("brought");
  });

  it("says why, and downloads nothing, if it cannot tell whether there is a dictionary", async () => {
    const real = fetch;
    await breakOffFirst();
    await bringFromElsewhere();
    vi.stubGlobal("fetch", real);
    // Both for the look before the download and for the start that follows it.
    const getItem = vi.spyOn(AsyncStorage, "getItem").mockRejectedValue(new Error("no storage"));
    await act(() => shown.current.retryManifest());
    getItem.mockRestore();
    expect(shown.current.downloadStatus).toMatchObject({ state: "error", message: "no storage" });
    expect(device.downloads).toEqual([]);
    await act(() => shown.current.retryManifest());
    expect((await labels()).dict).toBe("brought");
  });

  it("names a file in the log that is found damaged as it is opened", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(sqlite, "deserializeDatabaseAsync").mockRejectedValueOnce(
      new Error("Error code 11: malformed database schema"),
    );
    await expect(loadWebDictDb()).rejects.toThrow(/malformed/);
    expect(log).toHaveBeenCalledWith(
      '[DB] The file "dictionary" is damaged.',
      expect.arrayContaining([expect.stringMatching(/ read dictionary, \d+ bytes$/)]),
    );
  });

  it("reads a file in one piece while another window stores a newer one", async () => {
    const storeInTwo = (label: string) => {
      const bytes = new Uint8Array(databaseBytes(label));
      const half = bytes.byteLength / 2;
      idb.values.set("dictionary:meta", { numChunks: 2, totalBytes: bytes.byteLength });
      idb.values.set("dictionary:chunk:0", bytes.slice(0, half));
      idb.values.set("dictionary:chunk:1", bytes.slice(half));
      return Buffer.from(bytes);
    };
    const newer = storeInTwo("newer");
    const older = storeInTwo("older");
    expect(newer.equals(older)).toBe(false);
    const { open } = idb;
    idb.open = () => {
      const request = open();
      const { transaction } = request.result as { transaction: (...args: string[]) => Props };
      const spied = (...args: string[]) => {
        const tx = transaction(...args);
        const store = (tx.objectStore as () => Props)();
        const get = (key: string) => {
          const answer = (store.get as (key: string) => unknown)(key);
          if (key === "dictionary:chunk:0") storeInTwo("newer");
          return answer;
        };
        return Object.assign(tx, { objectStore: () => ({ ...store, get }) });
      };
      return Object.assign(request, { result: { transaction: spied, close() {} } });
    };
    const deserialize = vi.spyOn(sqlite, "deserializeDatabaseAsync");
    await loadWebDictDb();
    // The marks of the journal are changed before it is opened.
    const read = Buffer.from(deserialize.mock.calls[0][0] as Uint8Array);
    older.fill(1, 18, 20);
    expect(read.equals(older)).toBe(true);
    expect(idb.values.get("dictionary:chunk:1")).toEqual(
      new Uint8Array(newer.subarray(newer.length / 2)),
    );
  });

  describe("before the network", () => {
    beforeEach(async () => {
      idb.store("dictionary-audio", new Uint8Array(databaseBytes("old audio")));
      await setStored({ "audio-db-version": DICT_VERSION });
    });
    opensWithoutTheNetwork("old dictionary", returnToTab, () =>
      vi.spyOn(sqlite, "deserializeDatabaseAsync").mockRejectedValueOnce(new Error("no memory")),
    );
  });

  describe("the course", () => {
    beforeEach(() => setStored({ "audio-db-version": DICT_VERSION }));
    beforeEach(() => idb.store("dictionary-audio", new Uint8Array(databaseBytes("old audio"))));
    followsTheFlag({
      comeBack: returnToTab,
      hold: (file) => {
        let release = () => {};
        const held = new Promise<void>((resolve) => (release = resolve));
        const real = fetch;
        vi.stubGlobal("fetch", async (url: string) => {
          const response = await real(url);
          if (url.endsWith(file)) await held;
          return response;
        });
        return release;
      },
      stored: () => [...idb.values.keys()].some((key) => key.startsWith("dictionary-course")),
    });
  });

  const nineBytes = (stream: ReadableStreamDefaultController) => stream.enqueue(new Uint8Array(9));
  it.each([
    ["more", async () => new Response(new ReadableStream({ start: nineBytes }))],
    ["at all", SILENT],
  ])("ends a download from which nothing %s comes, and downloads again", async (_, answer) => {
    await AsyncStorage.removeItem("dict-db-version");
    start(<DictDownloadGate>{THE_APP}</DictDownloadGate>);
    await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
    const real = fetch;
    vi.stubGlobal("fetch", answer);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    try {
      act(() => void shown.current.startDownload());
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(shown.current.downloadStatus.state).toBe("error");
    } finally {
      vi.useRealTimers();
    }
    vi.stubGlobal("fetch", real);
    fireEvent.click(screen.getByText("Retry"));
    // It was asked for already.
    await waitFor(() => expect(shown.current.downloadStatus.state).toBe("ready"));
    expect((await labels()).dict).toBe("new mini");
  });

  it("fetches a file that never opens once more, and again only on Try again", async () => {
    device.served[FILES.extended] = damagedBytes("schema");
    manifest.extended = 2;
    const fetched = () => device.downloads.filter((file) => file === FILES.extended).length;
    start();
    await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
    act(() => shown.current.triggerBackgroundDownloads());
    await waitFor(() => expect(jobs().extended).toBe("error"));
    await settle();
    for (let i = 0; i < 4; i++) {
      await returnToTab();
      await settle();
    }
    cleanup();
    start();
    await settle();
    act(() => shown.current.triggerBackgroundDownloads());
    await settle();
    expect(fetched()).toBe(2);
    await act(async () => shown.current.retryBackgroundDownloads());
    await settle();
    expect(fetched()).toBe(3);
    // A newer one has its tries as well.
    device.served[FILES.extended] = databaseBytes("newest extended");
    manifest.extended = 3;
    cleanup();
    start();
    await settle();
    act(() => shown.current.triggerBackgroundDownloads());
    await waitFor(async () => expect((await labels()).extended).toBe("newest extended"));
    expect(fetched()).toBe(4);
  });

  it("fetches a file again that does not open, on Try again", async () => {
    await setStored({ "audio-db-version": DICT_VERSION });
    idb.store("dictionary-audio", new Uint8Array(databaseBytes("old audio")));
    idb.store("dictionary-strokes", new Uint8Array(damagedBytes("schema")));
    start();
    await waitFor(() => expect(jobs().strokes).toBe("error"));
    act(() => shown.current.triggerBackgroundDownloads());
    await waitFor(async () => expect((await labels()).strokes).toBe("new strokes"));
    cleanup();
    start();
    await waitFor(async () => expect((await labels()).strokes).toBe("new strokes"));
    expect(device.downloads).toEqual([FILES.strokes]);
  });

  describe("from a host that has the files in parts", () => {
    const PART = 10_000;
    const partsIn = (file: string) => Math.ceil(device.served[file].length / PART);
    const allOf = (file: string) => Array.from({ length: partsIn(file) }, (_, i) => `${file}.${i}`);
    /** What it answers for a part, in place of the bytes. */
    let answers: Record<string, () => Response>;

    beforeEach(() => {
      answers = {};
      const whole = fetch;
      vi.stubGlobal("fetch", async (url: string) => {
        const name = path.basename(url);
        if (name === "dict-manifest.json") {
          const list = await (await whole(url)).json();
          const inParts = (file: string) => ({
            url: `https://example.com/files/${file}#parts=${PART}`,
            sizeBytes: device.served[file].length,
          });
          const [mini, full, audio] = [FILES.mini, FILES.full, FILES.audio].map(inParts);
          return Response.json({
            ...{ ...list, ...full, miniUrl: mini.url, miniSizeBytes: mini.sizeBytes },
            ...{ audioUrl: audio.url, audioSizeBytes: audio.sizeBytes },
            strokes: { ...list.strokes, ...inParts(FILES.strokes) },
            extended: { ...list.extended, ...inParts(FILES.extended) },
            course: { ...list.course, ...inParts(FILES.course) },
          });
        }
        device.downloads.push(name);
        const [, file, part] = /^(.*\.db)\.(\d+)$/.exec(name)!;
        const from = Number(part) * PART;
        return (
          answers[name]?.() ??
          new Response(new Uint8Array(device.served[file].subarray(from, from + PART)))
        );
      });
    });

    it("joins them, for each file", async () => {
      Object.assign(manifest, { strokes: 2, extended: 2 });
      await setStored({ "dict-db-full": "" });
      start();
      act(() => shown.current.triggerBackgroundDownloads());
      await waitFor(() => expect(jobs().extended).toBe("ready"));
      await settle();
      expect(await labels()).toEqual({
        dict: "new full",
        audio: "new audio",
        strokes: "new strokes",
        extended: "new extended",
      });
      const files = [FILES.full, FILES.audio, FILES.strokes, FILES.extended];
      expect(partsIn(FILES.full)).toBeGreaterThan(2);
      expect(device.downloads).toEqual(files.flatMap(allOf));
      expect(jobs().course).toBeUndefined();
    });

    it("joins the course too, with its flag, and goes on where that broke off", async () => {
      start();
      act(() => shown.current.triggerBackgroundDownloads());
      await waitFor(() => expect(jobs().extended).toBe("ready"));
      device.downloads = [];
      const [first, second, ...others] = allOf(FILES.course);
      answers[second] = () => new Response("Not found", { status: 404 });
      act(() => useFlagsStore.setState({ account: ["rtk"] }));
      await waitFor(() => expect(jobs().course).toBe("error"));
      await settle();
      expect(shown.current.course).toBeNull();
      expect(await hasInstalledCourseDb()).toBe(false);
      answers = {};
      act(() => shown.current.retryBackgroundDownloads());
      await waitFor(() =>
        expect(shown.current.course?.frames.get("一")?.keyword).toBe("new course"),
      );
      expect(new Set(device.downloads)).toEqual(new Set([first, second, ...others]));
      expect(device.downloads.filter((part) => part === first)).toHaveLength(1);
    });

    const cutShort = () =>
      new Response(new Uint8Array(device.served[FILES.mini].subarray(PART, 2 * PART - 1)));
    it.each([
      ["is not there", () => new Response("Not found", { status: 404 }), /status 404/],
      ["is cut short", cutShort, /did not arrive whole/],
      ["is too long", () => new Response(new Uint8Array(PART + 1)), /did not arrive whole/],
      ["is a page to sign in", () => new Response("<html>Sign in</html>"), /did not arrive whole/],
      [
        "breaks off",
        () => {
          throw new TypeError("Failed to fetch");
        },
        /^The download broke off/,
      ],
    ])("stores nothing if a part %s, and goes on there", async (_, answer, message) => {
      await AsyncStorage.removeItem("dict-db-version");
      const installed = new Map(idb.values);
      const second = `${FILES.mini}.1`;
      answers[second] = answer;
      start(<DictDownloadGate>{THE_APP}</DictDownloadGate>);
      await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
      await act(() => shown.current.startDownload());
      expect(shown.current.downloadStatus).toMatchObject({
        state: "error",
        message: expect.stringMatching(message),
      });
      expect(idb.values).toEqual(installed);
      expect(device.downloads).toEqual([`${FILES.mini}.0`, second]);

      answers = {};
      fireEvent.click(screen.getByText("Retry"));
      // It was asked for already.
      await waitFor(() => expect(shown.current.downloadStatus.state).toBe("ready"));
      expect((await labels()).dict).toBe("new mini");
      expect(device.downloads).toEqual([`${FILES.mini}.0`, second, ...allOf(FILES.mini).slice(1)]);
    });

    it("stores the right file if a second try begins while the first goes on", async () => {
      const list = await fetchManifest();
      const real = fetch;
      const waiting: (() => void)[] = [];
      vi.stubGlobal("fetch", async (url: string) => {
        if (!url.endsWith(".0")) await new Promise<void>((resolve) => waiting.push(resolve));
        return real(url);
      });
      const tries = [downloadDictionary(list)];
      await waitFor(() => expect(waiting).toHaveLength(1));
      tries.push(downloadDictionary(list));
      await waitFor(() => expect(waiting).toHaveLength(2));
      const both = Promise.all(tries);
      for (let i = 0; i < 2 * partsIn(FILES.mini); i++) {
        waiting.splice(0).forEach((goOn) => goOn());
        await settle();
      }
      await both;
      expect(Buffer.from(idb.values.get("dictionary:chunk:0") as Uint8Array)).toEqual(
        device.served[FILES.mini],
      );
    });

    it("tells how much has arrived, also of a try that broke off", async () => {
      const list = await fetchManifest();
      const size = device.served[FILES.mini].length;
      const seen: number[] = [];
      const note = (progress: number) => void seen.push(Math.round(progress * size));
      const last = `${FILES.mini}.${partsIn(FILES.mini) - 1}`;
      answers[last] = () => new Response(new Uint8Array(PART + 1));
      await expect(downloadDictionary(list, note)).rejects.toThrow(/did not arrive whole/);
      expect(seen).toEqual([0, PART, 2 * PART, size]);
      answers = {};
      seen.length = 0;
      await downloadDictionary(list, note);
      expect(seen).toEqual([2 * PART, size]);
    });

    it("starts over if there is a newer file by then", async () => {
      await AsyncStorage.removeItem("dict-db-version");
      answers[`${FILES.mini}.1`] = () => new Response("Not found", { status: 404 });
      start(<DictDownloadGate>{THE_APP}</DictDownloadGate>);
      await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
      await act(() => shown.current.startDownload());
      const newer = "dictionary-mini-newer.db";
      device.served[newer] = databaseBytes("newer mini");
      const real = fetch;
      vi.stubGlobal("fetch", async (url: string) => {
        const answer = await real(url);
        if (!url.endsWith(".json")) return answer;
        const miniUrl = `https://example.com/files/${newer}#parts=${PART}`;
        return Response.json({
          ...{ ...(await answer.json()), miniUrl },
          miniSizeBytes: device.served[newer].length,
        });
      });
      device.downloads = [];
      fireEvent.click(screen.getByText("Retry"));
      // It was asked for already.
      await waitFor(() => expect(shown.current.downloadStatus.state).toBe("ready"));
      expect((await labels()).dict).toBe("newer mini");
      expect(device.downloads).toEqual(allOf(newer));
    });

    it("asks again for a part that is refused, and for no other", async () => {
      manifest.strokes = 2;
      const second = `${FILES.strokes}.1`;
      let refusals = 2;
      answers[second] = () => {
        if (refusals-- > 0) return new Response("Too many requests", { status: 429 });
        const bytes = device.served[FILES.strokes].subarray(PART, 2 * PART);
        return new Response(new Uint8Array(bytes));
      };
      await setStored({ "audio-db-version": DICT_VERSION });
      idb.store("dictionary-audio", new Uint8Array(databaseBytes("old audio")));
      start();
      await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
      try {
        act(() => shown.current.triggerBackgroundDownloads());
        await act(() => vi.advanceTimersByTimeAsync(20_000));
      } finally {
        vi.useRealTimers();
      }
      await waitFor(async () => expect((await labels()).strokes).toBe("new strokes"));
      const [first, , ...rest] = allOf(FILES.strokes);
      expect(device.downloads).toEqual([first, second, second, second, ...rest]);
    });
  });

  it("keeps the version of a dictionary that is stored while the old one opens", async () => {
    await setStored({ "dict-db-version": DICT_BASE_VERSION });
    const open = sqlite.deserializeDatabaseAsync;
    let isOpening = false;
    let finish = () => {};
    vi.spyOn(sqlite, "deserializeDatabaseAsync").mockImplementationOnce(async (bytes) => {
      isOpening = true;
      await new Promise<void>((resolve) => (finish = resolve));
      return open(bytes);
    });
    start();
    await waitFor(() => expect(isOpening).toBe(true));
    await setStored({ "dict-db-version": DICT_VERSION + 1 });
    await act(async () => finish());
    await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
    expect(await getStoredDictVersion()).toBe(DICT_VERSION + 1);
  });

  it("downloads a file that there is no room for once, and says so", async () => {
    start();
    await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
    idb.room = idb.size();
    act(() => shown.current.triggerBackgroundDownloads());
    await settle();
    for (let i = 0; i < 3; i++) await returnToTab();
    // The browser drops the page of a tab in the background, and loads it again.
    cleanup();
    start();
    await settle();
    await returnToTab();
    expect(device.downloads).toEqual(["dictionary-audio.db"]);
    expect(jobs()).toMatchObject({ audio: "error", strokes: "ready", extended: "ready" });
    expect(device.alerts).toEqual([expect.stringContaining("Audio")]);
  });

  it("keeps the installed file if storing a new one breaks off", async () => {
    const installed = new Map(idb.values);
    manifest.strokes = 2;
    device.served["dictionary-strokes.db"] = databaseBytes("new strokes");
    vi.spyOn(Uint8Array.prototype, "slice").mockImplementation(() => {
      throw new RangeError("Array buffer allocation failed");
    });
    start();
    act(() => shown.current.triggerBackgroundDownloads());
    await waitFor(() => expect(jobs().extended).toBe("ready"));
    expect(idb.values).toEqual(installed);
    expect((await labels()).strokes).toBe("old dictionary-strokes");
    expect(device.alerts).toEqual([expect.stringContaining("Stroke order")]);
  });

  describe("when the browser fails to store a file though there is room", () => {
    const lost = () =>
      new DOMException("Connection to Indexed Database server lost", "UnknownError");
    async function startAndFail(failures: number) {
      idb.failures = Array.from({ length: failures }, lost);
      start();
      act(() => shown.current.triggerBackgroundDownloads());
      await waitFor(() => expect(jobs().audio).toBe("error"));
      await waitFor(() => expect(jobs().extended).toBe("ready"));
      expect(device.alerts).toEqual([]);
    }

    it("tries once more on the return to the tab", async () => {
      await startAndFail(1);
      await returnToTab();
      expect((await labels()).audio).toBe("new audio");
      expect(device.downloads).toHaveLength(2);
      expect(device.alerts).toEqual([]);
    });

    it("tries a later file of the same kind twice as well", async () => {
      await startAndFail(1);
      await returnToTab();
      await waitFor(() => expect(jobs().audio).toBe("ready"));
      cleanup();
      await AsyncStorage.removeItem("audio-db-version");
      await startAndFail(1);
      await returnToTab();
      await waitFor(() => expect(jobs().audio).toBe("ready"));
      expect(device.downloads).toHaveLength(4);
      expect(device.alerts).toEqual([]);
    });

    it("stops after the second time, and says what helps", async () => {
      await startAndFail(9);
      for (let i = 0; i < 3; i++) await returnToTab();
      expect(device.downloads).toHaveLength(2);
      expect(device.alerts).toEqual([
        expect.stringMatching(/^Download not stored: Audio: .*server lost.*new tab/),
      ]);
    });
  });

  it("does not repeat a download that there is no memory for", async () => {
    // Larger than the others, to be told from them.
    const audio = 1_000_000;
    device.served["dictionary-audio.db"] = Buffer.alloc(audio);
    const Bytes = Uint8Array;
    vi.stubGlobal(
      "Uint8Array",
      new Proxy(Bytes, {
        construct(target, args) {
          if (args[0] === audio) throw new RangeError("Array buffer allocation failed");
          return Reflect.construct(target, args);
        },
      }),
    );
    start();
    act(() => shown.current.triggerBackgroundDownloads());
    await waitFor(() => expect(jobs().extended).toBe("ready"));
    for (let i = 0; i < 2; i++) await returnToTab();
    expect(device.downloads).toEqual(["dictionary-audio.db"]);
    expect(device.alerts).toEqual([expect.stringContaining("new tab")]);
  });

  it("tells of it later if the page was dropped or out of view as the download ended", async () => {
    idb.room = idb.size();
    manifest.extended = 2;
    const served = fetch;
    vi.stubGlobal("fetch", (url: string) =>
      url.endsWith(FILES.extended) ? new Promise(() => {}) : served(url),
    );
    start();
    act(() => shown.current.triggerBackgroundDownloads());
    await waitFor(() => expect(jobs().extended).toBe("downloading"));
    expect(jobs().audio).toBe("error");
    expect(device.alerts).toEqual([]);

    cleanup();
    manifest.extended = 1;
    const inView = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    start();
    act(() => shown.current.triggerBackgroundDownloads());
    await waitFor(() => expect(jobs().extended).toBe("ready"));
    await settle();
    expect(device.alerts).toEqual([]);
    inView.mockReturnValue("visible");
    await returnToTab();
    await returnToTab();
    expect(device.alerts).toEqual([expect.stringMatching(/Audio: .*new tab/)]);
    expect(device.downloads).toEqual(["dictionary-audio.db"]);
  });

  it("tries again after a download that broke off", async () => {
    const served = device.served;
    device.served = {};
    start();
    act(() => shown.current.triggerBackgroundDownloads());
    await waitFor(() => expect(jobs().audio).toBe("error"));
    device.served = served;
    await returnToTab();
    await waitFor(async () => expect((await labels()).audio).toBe("new audio"));
    expect(device.alerts).toEqual([]);
  });

  it.each([
    ["an error page", () => Buffer.from("<html>Sign in to this network</html>".repeat(9))],
    ["a file that was cut off", (whole: Buffer) => whole.subarray(0, whole.length - 1)],
  ])("does not store %s, and tries again on the return to the tab", async (_, spoil) => {
    manifest.strokes = 2;
    const whole = device.served[FILES.strokes];
    device.served[FILES.strokes] = spoil(whole);
    start();
    act(() => shown.current.triggerBackgroundDownloads());
    await waitFor(() => expect(jobs().extended).toBe("ready"));
    expect(jobs().strokes).toBe("error");
    expect((await labels()).strokes).toBe("old dictionary-strokes");
    for (let i = 0; i < 2; i++) await returnToTab();
    expect(device.alerts).toEqual([]);
    device.served[FILES.strokes] = whole;
    await returnToTab();
    await waitFor(async () => expect((await labels()).strokes).toBe("new strokes"));
  });

  it("keeps the other files with the update of a dictionary older than the app wants", async () => {
    await setStored({ "dict-db-version": DICT_BASE_VERSION - 1 });
    start();
    await waitFor(() => expect(shown.current.downloadStatus.state).toBe("needs-download"));
    await act(() => shown.current.startDownload());
    await settle();
    expect(await labels()).toMatchObject({
      dict: "new full",
      strokes: "old dictionary-strokes",
      extended: "old dictionary-extended",
    });
    expect(device.downloads).toEqual(["dictionary.db"]);
  });

  describe("with a host that has the recordings in packs", () => {
    /** One word, 7, whose recording is one byte. */
    const PACK = new Uint8Array(new Uint32Array([1, 7, 1]).buffer);
    const pack = new Uint8Array([...PACK, 65]);
    let packs: { url: string; count: number } | undefined;
    let isOnline = true;
    beforeEach(() => {
      packs = { url: "https://example.com/files/audio-packs.a", count: 1 };
      isOnline = true;
      const others = fetch;
      vi.stubGlobal("fetch", async (url: string) => {
        if (!isOnline) throw new TypeError("Failed to fetch");
        const name = path.basename(url);
        if (name === "dict-manifest.json")
          return Response.json({ ...(await (await others(url)).json()), audioPacks: packs });
        if (!name.startsWith("audio-packs")) return others(url);
        device.downloads.push(name);
        return new Response(pack);
      });
    });
    const begin = async () => {
      start();
      act(() => shown.current.triggerBackgroundDownloads());
      await waitFor(() => expect(jobs().extended).toBe("ready"));
      await settle();
    };
    const play = async () => {
      const recording = await shown.current.recordings!.read(7);
      return recording && new TextDecoder().decode(recording);
    };
    const keys = (start: string) => [...idb.values.keys()].filter((key) => key.startsWith(start));

    /** Which nobody waits for who only wants to hear it. */
    const isKept = () => waitFor(() => expect(keys("audio-pack:")).toHaveLength(1));

    it("fetches no recording before one is played, and that once", async () => {
      await begin();
      expect(device.downloads).toEqual([]);
      expect([shown.current.audioDb, jobs().audio]).toEqual([null, undefined]);
      expect(shown.current.deleteAudioFile).toBeNull();
      expect([await play(), await play()]).toEqual(["A", "A"]);
      expect(device.downloads).toEqual(["audio-packs.a.0"]);
    });

    it("plays what it has at a start without a connection", async () => {
      await begin();
      await play();
      await isKept();
      cleanup();
      isOnline = false;
      start();
      await waitFor(() => expect(shown.current.recordings).not.toBeNull());
      expect(await play()).toBe("A");
    });

    it("drops what it kept once the recordings have another address", async () => {
      await begin();
      await play();
      await isKept();
      cleanup();
      packs = { url: "https://example.com/files/audio-packs.b", count: 1 };
      await begin();
      await waitFor(() => expect(keys("audio-pack:")).toEqual([]));
      expect(await play()).toBe("A");
      expect(device.downloads).toEqual(["audio-packs.a.0", "audio-packs.b.0"]);
    });

    it("fetches no pack before it is known whether that file is there", async () => {
      await begin();
      cleanup();
      device.downloads = [];
      idb.store("dictionary-audio", new Uint8Array(databaseBytes("old audio")));
      await setStored({ "audio-db-version": 1 });
      isOnline = false;
      const sources = new Set<unknown>();
      function Watch() {
        sources.add(useDatabase().recordings?.isFetched);
        return null;
      }
      start(<Watch />);
      await waitFor(() => expect(shown.current.audioDb).not.toBeNull());
      expect(sources).toEqual(new Set([undefined, false]));
    });

    it("can delete a file that does not open, and tries again if that failed", async () => {
      idb.store("dictionary-audio", new Uint8Array(100));
      await setStored({ "audio-db-version": 1 });
      await begin();
      expect(await play()).toBe("A");
      await isKept();
      idb.failures = [new DOMException("no", "UnknownError")];
      await act(() => shown.current.deleteAudioFile!().catch(() => {}));
      cleanup();
      await begin();
      expect(keys("dictionary-audio")).not.toEqual([]);
      await act(() => shown.current.deleteAudioFile!());
      expect(keys("dictionary-audio")).toEqual([]);
      expect(shown.current.deleteAudioFile).toBeNull();
    });

    it("leaves the recordings out of the size of an update, as they do not come with it", async () => {
      idb.store("dictionary-audio", new Uint8Array(databaseBytes("old audio")));
      await setStored({ "audio-db-version": 1 });
      const MB = 1024 * 1024;
      const update = {
        ...{ version: 99, url: "", sizeBytes: 100 * MB, miniSizeBytes: 30 * MB },
        ...{ audioSizeBytes: 200 * MB, audioVersion: 99 },
      };
      expect(await sizeOfUpdate({ ...update, audioPacks: packs })).toBe("100 MB");
      expect(await sizeOfUpdate(update)).toBe("300 MB");
      Platform.OS = "ios";
      fs.mkdirSync(path.join(device.root, "SQLite"));
      fs.writeFileSync(path.join(device.root, "SQLite", FILES.audio), databaseBytes("old audio"));
      expect(await sizeOfUpdate({ ...update, audioPacks: packs })).toBe("300 MB");
    });

    it("tells the first start how much follows, with the recordings where they come as a file", () => {
      const MB = 1024 * 1024;
      const whole = { version: 99, url: "full", sizeBytes: 100 * MB, miniSizeBytes: 30 * MB };
      const update = {
        ...{ ...whole, miniUrl: "small", audioUrl: "audio", audioSizeBytes: 200 * MB },
        strokes: { version: 1, url: "", sizeBytes: 20 * MB },
        extended: { version: 1, url: "", sizeBytes: 7 * MB },
      };
      expect(sizeOfRest({ ...update, audioPacks: packs })).toBe("127 MB");
      expect(sizeOfRest(update)).toBe("327 MB");
      Platform.OS = "ios";
      expect(sizeOfRest({ ...update, audioPacks: packs })).toBe("327 MB");
      // Without a small one the first start takes the full one itself.
      expect(sizeOfRest({ ...update, miniUrl: undefined })).toBe("227 MB");
      expect(sizeOfRest(whole)).toBeNull();
    });

    it("is of no account to a phone, which takes the whole file", async () => {
      Platform.OS = "ios";
      const dir = path.join(device.root, "SQLite");
      fs.mkdirSync(dir);
      for (const [file, label] of [
        ["dictionary.db", "mini"],
        ["dictionary-full.db", "full"],
        [FILES.strokes, "strokes"],
        [FILES.extended, "extended"],
      ])
        fs.writeFileSync(path.join(dir, file), databaseBytes(`old ${label}`));
      await begin();
      expect(device.downloads).toEqual([FILES.audio]);
      expect((await labels()).audio).toBe("new audio");
      expect(shown.current.recordings!.isFetched).toBe(false);
      expect(shown.current.deleteAudioFile).toBeNull();
      expect(await AsyncStorage.getItem("audio-packs")).toBeNull();
    });

    it("is forgotten with a reset, together with the packs", async () => {
      await begin();
      await play();
      await isKept();
      expect(await AsyncStorage.getItem("audio-packs")).not.toBeNull();
      await deleteDownloadedData();
      expect([await AsyncStorage.getItem("audio-packs"), idb.values.size]).toEqual([null, 0]);
    });

    it("says nothing in Settings of a file that does not open beside the packs", async () => {
      const { default: SettingsScreen } = await import("@/app/(tabs)/settings");
      idb.store("dictionary-audio", new Uint8Array(damagedBytes("schema")));
      await setStored({ "audio-db-version": 1 });
      start(<SettingsScreen />);
      await waitFor(() => expect(jobs().audio).toBe("error"));
      await waitFor(() => expect(shown.current.recordings).not.toBeNull());
      expect(screen.queryByText(/Could not be loaded/)).toBeNull();
    });

    it("goes on with a file that is there from before until it is deleted", async () => {
      idb.store("dictionary-audio", new Uint8Array(databaseBytes("old audio")));
      // Older than the published one, which is not fetched any more.
      await setStored({ "audio-db-version": 1 });
      await begin();
      expect((await labels()).audio).toBe("old audio");
      expect(device.downloads).toEqual([]);
      await act(() => shown.current.deleteAudioFile!());
      expect([shown.current.audioDb, keys("dictionary-audio")]).toEqual([null, []]);
      expect(await play()).toBe("A");
      cleanup();
      await begin();
      expect(device.downloads).toEqual(["audio-packs.a.0"]);
      expect(shown.current.audioDb).toBeNull();
    });

    it("offers in Settings to delete that file, and nothing without it", async () => {
      const { default: SettingsScreen } = await import("@/app/(tabs)/settings");
      idb.store("dictionary-audio", new Uint8Array(databaseBytes("old audio")));
      await setStored({ "audio-db-version": 1 });
      start(<SettingsScreen />);
      act(() => shown.current.triggerBackgroundDownloads());
      fireEvent.click(await screen.findByText("Delete the Recordings File"));
      await waitFor(() => expect(keys("dictionary-audio")).toEqual([]));
      expect(screen.queryByText("Delete the Recordings File")).toBeNull();
    });

    it("fetches the file with all of them if the host has no packs any more", async () => {
      await begin();
      cleanup();
      packs = undefined;
      await begin();
      await waitFor(() => expect(jobs().audio).toBe("ready"));
      expect(device.downloads).toEqual([FILES.audio]);
    });
  });

  it("tells of a damaged dictionary, and loads it again", async () => {
    idb.store("dictionary", new Uint8Array(damagedBytes()));
    await askDamaged();
    expect(screen.queryByText("Database Error")).toBeNull();
    fireEvent.click(screen.getByText("Load the dictionary again"));
    await waitFor(() => expect([...idb.values.keys()]).toEqual([]));
  });

  it("frees the room of every downloaded file on Reset Dictionary", async () => {
    const { default: SettingsScreen } = await import("@/app/(tabs)/settings");
    start(<SettingsScreen />);
    await waitFor(() => expect(shown.current.extendedDb).not.toBeNull());
    fireEvent.click(screen.getByText("Reset Dictionary"));
    await waitFor(() => expect([...idb.values.keys()]).toEqual([]));
  });
});
