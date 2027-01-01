// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDataOwner } from "@/db/data-owner";
import { createTestDb } from "@/test/test-db";

type Db = ReturnType<typeof createTestDb>;
const h = vi.hoisted(() => ({
  OS: "ios",
  db: null as unknown,
  auth: { isSignedIn: false, isSignedOut: true },
  isFocused: true,
  segments: [] as string[],
  downloads: [] as { state: string }[],
  homeBar: 34,
  push: (_: string) => {},
  told: [] as string[],
}));
vi.mock("react-native", async () => {
  const web = await vi.importActual<any>("react-native-web");
  const Platform = Object.create(web.Platform, { OS: { get: () => h.OS } });
  return { ...web, Platform };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: h.homeBar }),
}));
vi.mock("expo-router", () => ({
  useRouter: () => ({ push: h.push }),
  useSegments: () => h.segments,
}));
vi.mock("@/lib/icons", () => ({ X: () => <svg /> }));
vi.mock("@/lib/announce", () => ({
  announce: (message: string) => (h.told.push(message), () => {}),
}));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => h.isFocused }));
vi.mock("@/lib/auth", () => ({
  useAuth: () => h.auth,
  useIsSignedOut: () => h.auth.isSignedOut,
}));
vi.mock("@/db/user-provider", () => ({ useUserDb: () => h.db }));
vi.mock("@/db/provider", () => ({ useDatabase: () => ({ backgroundStatus: h.downloads }) }));

const SAYS = "You are signed out. Your lists and progress are kept on this device.";
const notice = () => screen.queryByRole("button", { name: `${SAYS} Sign in` });
const close = () => fireEvent.click(screen.getByRole("button", { name: "Close" }));

let Notice: React.ComponentType;
/** The app is started. In a browser `isReload` is the same tab once more. */
async function start({ OS = h.OS, isReload = false } = {}) {
  cleanup();
  vi.resetModules();
  h.OS = OS;
  if (!isReload) sessionStorage.clear();
  ({ SignedOutNotice: Notice } = await import("./SignedOutNotice"));
  return mount();
}

/** The pages are built, as anew for another account. Gives what changes around the notice. */
async function mount() {
  cleanup();
  const { rerender } = render(<Notice />);
  const settle = () => act(() => new Promise<void>((done) => setTimeout(done, 20)));
  await settle();
  return async (change: Partial<typeof h> = {}) => {
    Object.assign(h, change);
    rerender(<Notice />);
    await settle();
  };
}

beforeEach(async () => {
  const db = createTestDb();
  await setDataOwner(db as Db, "ann");
  Object.assign(h, {
    db,
    auth: { isSignedIn: false, isSignedOut: true },
    isFocused: true,
    segments: ["(tabs)", "lists"],
    downloads: [],
    homeBar: 34,
    push: vi.fn(),
    told: [],
  });
});
afterEach(cleanup);

describe.each(["ios", "android", "web"])("the notice of an expired sign-in (%s)", (OS) => {
  it("leads to the sign-in, and says that nothing is lost", async () => {
    await start({ OS });
    fireEvent.click(notice()!);
    expect(h.push).toHaveBeenCalledWith("/sign-in");
    expect(h.told).toEqual([SAYS]);
  });

  it("stays until it is closed, and then is gone until the next time", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const go = await start({ OS });
    act(() => void vi.advanceTimersByTime(3_600_000));
    vi.useRealTimers();
    expect(notice()).not.toBeNull();
    close();
    expect(notice()).toBeNull();
    await go({ segments: ["(tabs)", "reader"] });
    expect(notice()).toBeNull();
    await mount();
    expect(notice()).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("comes again if a later sign-in expires", async () => {
    const go = await start({ OS });
    close();
    await go({ auth: { isSignedIn: true, isSignedOut: false } });
    h.auth = { isSignedIn: false, isSignedOut: true };
    await mount();
    expect(notice()).not.toBeNull();
  });
});

it.each([
  ["a book", ["(tabs)", "reader", "[bookId]"]],
  ["a study session", ["(tabs)", "lists", "study"]],
  ["a game", ["(tabs)", "lists", "fill-blank"]],
  ["a lesson", ["(tabs)", "learn", "node"]],
  ["the sign-in", ["sign-in"]],
])("leaves %s alone, and is there again after it, told once", async (_, segments) => {
  const go = await start({ OS: "ios" });
  await go({ segments });
  expect(notice()).toBeNull();
  await go({ segments: ["(tabs)", "lists"] });
  expect(notice()).not.toBeNull();
  expect(h.told).toEqual([SAYS]);
});

it("is told only once it can be seen", async () => {
  h.segments = ["(tabs)", "reader", "[bookId]"];
  const go = await start({ OS: "web" });
  expect(h.told).toEqual([]);
  await go({ segments: ["(tabs)", "reader"] });
  expect(h.told).toEqual([SAYS]);
});

it.each<[string, () => unknown]>([
  ["nobody was ever signed in", () => (h.db = createTestDb())],
  ["somebody is signed in", () => (h.auth = { isSignedIn: true, isSignedOut: false })],
  ["it is not known, as without a connection", () => (h.auth.isSignedOut = false)],
  ["its tabs are not on the screen", () => (h.isFocused = false)],
])("is not there if %s", async (_, set) => {
  set();
  await start({ OS: "ios" });
  expect(notice()).toBeNull();
  expect(h.told).toEqual([]);
});

it("gives way to a download only where the download is shown in its place", async () => {
  const go = await start({ OS: "ios" });
  await go({ downloads: [{ state: "downloading" }] });
  expect(notice()).not.toBeNull();
  await go({ homeBar: 0 });
  expect(notice()).toBeNull();
  await go({ downloads: [] });
  expect(notice()).not.toBeNull();
});

it("stays closed in a browser tab that is loaded again, but not in a new one", async () => {
  await start({ OS: "web" });
  close();
  await start({ isReload: true });
  expect(notice()).toBeNull();
  await start();
  expect(notice()).not.toBeNull();
});
