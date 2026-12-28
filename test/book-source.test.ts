import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createJitenReaderBookSource } from "@/app/(tabs)/reader/book-source";
import { createTestDb } from "./test-db";

describe("saving progress in a book", () => {
  let db: ReturnType<typeof createTestDb>;
  const source = () => createJitenReaderBookSource(db, () => {});

  beforeEach(async () => {
    db = createTestDb();
    await db.runAsync(
      `INSERT INTO books (id, title, raw_content, char_offset, total_chars, read_complete, created_at, updated_at)
       VALUES ('b1', 't', '本文', 420, 0, 1, '2026-01-01', '2026-01-01')`,
    );
  });
  afterEach(() => db.close());

  it("keeps the place and the finished mark when only the length is saved", async () => {
    await source().saveProgress({ bookId: "b1", totalChars: 1000 });
    expect(await source().loadBook("b1")).toMatchObject({
      charOffset: 420,
      totalChars: 1000,
      readComplete: true,
    });
  });

  it("saves the start of a book, and that it is not finished, over what was there", async () => {
    await source().saveProgress({ bookId: "b1", charOffset: 0, readComplete: false });
    expect(await source().loadBook("b1")).toMatchObject({ charOffset: 0, readComplete: false });
  });
});
