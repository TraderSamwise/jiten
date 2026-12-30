// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  storage: new Map<string, string>(),
  clerk: { isConfirmed: false, userId: null as string | null },
  user: null as null | { publicMetadata: unknown; reload: () => Promise<unknown> },
  onChange: new Set<(state: string) => void>(),
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => h.storage.get(key) ?? null,
    setItem: async (key: string, value: string) => void h.storage.set(key, value),
    removeItem: async (key: string) => void h.storage.delete(key),
  },
}));
vi.mock("react-native", () => ({
  AppState: {
    addEventListener: (_: string, tell: (state: string) => void) => {
      h.onChange.add(tell);
      return { remove: () => h.onChange.delete(tell) };
    },
  },
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => h.clerk,
  useUser: () => ({ user: h.user }),
  useIsAccountConfirmed: () => h.clerk.isConfirmed,
}));

import { EVERYONE } from "@/lib/flags";
import { isFeatureOn, useFeature, useFlagsStore } from "@/stores/flags";
import { useAccountFlags } from "./useAccountFlags";

const KEY = "account-flags";
const RTK = { flags: { rtk: true } };
const userWith = (publicMetadata: unknown, fresh: unknown = publicMetadata) => ({
  publicMetadata,
  reload: async () => ({ publicMetadata: fresh }),
});
/** What a page sees each time it is drawn, once the flags are known. */
let frames: boolean[];
const start = () =>
  renderHook(() => {
    const isKnown = useAccountFlags();
    const isOn = useFeature("rtk");
    if (isKnown) frames.push(isOn);
    return isKnown;
  });
const settle = () => act(async () => {});
const comeBack = () => act(async () => h.onChange.forEach((tell) => tell("active")));

beforeEach(() => {
  h.storage.clear();
  h.clerk = { isConfirmed: false, userId: null };
  h.user = null;
  useFlagsStore.setState({ account: [] });
  frames = [];
});
afterEach(() => {
  cleanup();
  EVERYONE.rtk = false;
});

it("has the account's flags in the first frame, and keeps them for the next start", () => {
  h.clerk = { isConfirmed: true, userId: "ann" };
  h.user = userWith({ flags: { rtk: true, syosetu: "true", other: true } });
  start();
  expect(new Set(frames)).toEqual(new Set([true]));
  expect(isFeatureOn("syosetu")).toBe(false);
  expect(JSON.parse(h.storage.get(KEY)!)).toEqual(RTK);
});

it("has them in the first frame without a connection", async () => {
  h.storage.set(KEY, JSON.stringify(RTK));
  const { result } = start();
  expect(result.current).toBe(false);
  await settle();
  expect(new Set(frames)).toEqual(new Set([true]));
});

it.each([
  ["nobody is signed in", null, null],
  ["it is another account", "ben", userWith({})],
])("drops them once Clerk says that %s", async (_, userId, user) => {
  h.storage.set(KEY, JSON.stringify(RTK));
  const { rerender } = start();
  await settle();
  h.clerk = { isConfirmed: true, userId };
  h.user = user;
  rerender();
  await settle();
  expect(isFeatureOn("rtk")).toBe(false);
  expect(h.storage.has(KEY)).toBe(false);
});

it("keeps them beside a user that Clerk has made up without its server", async () => {
  h.storage.set(KEY, JSON.stringify(RTK));
  h.clerk = { isConfirmed: false, userId: "ann" };
  h.user = { publicMetadata: {}, reload: async () => ({ publicMetadata: {} }) };
  start();
  await settle();
  await comeBack();
  expect(new Set(frames)).toEqual(new Set([true]));
  expect(h.storage.has(KEY)).toBe(true);
});

it("drops them for a user who has left, though the server is not heard", async () => {
  h.clerk = { isConfirmed: true, userId: "ann" };
  h.user = userWith(RTK);
  const { rerender } = start();
  h.clerk = { isConfirmed: false, userId: null };
  h.user = null;
  rerender();
  await settle();
  expect(isFeatureOn("rtk")).toBe(false);
  expect(h.storage.has(KEY)).toBe(false);
});

it("does not take what was stored over what Clerk has said meanwhile", async () => {
  h.storage.set(KEY, JSON.stringify(RTK));
  const { rerender } = start();
  h.clerk = { isConfirmed: true, userId: null };
  rerender();
  await settle();
  expect(frames).not.toContain(true);
  expect(h.storage.has(KEY)).toBe(false);
});

it("follows a change when the app comes back, but not of an account that has left", async () => {
  h.clerk = { isConfirmed: true, userId: "ann" };
  h.user = userWith({}, RTK);
  const { rerender } = start();
  expect(isFeatureOn("rtk")).toBe(false);
  await comeBack();
  expect(isFeatureOn("rtk")).toBe(true);

  let answer!: (fresh: unknown) => void;
  h.user = { publicMetadata: RTK, reload: () => new Promise((resolve) => (answer = resolve)) };
  rerender();
  await comeBack();
  h.clerk = { isConfirmed: true, userId: null };
  h.user = null;
  rerender();
  answer({ publicMetadata: RTK });
  await settle();
  expect(isFeatureOn("rtk")).toBe(false);
  expect(h.storage.has(KEY)).toBe(false);
});

it("keeps them if the account cannot be asked, or the storage cannot be read", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  h.clerk = { isConfirmed: true, userId: "ann" };
  h.user = { publicMetadata: RTK, reload: () => Promise.reject(new Error("offline")) };
  start();
  await comeBack();
  expect(isFeatureOn("rtk")).toBe(true);
  cleanup();
  h.clerk = { isConfirmed: false, userId: null };
  h.storage.set(KEY, "{");
  const { result } = start();
  await settle();
  expect(result.current).toBe(true);
});

it("is on for everybody, signed in or not", () => {
  EVERYONE.rtk = true;
  h.clerk = { isConfirmed: true, userId: null };
  start();
  expect(isFeatureOn("rtk")).toBe(true);
  expect(isFeatureOn("syosetu")).toBe(false);
});
