import { describe, expect, test } from "vitest";

import { getApiErrorMessage } from "./api-error";

describe("API error formatting", () => {
  test("formats quota errors with reset time", () => {
    const message = getApiErrorMessage(
      {
        error: "Daily AI limit reached",
        code: "quota_exceeded",
        quota: { limit: 100, remaining: 0, resetAt: Date.UTC(2026, 4, 2) / 1000, cost: 2 },
      },
      "fallback",
    );

    expect(message).toMatch(
      /^You have used up your AI for today\. It is back on .+\. Everything else works as usual\.$/,
    );
    expect(message).toMatch(/(GMT|UTC|[A-Z]{2,5}|local time)/);
  });

  test("tells the limit of all from the user's own, and does without a time", () => {
    const shared = { error: "", code: "global_quota_exceeded" };
    expect(getApiErrorMessage({ ...shared, resetAt: Date.UTC(2026, 4, 2) / 1000 }, "")).toMatch(
      /^Jiten's AI is used up for today\. It is back on .+\. Everything else works as usual\.$/,
    );
    for (const code of ["global_quota_exceeded", "quota_exceeded"])
      expect(getApiErrorMessage({ code }, "")).toMatch(/used up.*It is back tomorrow\./);
  });

  test("falls back to generic API errors", () => {
    expect(getApiErrorMessage({ error: "Nope" }, "fallback")).toBe("Nope");
    expect(getApiErrorMessage(null, "fallback")).toBe("fallback");
  });
});
