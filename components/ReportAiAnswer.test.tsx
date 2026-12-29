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

const report = async (answer: unknown) => {
  render(<ReportAiAnswer about="猫 & 犬" answer={answer} />);
  await act(async () => void fireEvent.click(screen.getByText("Report this answer")));
  return new URL(h.openURL.mock.calls[0][0]);
};

it("opens a mail to support with the answer in it", async () => {
  const mail = await report({ examples: [{ japanese: "猫だ", note: "" }, { japanese: "犬だ" }] });
  expect(mail.protocol + mail.pathname).toBe("mailto:support@jiten.tokyo");
  expect(mail.searchParams.get("body")).toMatch(/About: 猫 & 犬\n\n猫だ\n犬だ$/);
  expect(h.alert).not.toHaveBeenCalled();
});

it("cuts a long answer short, as a mail app may refuse it", async () => {
  expect((await report("長".repeat(9000))).searchParams.get("body")!.length).toBeLessThan(1600);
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
