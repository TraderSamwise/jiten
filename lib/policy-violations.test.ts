/** What is known of something that the content policy refuses, and that it tells nothing of the user. */
import { describe, expect, it } from "vitest";

import { describeViolation } from "./policy-violations";

const ENTRY = `https://jiten.tokyo/_expo/static/js/web/entry-${"0a".repeat(16)}.js`;
type Event = Parameters<typeof describeViolation>[0];
const violation = (more: Partial<Event>): Event => ({
  effectiveDirective: "connect-src",
  blockedURI: "https://clerk.com/",
  documentURI: "https://jiten.tokyo/dictionary?q=mysecret",
  sourceFile: ENTRY,
  lineNumber: 5,
  columnNumber: 6,
  ...more,
});
const textOf = (more: Partial<Event>) => describeViolation(violation(more))?.text;
const READER = { documentURI: "about" };

it("names the directive, the host and the place in the app's own bundle", () => {
  expect(describeViolation(violation({}))).toEqual({
    text: "connect-src refused clerk.com",
    source: { filename: `app:///${"0a".repeat(16)}.js`, lineno: 5, colno: 6 },
  });
});

describe("the host", () => {
  it.each([
    ["script-src-elem", "https://new.example.org/a/b.js?c=d", "new.example.org"],
    ["worker-src", "https://new.example.org", "new.example.org"],
    ["frame-src", "https://new.example.org:8443/x", "new.example.org"],
    ["frame-src", "https://mysecret:pw@new.example.org/", "new.example.org"],
    ["connect-src", "https://img.clerk.com/eyJmysecret", "clerk.com"],
    ["connect-src", "wss://ws.sentry.io/1?mysecret", "sentry.io"],
  ])("of %s is known: %s", (effectiveDirective, blockedURI, host) => {
    expect(textOf({ effectiveDirective, blockedURI })).toBe(
      `${effectiveDirective} refused ${host}`,
    );
  });

  it("is that of the service alone for a user's own database", () => {
    const blockedURI = "https://user-2abc-org.turso.io/v2/pipeline";
    expect(textOf({ blockedURI })).toBe("connect-src refused turso.io");
  });

  it.each([
    ["the site of a book", { blockedURI: "https://www.hyuki.com/mysecret/" }],
    [
      "the site of an article's picture",
      { effectiveDirective: "img-src", blockedURI: "http://news.example.org/mysecret.jpg" },
    ],
    [
      "what a book in the reader asks for",
      { ...READER, effectiveDirective: "script-src-elem", blockedURI: "https://blog.example.org/" },
    ],
    ["a host like a service's", { blockedURI: "https://notclerk.com/" }],
  ])("is not told for %s", (_, more) => {
    expect(textOf(more)).toMatch(/refused another site(?: in the reader)?$/);
  });
});

it.each(["inline", "eval", "wasm-eval", "data", "blob"])(
  "knows %s, which is no address",
  (word) => {
    const more = { ...READER, effectiveDirective: "script-src-elem", blockedURI: word };
    expect(textOf(more)).toBe(`script-src-elem refused ${word} in the reader`);
  },
);

describe("a script in the page itself", () => {
  const inline = { blockedURI: "inline", effectiveDirective: "script-src-elem" };

  it.each([
    { sourceFile: "" },
    { sourceFile: "https://jiten.tokyo/dictionary?q=mysecret", lineNumber: 7 },
    { sourceFile: "https://blog.example.org/a.js" },
    { sourceFile: "", effectiveDirective: "script-src-attr" },
    { sourceFile: "", effectiveDirective: "script-src" },
  ])("is the same report for all that the app did not put there: %o", (more) => {
    expect(describeViolation(violation({ ...inline, ...more }))).toEqual({
      text: "script-src refused inline",
      source: null,
    });
  });

  it.each([
    [ENTRY, `app:///${"0a".repeat(16)}.js`],
    ["https://clerk.jiten.tokyo/dist/clerk.browser.js", "jiten.tokyo/clerk.browser.js"],
  ])("is told with its place if %s put it there", (sourceFile, filename) => {
    expect(describeViolation(violation({ ...inline, sourceFile }))).toEqual({
      text: "script-src-elem refused inline",
      source: { filename, lineno: 5, colno: 6 },
    });
  });
});

it("has no words but its own for anything else", () => {
  expect(textOf({ blockedURI: "mysecret" })).toBe("connect-src refused something else");
  expect(textOf({ effectiveDirective: "mysecret-src" })).toBe("a directive refused clerk.com");
});

describe("the file", () => {
  const sourceOf = (sourceFile: string) =>
    describeViolation(violation({ sourceFile }))?.source?.filename;

  it("is told for a script of a service, without its path", () => {
    expect(
      sourceOf("https://clerk.jiten.tokyo/npm/@clerk/clerk-js@5/dist/clerk.browser.js?a=b"),
    ).toBe("jiten.tokyo/clerk.browser.js");
  });

  it.each([
    ["the page itself", "https://jiten.tokyo/dictionary?q=mysecret"],
    ["a page with a name like a script", "https://jiten.tokyo/dictionary?q=mysecret.js"],
    ["one with such a name at its end", "https://jiten.tokyo/reader/word/mysecret.js?x=1"],
    ["the reader's page", "about"],
    ["a script of another site", "https://blog.example.org/mysecret.js"],
    ["none", ""],
  ])("is not told for %s", (_, file) => {
    expect(sourceOf(file)).toBeUndefined();
  });
});

it.each([
  { blockedURI: "chrome-extension" },
  { sourceFile: "moz-extension://1234/content.js" },
  { sourceFile: "safari-web-extension://1234/content.js" },
])("leaves out what an extension of the browser does: %o", (more) => {
  expect(describeViolation(violation(more))).toBeNull();
});
