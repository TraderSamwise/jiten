import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startGameClock } from "./game-clock";

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 }));
afterEach(() => void vi.useRealTimers());
const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);

it("stands still until nothing is in front of the game any more", () => {
  const clock = startGameClock();
  const start = clock.now();
  pass(1000);
  clock.leave("page");
  pass(5000);
  clock.leave("app");
  clock.leave("app");
  clock.comeBack("page");
  pass(5000);
  expect(clock.now() - start).toBe(1000);
  clock.comeBack("app");
  clock.comeBack("app");
  pass(500);
  expect(clock.now() - start).toBe(1500);
});
