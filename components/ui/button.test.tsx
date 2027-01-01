// @vitest-environment jsdom

import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const box = vi.hoisted(
  () =>
    ({ className, children }: { className?: string; children?: React.ReactNode }) =>
      React.createElement("div", { className }, children),
);
vi.stubGlobal("React", React);
vi.mock("react-native", () => ({ View: box }));
vi.mock("./text", () => ({ Text: box }));
vi.mock("./pressable", () => ({ Pressable: box }));

import { Button } from "./button";

afterEach(cleanup);

it("keeps the room and the name of its label under what is shown in its place", () => {
  const { container, rerender } = render(<Button label="Study (5 due)" />);
  const label = () => container.firstChild!.firstChild as Element;
  const room = label().className;
  expect(container.firstChild!.childNodes).toHaveLength(1);

  rerender(
    <Button label="Study (5 due)">
      <i />
    </Button>,
  );
  expect(label().textContent).toBe("Study (5 due)");
  expect(label().className).toBe(`${room} opacity-0`);
  expect(container.querySelector("i")!.parentElement!.className.split(" ")).toContain("absolute");
});
