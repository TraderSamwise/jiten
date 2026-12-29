import { describe, expect, it } from "vitest";
import { placeMenu } from "@/lib/menu-place";

const insets = { top: 20, bottom: 0 };
const place = (top: number, height: number, windowHeight = 667) =>
  placeMenu({ top, height, windowHeight, insets });

describe("placeMenu", () => {
  it("opens downwards where the menu fits, or is not measured yet", () => {
    expect(place(100, 300)).toMatchObject({ top: 100 });
    expect(place(600, 0)).toMatchObject({ top: 600 });
  });

  it("opens upwards where it only fits there", () => {
    expect(place(600, 300)).toMatchObject({ bottom: 75 });
  });

  it("takes the side with more room for a menu that fits nowhere", () => {
    expect(place(100, 2000)).toEqual({ top: 100, maxHeight: 559 });
    expect(place(600, 2000)).toEqual({ bottom: 75, maxHeight: 572 });
  });

  it("never leaves the window", () => {
    for (const windowHeight of [320, 650, 667, 852])
      for (let top = 40; top < windowHeight - 20; top += 7)
        for (const height of [0, 45, 200, 400, 640, 2000]) {
          const at = placeMenu({ top, height, windowHeight, insets: { top: 47, bottom: 34 } });
          const shown = Math.min(height, at.maxHeight);
          const start = at.top ?? windowHeight - at.bottom! - shown;
          expect(start).toBeGreaterThanOrEqual(at.top === undefined ? 47 : top);
          expect(start + shown).toBeLessThanOrEqual(windowHeight);
        }
  });
});
