import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createJitenReaderBookSource } from "@/app/(tabs)/reader/book-source";
import { UNTOUCHED_DATE } from "@/lib/seed-default-lists";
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

  it("counts a place anew without dating it, but only in the row it was read from", async () => {
    const opened = source();
    await opened.loadBook("b1");
    const recount = { bookId: "b1", charOffset: 410, totalChars: 1000, isDerived: true } as const;
    await opened.saveProgress(recount);
    const row = () => db.getFirstAsync("SELECT char_offset, updated_at FROM books");
    expect(await row()).toEqual({ char_offset: 410, updated_at: "2026-01-01" });
    // As a sync does.
    await db.runAsync("UPDATE books SET char_offset = 900, updated_at = '2026-01-02'");
    await opened.saveProgress(recount);
    expect(await row()).toEqual({ char_offset: 900, updated_at: "2026-01-02" });
  });

  it("finishes a book that was given another font size since it was opened", async () => {
    await db.runAsync("UPDATE books SET read_complete = 0");
    const opened = source();
    await opened.loadBook("b1");
    await opened.savePreferences!({ bookId: "b1", fontSize: 14 });
    const place = { bookId: "b1", charOffset: 420, totalChars: 430 };
    await opened.saveProgress({ ...place, readComplete: true, isDerived: true });
    expect(await opened.loadBook("b1")).toMatchObject({ readComplete: true, fontSize: 14 });
  });

  it("does not open a deleted book, but one that is not in the library", async () => {
    await db.runAsync("UPDATE books SET saved = 0");
    expect(await source().loadBook("b1")).toMatchObject({ rawContent: "本文", saved: 0 });
    await db.runAsync("UPDATE books SET deleted_at = '2026-01-02'");
    expect(await source().loadBook("b1")).toBeNull();
  });

  it("opens a book last read before March 2026 where it was left", async () => {
    const text = "一二三四五\n六七八九十";
    await db.runAsync(
      "UPDATE books SET raw_content = ?, char_offset = 0, read_complete = 0, scroll_position = 0.6",
      [text],
    );
    expect(await source().loadBook("b1")).toMatchObject({ charOffset: 6, totalChars: 10 });

    // The start is a place too, and the old one must not come back over it.
    await source().saveProgress({ bookId: "b1", charOffset: 0, totalChars: 10 });
    expect(await source().loadBook("b1")).toMatchObject({ charOffset: 0, totalChars: 10 });
  });

  it("takes such a place in the count of then, which left out some bars", async () => {
    await db.runAsync(
      "UPDATE books SET raw_content = ?, char_offset = 0, scroll_position = 0.5, source = 'import'",
      ["犬|猫と｜犬《いぬ》\n一二三四五六"],
    );
    expect(await source().loadBook("b1")).toMatchObject({ charOffset: 5, totalChars: 10 });
  });

  it.each(["\n", "\r\n"])(
    "counts an Aozora book with its own ruby as the page does",
    async (end) => {
      const line = `<ruby>漢字<rp>（</rp><rt>かんじ</rt><rp>）</rp></ruby>を読む。<br />${end}`;
      await db.runAsync(
        "UPDATE books SET source = 'aozora', raw_content = ?, char_offset = 0, scroll_position = 0.5",
        [line.repeat(200)],
      );
      expect(await source().loadBook("b1")).toMatchObject({ charOffset: 900, totalChars: 1800 });
    },
  );
});

describe("opening a book", () => {
  let db: ReturnType<typeof createTestDb>;
  const STARTER = "default-yume-juuya";
  const source = () => createJitenReaderBookSource(db, () => {});

  beforeEach(() => void (db = createTestDb()));
  afterEach(() => db.close());

  it("makes the starter book if a link to it comes before the library", async () => {
    expect(await source().loadBook(STARTER)).toMatchObject({ title: "夢十夜", charOffset: 0 });
    expect((await source().loadBook(STARTER))!.rawContent).toContain("こんな夢を見た");
  });

  it("does not bring back a starter book that was deleted", async () => {
    await source().loadBook(STARTER);
    await db.runAsync("UPDATE books SET deleted_at = '2026-01-02'");
    expect(await source().loadBook(STARTER)).toBeNull();
  });

  it("finds no book under an id that never was", async () => {
    expect(await source().loadBook("nothing")).toBeNull();
  });

  it("notes when it was opened, but not as an edit, which would win over a place read elsewhere", async () => {
    await source().loadBook(STARTER);
    await source().markOpened!(STARTER);
    const row = () => db.getFirstAsync<any>("SELECT last_read_at, updated_at FROM books");
    expect(await row()).toMatchObject({ updated_at: UNTOUCHED_DATE });
    expect((await row()).last_read_at).not.toBeNull();
  });
});
