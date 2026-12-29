// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { AppState } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useRecount } from "./useRecount";

const HOUR = 3_600_000;
const app = AppState as unknown as { _simulateChange: (to: string) => void; _reset: () => void };

function openAt(local: string, resetHour = 3) {
  vi.stubEnv("TZ", "Europe/Berlin");
  vi.useFakeTimers({ now: new Date(local) });
  const hook = renderHook(({ hour }) => useRecount(hour), { initialProps: { hour: resetHour } });
  /** How often it changed since this was last asked. */
  let last = hook.result.current;
  const changes = () => -last + (last = hook.result.current);
  return { ...hook, changes };
}
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => app._reset());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("changes when a study day begins, to the moment, and once", async () => {
  const { changes } = openAt("2026-05-14T21:00:30");
  await wait(6 * HOUR - 30_001);
  expect(changes()).toBe(0);
  await wait(1);
  expect(changes()).toBe(1);
  await wait(23 * HOUR);
  expect(changes()).toBe(0);
  await wait(HOUR);
  expect(changes()).toBe(1);
});

it("goes by the hour that is set, also if it is set meanwhile", async () => {
  const { changes, rerender } = openAt("2026-05-14T21:00", 0);
  await wait(3 * HOUR);
  expect(changes()).toBe(1);
  rerender({ hour: 5 });
  await wait(5 * HOUR - 1);
  expect(changes()).toBe(0);
  await wait(1);
  expect(changes()).toBe(1);
});

it.each([
  ["forward", "2026-03-28T12:00", 14],
  ["back", "2026-10-24T12:00", 16],
])("knows the night in which the clocks go %s", async (_, noon, hours) => {
  const { changes } = openAt(noon);
  await wait(hours * HOUR - 1);
  expect(changes()).toBe(0);
  await wait(1);
  expect(changes()).toBe(1);
});

it("notices within a minute that the clock moved on without its timer", async () => {
  const { changes } = openAt("2026-05-14T21:00");
  vi.setSystemTime(new Date("2026-05-15T08:00"));
  await wait(60_000);
  expect(changes()).toBe(1);
});

it("changes when the app comes back to the front, and not as it leaves", () => {
  const { changes, unmount } = openAt("2026-05-14T21:00");
  act(() => app._simulateChange("background"));
  expect(changes()).toBe(0);
  act(() => app._simulateChange("active"));
  expect(changes()).toBe(1);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});
