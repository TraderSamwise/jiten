// @vitest-environment jsdom

/** The flags of an account over the real Clerk library. Only its server is made up. */
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ isPhone: true, Clerk: null as any }));
vi.mock("@/lib/env", () => ({ env: { CLERK_PUBLISHABLE_KEY: `pk_test_${btoa("a.b.dev$")}` } }));
vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove() {} }) } }));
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

/** `client` is what the server says, or undefined if it cannot be reached. */
async function start(client: unknown) {
  vi.stubGlobal("fetch", async (to: unknown) => {
    if (client === undefined) throw new TypeError("Network request failed");
    const path = String(to);
    const answer = path.includes("/environment")
      ? settings
      : path.includes("/tokens")
        ? { jwt }
        : { response: client, client: null };
    const headers = { "content-type": "application/json" };
    return new Response(JSON.stringify(answer), { headers });
  });
  h.Clerk = ((await import("@clerk/clerk-js/headless")) as any).Clerk;
  const { AuthProvider, useAuth } = await import("@/lib/auth");
  const { useAccountFlags } = await import("@/hooks/useAccountFlags");
  const { useFeature } = await import("@/stores/flags");
  const { default: storage } = await import("@react-native-async-storage/async-storage");
  await storage.setItem(KEY, STORED);
  const seen = { isLoaded: false, isOn: false };
  function Shell() {
    useAccountFlags();
    seen.isLoaded = useAuth().isLoaded;
    seen.isOn = useFeature("syosetu");
    return null;
  }
  render(
    <AuthProvider>
      <Shell />
    </AuthProvider>,
  );
  // Clerk tries again for about 40 seconds.
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(seen.isLoaded).toBe(true);
  return { isOn: seen.isOn, stored: await storage.getItem(KEY) };
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  for (const level of ["warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  ["on a phone", true],
  ["in a browser", false],
])("keeps them once Clerk has given up on its server, %s", async (_, isPhone) => {
  h.isPhone = isPhone;
  const browser = { userAgent: "Mozilla/5.0 Chrome/140", onLine: false };
  const navigator = isPhone ? { product: "ReactNative" } : browser;
  vi.stubGlobal("navigator", navigator);
  Object.defineProperty(window, "navigator", { value: navigator, configurable: true });
  document.cookie = `__session=${jwt}`;
  document.cookie = `__client_uat=${seconds}`;
  expect(await start(undefined)).toEqual({ isOn: true, stored: STORED });
});

it.each([
  ["has them", client([session]), true],
  ["is signed out", client([]), false],
  ["was never signed in", null, false],
])("goes by the server if the account %s", async (_, answer, isOn) => {
  h.isPhone = true;
  const navigator = { product: "ReactNative" };
  vi.stubGlobal("navigator", navigator);
  Object.defineProperty(window, "navigator", { value: navigator, configurable: true });
  expect(await start(answer)).toEqual({ isOn, stored: isOn ? STORED : null });
});
