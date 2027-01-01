// @vitest-environment jsdom

/** What the app takes from the real Clerk library, mostly flags. Only its server is made up. */
import { createRequire } from "module";
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  isPhone: true,
  Clerk: null as any,
  /** Tells the app that it is in view again. */
  comeBack: (_state: string) => {},
  signOut: async () => {},
  /** Whether the app was taken away after it had been there. */
  wasGone: false,
  /** What the app says of who is signed in. */
  seen: {
    isLoaded: false,
    isOn: false,
    isConfirmed: false,
    isSignedOut: false,
    userId: null as string | null,
  },
}));
vi.mock("@/lib/env", () => ({ env: { CLERK_PUBLISHABLE_KEY: `pk_test_${btoa("a.b.dev$")}` } }));
vi.mock("react-native", () => ({
  AppState: {
    addEventListener: (_: string, listen: typeof h.comeBack) => {
      h.comeBack = listen;
      return { remove() {} };
    },
  },
}));
vi.mock("@clerk/clerk-expo/token-cache", () => ({ tokenCache: {} }));
vi.mock("@clerk/clerk-expo", async () => {
  const clerk = await vi.importActual<any>("@clerk/clerk-react");
  // As the one for Expo does.
  const ClerkProvider = ({ publishableKey, children }: any) => (
    <clerk.ClerkProvider
      publishableKey={publishableKey}
      Clerk={new h.Clerk(publishableKey)}
      standardBrowser={!h.isPhone}
    >
      {children}
    </clerk.ClerkProvider>
  );
  return { ...clerk, ClerkProvider };
});

const KEY = "account-flags";
const STORED = JSON.stringify({ flags: { syosetu: true } });
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const dates = { created_at: Date.now(), updated_at: Date.now() };
const seconds = Math.floor(Date.now() / 1000);
const claims = { sub: "ann", sid: "s1", iat: seconds, nbf: seconds - 5, exp: seconds + 600 };
const jwt = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ ...claims, iss: "x" })}.c2ln`;
const session = {
  ...dates,
  object: "session",
  id: "s1",
  status: "active",
  last_active_at: Date.now(),
  expire_at: Date.now() + 1e9,
  abandon_at: Date.now() + 1e9,
  last_active_token: { object: "token", jwt },
  public_user_data: {},
  user: {
    ...dates,
    object: "user",
    id: "ann",
    public_metadata: { flags: { syosetu: true } },
  },
};
const client = (sessions: unknown[]) => ({
  ...dates,
  object: "client",
  id: "c",
  sessions,
  last_active_session_id: sessions.length ? "s1" : null,
});
const settings = {
  auth_config: {},
  display_config: { object: "display_config", id: "display" },
  user_settings: { attributes: {}, social: {}, sign_in: {}, sign_up: {} },
  organization_settings: {},
  commerce_settings: { billing: { user: {}, organization: {} } },
};

const load = createRequire(import.meta.url);
/** Clerk keeps what it knows in its modules, so each test gets them anew. */
function loadClerk() {
  for (const file of Object.keys(load.cache))
    if (/@clerk\/(clerk-js|shared)\//.test(file)) delete load.cache[file];
  return load("@clerk/clerk-js/headless").Clerk;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const { setTimeout: afterRealTime } = globalThis;
/** Longer than any machine takes, so that a test whose clock does not wait for it fails on all. */
const HASH_MS = 60;
/** The keys that Clerk has the browser hash, which takes real time. */
let hashes: Promise<unknown>[] = [];
/** Lets time pass, but not while a key is hashed: the clock of the test would run ahead of it. */
const pass = (ms: number) =>
  act(async () => {
    await Promise.allSettled(hashes);
    await vi.advanceTimersByTimeAsync(ms);
    await new Promise((resolve) => setImmediate(resolve));
  });

const unreachable = () => {
  throw new TypeError("Network request failed");
};
const failing = () => json({ errors: [{ code: "internal", message: "x" }] }, 500);
type Answer = (path: string) => Response;

/** With what the server answers when it is asked for the client, and for the app's settings. */
async function start(ofClient: Answer, ofSettings: Answer = () => json(settings)) {
  vi.stubGlobal("fetch", async (to: unknown) => {
    const path = String(to);
    if (path.includes("/environment")) return ofSettings(path);
    const answer = ofClient(path);
    return path.includes("/tokens") ? json({ jwt }) : answer;
  });
  h.Clerk = loadClerk();
  const { AuthProvider, useAuth, useIsAccountConfirmed, useIsSignedOut } =
    await import("@/lib/auth");
  const { useAccountFlags } = await import("@/hooks/useAccountFlags");
  const { useFeature } = await import("@/stores/flags");
  const { default: storage } = await import("@react-native-async-storage/async-storage");
  await storage.setItem(KEY, STORED);
  const { seen } = h;
  Object.assign(seen, { isLoaded: false, isOn: false, isConfirmed: false, userId: null });
  function Shell() {
    useAccountFlags();
    const { isLoaded, userId, signOut } = useAuth();
    h.signOut = signOut;
    h.wasGone ||= seen.isLoaded && !isLoaded;
    Object.assign(seen, { isLoaded, userId, isConfirmed: useIsAccountConfirmed() });
    seen.isSignedOut = useIsSignedOut();
    seen.isOn = useFeature("syosetu");
    return null;
  }
  render(
    <AuthProvider>
      <Shell />
    </AuthProvider>,
  );
  // Clerk tries again for a while.
  for (let step = 0; step < 400 && !seen.isLoaded; step++) await pass(500);
  await pass(5_000);
  expect(seen.isLoaded).toBe(true);
  return { isOn: seen.isOn, stored: await storage.getItem(KEY) };
}

beforeEach(() => {
  vi.resetModules();
  hashes = [];
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, "digest").mockImplementation((...key) => {
    const hash = new Promise((resolve) => afterRealTime(resolve, HASH_MS)).then(() =>
      digest(...key),
    );
    hashes.push(hash);
    return hash;
  });
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  for (const level of ["warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function openOn(device: "phone" | "browser" | "offline browser") {
  h.isPhone = device === "phone";
  const browser = { userAgent: "Mozilla/5.0 Chrome/140", onLine: device === "browser" };
  const navigator = h.isPhone ? { product: "ReactNative" } : browser;
  vi.stubGlobal("navigator", navigator);
  Object.defineProperty(window, "navigator", { value: navigator, configurable: true });
}

it.each([
  ["phone", "neither answer comes", unreachable, unreachable],
  ["phone", "only the settings come", unreachable, undefined],
  ["offline browser", "neither answer comes", unreachable, unreachable],
  ["offline browser", "only the settings come", unreachable, undefined],
  ["browser", "neither answer comes", unreachable, unreachable],
  ["browser", "the server fails", failing, failing],
  ["browser", "only the settings come", failing, undefined],
] as const)("keeps them in a %s if %s", async (device, _, ofClient, ofSettings) => {
  openOn(device);
  document.cookie = `__session=${jwt}`;
  document.cookie = `__client_uat=${seconds}`;
  expect(await start(ofClient, ofSettings)).toEqual({ isOn: true, stored: STORED });
});

it.each([
  ["has them", [session], true],
  ["is signed out", [], false],
])("goes by the server if the account %s", async (_, sessions, isOn) => {
  openOn("phone");
  const stored = isOn ? STORED : null;
  expect(await start(() => json({ response: client(sessions) }))).toEqual({ isOn, stored });
});

it.each([
  ["phone", "there is no connection", unreachable, unreachable, false],
  ["offline browser", "there is no connection", unreachable, unreachable, false],
  ["browser", "the server cannot be reached", unreachable, unreachable, false],
  ["phone", "only the settings come", unreachable, undefined, false],
  ["offline browser", "only the settings come", unreachable, undefined, false],
  ["phone", "the session has expired", () => json({ response: client([]) }), undefined, true],
  ["browser", "the session has expired", () => json({ response: client([]) }), undefined, true],
  ["phone", "the client is gone as well", () => json({ response: null }), undefined, true],
  ["browser", "the client is gone as well", () => json({ response: null }), undefined, true],
  [
    "phone",
    "only the answer that it is gone comes",
    () => json({ response: null }),
    unreachable,
    true,
  ],
  ["phone", "somebody is there", () => json({ response: client([session]) }), undefined, false],
] as const)(
  "says in a %s whether nobody is signed in if %s",
  async (device, _, ofClient, ofSettings, is) => {
    openOn(device);
    // Those of a test before: Clerk makes up a user from them where the server does not answer.
    for (const cookie of document.cookie.split("; "))
      document.cookie = `${cookie.split("=")[0]}=; max-age=0`;
    await start(ofClient, ofSettings);
    expect(h.seen.isSignedOut).toBe(is);
  },
);

/** Tells Clerk nothing new but who has answered, and it is older than what Clerk made up. */
const sameSession = {
  ...session,
  updated_at: Date.now() - 60_000,
  last_active_organization_id: null,
  factor_verification_age: null,
  user: { ...session.user, updated_at: Date.now() - 60_000 },
};

it.each([
  ["the same account is signed in", [sameSession], "ann"],
  ["nobody is signed in", [], null],
])("confirms the account only once the server says that %s", async (_, sessions, userId) => {
  openOn("browser");
  document.cookie = `__session=${jwt}`;
  document.cookie = `__client_uat=${seconds}`;
  let answer: Answer = failing;
  await start((path) => answer(path));
  expect(h.seen).toMatchObject({ userId: "ann", isConfirmed: false });
  answer = () => json({ response: sameSession.user, client: client(sessions) });
  h.comeBack("active");
  for (let step = 0; step < 20; step++) await pass(500);
  const isSignedOut = !userId;
  expect(h.seen).toMatchObject({ userId, isConfirmed: true, isOn: !!userId, isSignedOut });
  const { default: storage } = await import("@react-native-async-storage/async-storage");
  expect(await storage.getItem(KEY)).toBe(userId && STORED);
});

it.each([
  ["works", () => json({ response: client([]) }), null],
  ["fails", failing, "ann"],
])("keeps the app on the screen if a sign-out %s", async (_, answer, userId) => {
  openOn("phone");
  let ofClient: Answer = () => json({ response: client([sameSession]) });
  await start((path) => ofClient(path));
  h.wasGone = false;
  ofClient = answer;
  const isDone = h.signOut().then(
    () => true,
    () => false,
  );
  for (let step = 0; step < 100; step++) await pass(500);
  expect(await isDone).toBe(!userId);
  expect(h.seen).toMatchObject({ userId, isOn: !!userId, isSignedOut: !userId });
  expect(h.wasGone).toBe(false);
  const { default: storage } = await import("@react-native-async-storage/async-storage");
  expect(await storage.getItem(KEY)).toBe(userId && STORED);
});

it("keeps no flags of an account whose sign-out the server refuses, as its session is gone", async () => {
  openOn("browser");
  document.cookie = `__session=${jwt}`;
  document.cookie = `__client_uat=${seconds}`;
  let answer: Answer = failing;
  expect(await start((path) => answer(path))).toEqual({ isOn: true, stored: STORED });
  answer = (path) =>
    path.includes("/sessions") ? json({ errors: [{ code: "x", message: "x" }] }, 401) : failing();
  let isOver = false;
  void h.signOut().then(() => (isOver = true));
  for (let step = 0; step < 400; step++) await pass(500);
  expect(isOver).toBe(true);
  expect(h.seen).toMatchObject({ userId: null, isOn: false });
  const { default: storage } = await import("@react-native-async-storage/async-storage");
  expect(await storage.getItem(KEY)).toBeNull();
});
