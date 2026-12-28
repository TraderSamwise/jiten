import { expect, it, vi } from "vitest";
import { confirm } from "./confirm.native";

const { alert } = vi.hoisted(() => ({ alert: vi.fn() }));
vi.mock("react-native", () => ({ Alert: { alert } }));

it("takes a dialog that is closed without an answer for a no", async () => {
  const answer = confirm("Hard Sync", "Go on?");
  alert.mock.lastCall![3].onDismiss();
  expect(await answer).toBe(false);
});
