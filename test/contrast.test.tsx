// @vitest-environment jsdom

/** Text has to stand out from what it lies on, in light and in dark. WCAG asks for 4.5 to 1. */
import { readFileSync } from "node:fs";
import React from "react";
import postcss, { type Container, type Rule } from "postcss";
import tailwind from "tailwindcss";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const scheme = vi.hoisted(() => ({ now: "light" }));
vi.mock("nativewind", () => ({ useColorScheme: () => ({ colorScheme: scheme.now }) }));
vi.mock("react-native", () => ({
  View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-svg", () => ({
  default: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Rect: ({ fill, stroke }: { fill?: string; stroke?: string }) => (
    <i data-fill={fill} data-stroke={stroke} />
  ),
}));

import { Heatmap } from "@/components/charts/Heatmap";
import { RATING_COLORS } from "@/components/rating-colors";
import { PENDING_LETTER } from "@/components/typing-colors";
import tailwindConfig from "@/tailwind.config.js";

type Mode = "light" | "dark";
type Rgb = number[];

/** What text is drawn in, apart from that of the page. */
const TEXT_COLORS = [
  "text-muted-foreground",
  "text-destructive",
  "text-success",
  "text-warning",
  "text-link",
];

/** The navigation bar, which the sync message lies on. */
const NAVBAR = { light: "rgb(242, 242, 242)", dark: "rgb(1, 1, 1)" };

let css: Container;
beforeAll(async () => {
  // Tailwind leaves the dark values out unless it reads "dark" somewhere.
  const used = [
    "dark",
    "bg-background bg-secondary bg-neutral-900 bg-destructive bg-primary text-destructive-foreground",
    TEXT_COLORS.join(" "),
    PENDING_LETTER,
    "text-white",
    ...Object.values(RATING_COLORS),
  ];
  const config = { ...tailwindConfig, content: [{ raw: used.join(" ") }] };
  const result = await postcss([tailwind(config)]).process(readFileSync("global.css", "utf8"), {
    from: undefined,
  });
  css = result.root as Container;
});

afterEach(cleanup);

/** What the built style sheet gives `selector`, with the variables of the mode filled in. */
function declared(selector: string, prop: string): string | undefined {
  let value: string | undefined;
  css.walkRules((rule: Rule) => {
    if (rule.selectors.includes(selector)) {
      rule.walkDecls(prop, (decl) => {
        value = decl.value;
      });
    }
  });
  return value;
}

function color(className: string, mode: Mode): Rgb {
  const prop = className.startsWith("bg-") ? "background-color" : "color";
  const dark = mode === "dark" ? declared(`.dark\\:${className}:is(.dark *)`, prop) : undefined;
  const value = dark ?? declared(`.${className}`, prop);
  if (!value) throw new Error(`No colour for ${className}`);
  return parse(
    value.replace(/var\((--[\w-]+)\)/g, (_, name) => {
      // Tailwind's own opacity variables are 1 unless a class says otherwise.
      if (name.startsWith("--tw-")) return "1";
      const own = mode === "dark" ? declared(".dark:root", name) : undefined;
      return own ?? declared(":root", name) ?? "";
    }),
  );
}

function parse(value: string): Rgb {
  const hex = /^#(..)(..)(..)$/.exec(value);
  if (hex) return hex.slice(1).map((part) => parseInt(part, 16));
  const [a, b, c] = value.match(/[\d.]+/g)!.map(Number);
  if (value.startsWith("rgb")) return [a, b, c];
  const [s, l] = [b / 100, c / 100];
  return [0, 8, 4].map((n) => {
    const k = (n + a / 30) % 12;
    return 255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  });
}

function contrast(one: Rgb, other: Rgb): number {
  const [high, low] = [one, other]
    .map((rgb) => {
      const [r, g, b] = rgb.map((part) => {
        const v = part / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
    })
    .sort((a, b) => b - a);
  return high / low;
}

describe.each<Mode>(["light", "dark"])("in %s", (mode) => {
  const pending = () =>
    mode === "dark" ? PENDING_LETTER.split("dark:")[1] : PENDING_LETTER.split(" ")[0];

  it("shows an error on the page, a panel and the navigation bar", () => {
    const text = color("text-destructive", mode);
    expect(contrast(text, color("bg-background", mode))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(text, color("bg-secondary", mode))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(text, parse(NAVBAR[mode]))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(TEXT_COLORS)("shows %s on the page, a panel and a study card", (name) => {
    for (const below of ["bg-background", "bg-secondary", "bg-neutral-900"]) {
      if (below === "bg-neutral-900" && mode === "light") continue;
      expect(contrast(color(name, mode), color(below, mode))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("shows grey text on a chosen row, which has a tint of the text's colour", () => {
    const [tint, page] = [color("bg-primary", mode), color("bg-background", mode)];
    const chosen = page.map((part, i) => part * 0.9 + tint[i] * 0.1);
    expect(contrast(color("text-muted-foreground", mode), chosen)).toBeGreaterThanOrEqual(4.5);
  });

  it("shows the letter being typed otherwise than a right one", () => {
    const [typed, right] = [pending(), "text-success"].map((name) => color(name, mode));
    expect(contrast(typed, right)).toBeGreaterThanOrEqual(1.5);
  });

  it("shows the label of a button that deletes", () => {
    expect(
      contrast(color("text-destructive-foreground", mode), color("bg-destructive", mode)),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("shows the letter being typed", () => {
    // The page in the games, and the card of the study page.
    for (const below of ["bg-background", mode === "dark" ? "bg-neutral-900" : "bg-secondary"])
      expect(contrast(color(pending(), mode), color(below, mode))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(Object.values(RATING_COLORS))("shows a rating in white on %s", (background) => {
    expect(contrast(color("text-white", mode), color(background, mode))).toBeGreaterThanOrEqual(
      4.5,
    );
  });

  it.each([0, 1, 4, 6, 10])("shows the ring of a chosen day with %i answers", (count) => {
    scheme.now = mode;
    const data = [
      { day: "2026-05-13", count: 10 },
      { day: "2026-05-14", count },
    ];
    const { container } = render(
      <Heatmap today="2026-05-14" data={data} selectedDay="2026-05-14" />,
    );
    const rings = [...container.querySelectorAll("i[data-stroke]")];
    const [ring, gap] = rings.map((rect) => parse(rect.getAttribute("data-stroke")!));
    expect(rings).toHaveLength(2);
    // The ring lies between the page and a gap in the colour of the page.
    expect(contrast(ring, color("bg-background", mode))).toBeGreaterThanOrEqual(3);
    expect(contrast(gap, color("bg-background", mode))).toBeLessThan(1.05);
  });
});
