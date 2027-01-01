import { expect, it } from "vitest";
import { nextAudioVersion } from "./dict-version";

it("numbers changed audio above whatever an app can have stored for the one before", () => {
  expect(nextAudioVersion({ version: 23 })).toBe(24);
  expect(nextAudioVersion({ version: 28 })).toBe(29);
  expect(nextAudioVersion({ version: 28, audioVersion: 23 })).toBe(29);
  expect(nextAudioVersion({ version: 28, audioVersion: 31 })).toBe(32);
});
