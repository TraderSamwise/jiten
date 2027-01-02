// @vitest-environment jsdom
import React from "react";
import { render, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  storage: new Map<string, string>(),
  clerk: { isLoaded: true, isSignedIn: true, userId: "ann" as string | null | undefined },
  signOut: async () => {},
  setActive: async (_: object) => {},
  /** The session token of whoever is signed in at that moment. */
  token: null as string | null,
  env: { CLERK_PUBLISHABLE_KEY: "key" },
  /** What Clerk is given to keep its session in. */
  sessions: null as any,
  secureStore: new Map<string, string>(),
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => h.storage.get(key) ?? null,
    setItem: async (key: string, value: string) => void h.storage.set(key, value),
    removeItem: async (key: string) => void h.storage.delete(key),
  },
}));
vi.mock("./env", () => ({ env: h.env }));
vi.mock("@/lib/env", () => ({ env: h.env }));
vi.mock("@clerk/clerk-expo/token-cache", () => ({
  tokenCache: {
    getToken: async (name: string) => h.secureStore.get(name) ?? null,
    saveToken: async (name: string, token: string) => {
      // As expo-secure-store has it.
      if (!/^[\w.-]+$/.test(name)) throw new Error("Invalid key provided to SecureStore.");
      h.secureStore.set(name, token);
    },
  },
}));
vi.mock("@clerk/clerk-expo", () => ({
  ClerkProvider: (props: any) => ((h.sessions = props.tokenCache), null),
  useUser: () => ({ user: null }),
  useClerk: () => ({ user: h.clerk.userId && { id: h.clerk.userId }, setActive: h.setActive }),
  useAuth: () => ({ ...h.clerk, signOut: () => h.signOut(), getToken: async () => h.token }),
}));

import { sessionTokenOf } from "@/test/session-token";
import { AuthProvider, useAuth } from "./auth";
import { getCloudAccess } from "./turso-token";

const KEY = "turso_token_ann";

beforeEach(() => {
  h.storage.clear();
  h.storage.set(KEY, "t").set("turso_token_ben", "t").set("settings", "{}");
  Object.assign(h.clerk, { isLoaded: true, isSignedIn: true, userId: "ann" });
  h.signOut = async () => {};
});

it("ends the access to the account's data with a sign-out, and nothing else", async () => {
  const { result } = renderHook(() => useAuth());
  // Clerk can load the page anew, and then nothing after it runs.
  let during: string[] = [];
  h.signOut = async () => void (during = [...h.storage.keys()]);
  await result.current.signOut();
  expect(during).toEqual(["turso_token_ben", "settings"]);
  expect([...h.storage.keys()]).toEqual(["turso_token_ben", "settings"]);
});

it("also ends an access that was set up anew during the sign-out", async () => {
  const { result } = renderHook(() => useAuth());
  h.signOut = async () => void h.storage.set(KEY, "late");
  await result.current.signOut();
  expect(h.storage.has(KEY)).toBe(false);
});

it("does not store a token that was asked for before the sign-out", async () => {
  h.storage.delete(KEY);
  let answer!: (response: Response) => void;
  vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => (answer = resolve)));
  const access = getCloudAccess("ann", async () => sessionTokenOf("ann"), "");
  await vi.waitFor(() => expect(answer).toBeDefined());
  const { result } = renderHook(() => useAuth());
  await result.current.signOut();
  answer(new Response(JSON.stringify({ jwt: "late", url: "libsql://ann" })));
  await access;
  expect(h.storage.has(KEY)).toBe(false);
});

it("gives a session token only to the account that it is of", async () => {
  const { result } = renderHook(() => useAuth());
  for (const [token, given] of [
    [sessionTokenOf("ann"), sessionTokenOf("ann")],
    [sessionTokenOf("ben"), null],
    ["no token", null],
    [null, null],
  ]) {
    h.token = token;
    expect(await result.current.getToken()).toBe(given);
  }
});

it.each([
  [401, true],
  [404, true],
  [500, false],
])("ends the session here if the server has none any more (%i: %s)", async (status, isOver) => {
  const setActive = vi.spyOn(h, "setActive");
  h.signOut = async () => {
    throw Object.assign(new Error("refused"), { status });
  };
  const { result } = renderHook(() => useAuth());
  const leaving = result.current.signOut();
  if (isOver) await leaving;
  else await expect(leaving).rejects.toThrow("refused");
  expect(setActive.mock.calls).toEqual(isOver ? [[{ session: null }]] : []);
  setActive.mockRestore();
});

it("keeps it while the session is out of reach or ends by itself", async () => {
  const { rerender } = renderHook(() => useAuth());
  for (const state of [
    { isLoaded: false, isSignedIn: undefined, userId: undefined },
    { isLoaded: true, isSignedIn: false, userId: null },
    { isLoaded: true, isSignedIn: true, userId: "ann" },
  ]) {
    Object.assign(h.clerk, state);
    rerender();
  }
  expect(h.storage.has(KEY)).toBe(true);
});

it("keeps a session of Clerk's to the instance that it is from", async () => {
  const NAME = "__clerk_client_jwt";
  const setInstance = (host: string) =>
    (h.env.CLERK_PUBLISHABLE_KEY = `pk_test_${btoa(`${host}$`)}`);
  // As builds that knew one instance stored it.
  h.secureStore.set(NAME, "of an older build");
  render(<AuthProvider>{null}</AuthProvider>);
  setInstance("some-name-12.clerk.accounts.dev");
  expect(await h.sessions.getToken(NAME)).toBeNull();
  await h.sessions.saveToken(NAME, "development");
  setInstance("clerk.example.com");
  expect(await h.sessions.getToken(NAME)).toBeNull();
  await h.sessions.saveToken(NAME, "production");
  expect(await h.sessions.getToken(NAME)).toBe("production");
  setInstance("some-name-12.clerk.accounts.dev");
  expect(await h.sessions.getToken(NAME)).toBe("development");
});

it("keeps no flags of the account for a start without a connection", async () => {
  h.storage.set("account-flags", "{}");
  const { result } = renderHook(() => useAuth());
  let during = true;
  h.signOut = async () => void (during = h.storage.has("account-flags"));
  await result.current.signOut();
  expect(during).toBe(false);
});
