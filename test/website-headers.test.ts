/** The headers that vercel.json puts on the website's answers. */
import { getTransformedRoutes } from "@vercel/routing-utils";
import { describe, expect, it } from "vitest";

import vercel from "@/vercel.json";

const { routes, error } = getTransformedRoutes({ headers: vercel.headers });

function headersOf(path: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const route of routes ?? []) {
    if (!("headers" in route) || !new RegExp(route.src!).test(path)) continue;
    for (const [name, value] of Object.entries(route.headers ?? {})) {
      found[name.toLowerCase()] = String(value);
    }
  }
  return found;
}

const POLICY = "content-security-policy-report-only";
const policyOf = (path: string) =>
  new Map(
    headersOf(path)
      [POLICY].split(";")
      .map((directive) => {
        const [name, ...sources] = directive.trim().split(/\s+/);
        return [name, sources];
      }),
  );

const PAGE = "/dictionary";
const WORKER = "/_expo/static/js/web/worker-4dd98afbe0080a831dc0a7b5fb5b2efa.js";

it("is a list that Vercel accepts", () => {
  expect(error).toBeNull();
});

it.each(["/", PAGE, "/sign-in", WORKER, "/api/health", "/proxy/aozora/cards/1/files/1_2.html"])(
  "keeps %s from being framed or read as another type",
  (path) => {
    expect(headersOf(path)).toMatchObject({
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      // Without the path, which can have the words of a search.
      "referrer-policy": "strict-origin",
    });
  },
);

it("leaves the microphone to the app, and to no site within it", () => {
  const features = headersOf(PAGE)["permissions-policy"].split(", ");
  expect(features).toContain("microphone=(self)");
  expect(features).toContain("camera=()");
});

it("asks for no isolation, which the dictionary's host and Clerk would have to allow", () => {
  expect(Object.keys(headersOf(PAGE)).filter((name) => name.startsWith("cross-origin"))).toEqual(
    [],
  );
});

describe("the content policy", () => {
  it("only reports, and is left off the api, whose proxy sends a policy of its own", () => {
    expect(headersOf(PAGE)).not.toHaveProperty("content-security-policy");
    expect(headersOf("/api/health")).not.toHaveProperty(POLICY);
    expect(headersOf("/proxy/aozora/")).not.toHaveProperty(POLICY);
  });

  it("is on the SQLite worker too, which goes by the policy of its own file", () => {
    expect(policyOf(WORKER)).toEqual(policyOf(PAGE));
    expect(policyOf(WORKER).get("script-src")).toContain("'wasm-unsafe-eval'");
  });

  it.each([
    ["style-src", "'unsafe-inline'"], // the app's styles, Clerk's and those of a book
    ["script-src", "https://challenges.cloudflare.com"], // Clerk's captcha
    ["frame-src", "https://challenges.cloudflare.com"],
    ["script-src", "https://*.protect.clerk.com"], // Clerk's check of a sign-in
    ["frame-src", "https://*.protect.clerk.com"],
    ["connect-src", "https://*.protect.clerk.com:*"], // on ports of its own
    ["worker-src", "blob:"], // Clerk's timer
    ["connect-src", "https://*.turso.io"],
    ["connect-src", "https://jiten-dict.m3edge.workers.dev"], // the dictionary's files
    ["connect-src", "https://dict.jiten.tokyo"], // the same, in parts
    ["media-src", "blob:"], // word audio
    ["connect-src", "blob:"], // a file picked for an import
    ["img-src", "https:"], // the picture of an imported article
  ])("%s allows %s", (directive, source) => {
    expect(policyOf(PAGE).get(directive)).toContain(source);
  });
});
