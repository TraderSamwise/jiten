import { describe, expect, it } from "vitest";
import { placeMenu } from "@/lib/menu-place";

const insets = { top: 20, bottom: 0 };
/** Of a button 30 high that ends at `bottom`. */
const button = (bottom: number) => ({ top: bottom - 30, bottom, right: 8 });
const place = (bottom: number, height: number, windowHeight = 667) =>
  placeMenu({ button: button(bottom), height, windowHeight, insets });

describe("placeMenu", () => {
  it("opens downwards where the menu fits, or is not measured yet", () => {
    expect(place(96, 300)).toMatchObject({ top: 100, right: 8 });
    expect(place(596, 0)).toMatchObject({ top: 600 });
  });

  it("opens upwards where it only fits there, and ends above its button", () => {
    expect(place(596, 300)).toMatchObject({ bottom: 667 - 566 + 4 });
  });

  it("takes the side with more room for a menu that fits nowhere", () => {
    expect(place(96, 2000)).toEqual({ top: 100, maxHeight: 559, right: 8 });
    expect(place(596, 2000)).toEqual({ bottom: 105, maxHeight: 542, right: 8 });
  });

  it("never goes under the bars of the phone, nor covers its button", () => {
    for (const windowHeight of [320, 650, 667, 852])
      for (let bottom = 80; bottom < windowHeight - 20; bottom += 7)
        for (const height of [0, 45, 200, 400, 640, 2000]) {
          const insets = { top: 47, bottom: 34 };
          const at = placeMenu({ button: button(bottom), height, windowHeight, insets });
          const shown = Math.min(height, at.maxHeight);
          const start = at.top ?? windowHeight - at.bottom! - shown;
          expect(start).toBeGreaterThanOrEqual(at.top === undefined ? 47 : bottom);
          expect(start + shown).toBeLessThanOrEqual(
            at.top === undefined ? bottom - 30 : windowHeight - insets.bottom,
          );
        }
  });
});
