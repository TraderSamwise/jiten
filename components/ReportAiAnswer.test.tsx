// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ openURL: vi.fn(async (_url: string) => {}), alert: vi.fn() }));
vi.stubGlobal("React", React);
vi.mock("react-native", async () => ({
  ...(await vi.importActual<object>("react-native-web")),
  Linking: { openURL: h.openURL },
}));
vi.mock("@/lib/confirm", () => ({ alert: h.alert }));

import { ReportAiAnswer } from "./ReportAiAnswer";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const report = async (answer: unknown, about = "猫 & 犬") => {
  render(<ReportAiAnswer about={about} answer={answer} />);
  await act(
    async () => void fireEvent.click(screen.getByText("Report this answer to support@jiten.tokyo")),
  );
  return new URL(h.openURL.mock.calls[0][0]);
};

it("opens a mail to support with the answer in it", async () => {
  const mail = await report({ examples: [{ japanese: "猫だ", note: "" }, { japanese: "犬だ" }] });
  expect(mail.protocol + mail.pathname).toBe("mailto:support@jiten.tokyo");
  expect(mail.searchParams.get("body")).toMatch(/About: 猫 & 犬\n\n猫だ\n犬だ$/);
  expect(h.alert).not.toHaveBeenCalled();
});

it("keeps the link short, with both what was asked and the answer in it", async () => {
  const mail = await report("長".repeat(9000), "問".repeat(9000));
  expect(mail.href.length).toBeLessThan(6500);
  expect(mail.searchParams.get("body")).toMatch(/About: 問{100,}\.\.\.\n\n長{100,}\.\.\.$/);
});

it("does not trip over half a character, nor cut one in half", async () => {
  const body = (await report(`${"𠮟".repeat(2000)}`, "猫\uD842")).searchParams.get("body");
  expect(body).toMatch(/About: 猫\n\n(𠮟)+\.\.\.$/u);
});

it("gives the address if there is no mail app", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  h.openURL.mockRejectedValueOnce(new Error("no app"));
  await report("猫だ");
  expect(h.alert).toHaveBeenCalledWith(
    "No mail app",
    expect.stringContaining("support@jiten.tokyo"),
  );
});
