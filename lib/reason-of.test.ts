import { DrizzleQueryError } from "drizzle-orm";
import { expect, it } from "vitest";
import { reasonOf } from "./reason-of";

it("is what failed, not the query that Drizzle puts around it", () => {
  const full = new Error("database or disk is full");
  expect(reasonOf(full)).toBe("database or disk is full");
  expect(reasonOf(new DrizzleQueryError("insert into lists", ["l"], full))).toBe(full.message);
  expect(reasonOf("gone")).toBe("gone");
});
