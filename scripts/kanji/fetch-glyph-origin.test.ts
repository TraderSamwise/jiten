import * as fs from "fs";
import * as path from "path";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";

const dir = vi.hoisted(() => {
  const { mkdtempSync } = require("fs") as typeof import("fs");
  const { tmpdir } = require("os") as typeof import("os");
  return mkdtempSync(`${tmpdir()}/glyph-origin-`);
});
vi.mock("../lib/download", () => ({ CACHE_DIR: dir }));

import { fetchGlyphOrigins } from "./fetch-glyph-origin";

const CACHE = path.join(dir, "wiktionary-glyph-sections.json");
const page = (section: string) =>
  Response.json({ source: `==Chinese==\n===Glyph origin===\n${section}\n===Etymology===\nx` });
/** What Wiktionary answers for each character, one after the other. The last one stays. */
let answers: Record<string, (() => Response)[]>;
let asked: string[];

beforeEach(() => {
  vi.useFakeTimers();
  for (const level of ["log", "warn"] as const) vi.spyOn(console, level).mockReturnValue();
  asked = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const literal = decodeURIComponent(url.split("/").at(-1)!);
    asked.push(literal);
    const [next, ...later] = answers[literal];
    if (later.length > 0) answers[literal] = later;
    return next();
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fs.rmSync(CACHE, { force: true });
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const refused = () => new Response("", { status: 429 });
const ask = async (literals: string) => {
  const outcome = fetchGlyphOrigins([...literals]).then(
    (origins) => Object.fromEntries(origins),
    (err: Error) => err.message,
  );
  await vi.runAllTimersAsync();
  return outcome;
};

it("asks again after a refusal, and takes a page without the section for none", async () => {
  answers = {
    記: [refused, () => Response.error(), () => page("{{liushu|p}}: a record.")],
    噸: [() => Response.json({ source: "==Chinese==\nx" })],
    込: [() => new Response("", { status: 404 })],
  };
  expect(await ask("記噸込")).toEqual({ 記: "Pictogram: a record." });
  expect(asked.join("")).toBe("記記記噸込");
  asked = [];
  expect(await ask("記噸込")).toEqual({ 記: "Pictogram: a record." });
  expect(asked).toEqual([]);
});

it("stops with the names of those that stay refused, and stores none for them", async () => {
  answers = { 橋: [refused], 名: [() => page("{{liushu|p}}: a name.")] };
  expect(await ask("橋名")).toContain("did not answer for 橋, and 1 of 2 are missing");
  expect(JSON.parse(fs.readFileSync(CACHE, "utf8"))).toEqual({ 名: "{{liushu|p}}: a name." });
  // The next run asks for that one only.
  answers.橋 = [() => page("{{liushu|p}}: a bridge.")];
  asked = [];
  expect(await ask("橋名")).toEqual({ 橋: "Pictogram: a bridge.", 名: "Pictogram: a name." });
  expect(asked).toEqual(["橋"]);
});

it("gives up when Wiktionary answers nobody", async () => {
  const literals = "一二三四五六七八";
  answers = Object.fromEntries([...literals].map((literal) => [literal, [refused]]));
  expect(await ask(literals)).toContain("8 of 8 are missing");
  expect(new Set(asked).size).toBe(5);
});
