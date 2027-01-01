import { beforeEach, expect, it, vi } from "vitest";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { forgetDamagedArrivals, noteDamagedArrival, requireTryLeft } from "./damaged-downloads";

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await forgetDamagedArrivals();
});

it("counts two files that arrive at the same moment", async () => {
  for (let i = 0; i < 2; i++)
    await Promise.all([noteDamagedArrival("strokes", 2), noteDamagedArrival("course", 1)]);
  await expect(requireTryLeft("strokes", 2)).rejects.toThrow("damaged twice");
  await expect(requireTryLeft("course", 1)).rejects.toThrow("damaged twice");
  await requireTryLeft("strokes", 3);
});

it.each(["null", "{", "5", '{"strokes":null}'])("is not blocked by a note of %s", async (note) => {
  await AsyncStorage.setItem("downloads-damaged", note);
  await requireTryLeft("strokes", 2);
  for (let i = 0; i < 2; i++) await noteDamagedArrival("strokes", 2);
  await expect(requireTryLeft("strokes", 2)).rejects.toThrow("damaged twice");
});
