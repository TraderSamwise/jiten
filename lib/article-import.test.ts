import { describe, test, expect, beforeEach, afterAll } from "vitest";
import { createTestDb } from "@/test/test-db";
import { importArticle } from "./article-import";
import type { WrappedUserDb } from "@/db/user-db";
import type { ArticleData } from "./article-import";

let db: WrappedUserDb & { close: () => void };

beforeEach(() => {
  if (db) db.close();
  db = createTestDb();
});

afterAll(() => {
  if (db) db.close();
});

function makeArticle(overrides: Partial<ArticleData> = {}): ArticleData {
  return {
    title: "Test Article",
    content: "<p>Some content</p>",
    url: "https://example.com/article",
    byline: "Author Name",
    imageUrl: "https://example.com/image.jpg",
    ...overrides,
  };
}

// ─── importArticle ───

describe("importArticle", () => {
  test("inserts a book record and returns an ID", async () => {
    const id = await importArticle(db, makeArticle());

    expect(id).toBeTruthy();
    expect(typeof id).toBe("string");

    const row = await db.getFirstAsync<{ title: string; source: string; saved: number }>(
      "SELECT title, source, saved FROM books WHERE id = ?",
      [id],
    );
    expect(row).toMatchObject({
      title: "Test Article",
      source: "article",
      saved: 0,
    });
  });

  test("stores article fields correctly", async () => {
    const id = await importArticle(
      db,
      makeArticle({
        title: "Japanese Grammar",
        content: "<p>Grammar guide</p>",
        url: "https://example.com/grammar",
        byline: "Sensei",
        imageUrl: "https://example.com/grammar.jpg",
      }),
    );

    const row = await db.getFirstAsync<{
      title: string;
      author: string;
      source_url: string;
      image_url: string;
      raw_content: string;
    }>("SELECT title, author, source_url, image_url, raw_content FROM books WHERE id = ?", [id]);

    expect(row).toMatchObject({
      title: "Japanese Grammar",
      author: "Sensei",
      source_url: "https://example.com/grammar",
      image_url: "https://example.com/grammar.jpg",
      raw_content: "<p>Grammar guide</p>",
    });
  });

  test("uses 'Untitled Article' when title is empty", async () => {
    const id = await importArticle(db, makeArticle({ title: "" }));

    const row = await db.getFirstAsync<{ title: string }>("SELECT title FROM books WHERE id = ?", [
      id,
    ]);
    expect(row?.title).toBe("Untitled Article");
  });

  test("generates unique IDs for each import", async () => {
    const id1 = await importArticle(db, makeArticle({ url: "https://example.com/1" }));
    const id2 = await importArticle(db, makeArticle({ url: "https://example.com/2" }));

    expect(id1).not.toBe(id2);
  });
});

test.each(["javascript:alert(1)", "data:text/html,x", "jiten://lists", "example.com", ""])(
  "keeps no address that is not of the web: %s",
  async (url) => {
    const id = await importArticle(db, makeArticle({ url }));
    expect(await db.getFirstAsync("SELECT source_url FROM books WHERE id = ?", [id])).toEqual({
      source_url: "",
    });
  },
);

describe("the picture of an article", () => {
  test.each([
    ["/img/ogp.png", "https://example.com/img/ogp.png"],
    ["//cdn.example.com/ogp.png", "https://cdn.example.com/ogp.png"],
    ["ogp.png?w=1&h=2", "https://example.com/news/ogp.png?w=1&h=2"],
    ["https://cdn.example.com/ogp.png", "https://cdn.example.com/ogp.png"],
    ["https://", null],
    ["data:image/png;base64,AA", null],
    ["file:///ogp.png", null],
    ["", null],
  ])("%s has the address %s", async (imageUrl, address) => {
    const url = "https://example.com/news/1?page=2";
    const id = await importArticle(db, makeArticle({ url, imageUrl }));
    expect(await db.getFirstAsync("SELECT image_url FROM books WHERE id = ?", [id])).toEqual({
      image_url: address,
    });
  });

  test("needs no address of the article if it is whole itself", async () => {
    for (const [imageUrl, address] of [
      ["https://example.com/ogp.png", "https://example.com/ogp.png"],
      ["/ogp.png", null],
    ] as const) {
      const id = await importArticle(db, makeArticle({ url: "", imageUrl, content: imageUrl }));
      expect(await db.getFirstAsync("SELECT image_url FROM books WHERE id = ?", [id])).toEqual({
        image_url: address,
      });
    }
  });
});

describe("the same page again", () => {
  const count = async () =>
    (await db.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM books"))?.n;

  test("opens the copy that is here, at the place it was left", async () => {
    const id = await importArticle(db, makeArticle());
    await db.runAsync(
      "UPDATE books SET char_offset = 7, created_at = '2025-01-01', updated_at = '2025-01-02' WHERE id = ?",
      [id],
    );
    expect(await importArticle(db, makeArticle())).toBe(id);
    expect(await count()).toBe(1);

    // It is a recent article again, so ten more would have to come to push it out.
    for (let i = 0; i < 9; i++) await importArticle(db, makeArticle({ url: `https://e.com/${i}` }));
    const row = await db.getFirstAsync("SELECT char_offset, updated_at FROM books WHERE id = ?", [
      id,
    ]);
    // Not an edit, which would win over what another device did with it since.
    expect(row).toEqual({ char_offset: 7, updated_at: "2025-01-02" });
  });

  test("keeps both when its text has changed, and a new one after a deletion", async () => {
    const id = await importArticle(db, makeArticle());
    expect(await importArticle(db, makeArticle({ content: "New text" }))).not.toBe(id);
    await db.runAsync("UPDATE books SET deleted_at = '2026-01-01' WHERE id = ?", [id]);
    expect(await importArticle(db, makeArticle())).not.toBe(id);
    expect(await count()).toBe(3);
  });
});

// ─── Eviction ───

describe("eviction of old unsaved articles", () => {
  test("keeps at most 10 unsaved articles", async () => {
    // Import 12 articles
    for (let i = 0; i < 12; i++) {
      await importArticle(db, makeArticle({ url: `https://example.com/${i}` }));
    }

    const rows = await db.getAllAsync<{ id: string }>(
      "SELECT id FROM books WHERE saved = 0 AND deleted_at IS NULL AND source = 'article'",
    );
    expect(rows).toHaveLength(10);
  });

  test("evicts oldest unsaved articles first", async () => {
    // Insert articles with known timestamps by inserting directly
    for (let i = 0; i < 12; i++) {
      const ts = new Date(2025, 0, i + 1).toISOString();
      await db.runAsync(
        `INSERT INTO books (id, title, author, source, source_url, raw_content, saved, created_at, updated_at) VALUES (?, ?, '', 'article', ?, 'content', 0, ?, ?)`,
        [`art-${i}`, `Article ${i}`, `https://example.com/${i}`, ts, ts],
      );
    }

    // Importing one more triggers eviction
    await importArticle(db, makeArticle({ url: "https://example.com/new" }));

    const rows = await db.getAllAsync<{ id: string }>(
      "SELECT id FROM books WHERE saved = 0 AND deleted_at IS NULL AND source = 'article' ORDER BY created_at ASC",
    );
    expect(rows).toHaveLength(10);
    // The 3 oldest (art-0, art-1, art-2) should be gone since we had 12 + 1 = 13, keep 10
    const ids = rows.map((r) => r.id);
    expect(ids).not.toContain("art-0");
    expect(ids).not.toContain("art-1");
    expect(ids).not.toContain("art-2");
  });

  test("keeps the one that was read last, with its place, however old it is", async () => {
    const read = await importArticle(db, makeArticle());
    await db.runAsync(
      "UPDATE books SET created_at = '2025-01-01', last_read_at = '2025-03-01', char_offset = 7 WHERE id = ?",
      [read],
    );
    for (let i = 0; i < 10; i++) {
      await db.runAsync(
        `INSERT INTO books (id, title, source, raw_content, saved, created_at, updated_at)
         VALUES (?, ?, 'article', '', 0, '2025-02-01', '2025-02-01')`,
        [`art-${i}`, `Article ${i}`],
      );
    }
    const shared = await importArticle(db, makeArticle({ url: "https://example.com/new" }));
    const rows = await db.getAllAsync<{ id: string; char_offset: number }>(
      "SELECT id, char_offset FROM books",
    );
    expect(rows).toHaveLength(10);
    expect(rows).toContainEqual({ id: read, char_offset: 7 });
    expect(rows.map(({ id }) => id)).toContain(shared);
  });

  test("does not evict saved articles", async () => {
    // Mark one as saved
    const ts = new Date(2025, 0, 1).toISOString();
    await db.runAsync(
      `INSERT INTO books (id, title, author, source, source_url, raw_content, saved, created_at, updated_at) VALUES (?, ?, '', 'article', ?, 'content', 1, ?, ?)`,
      ["saved-art", "Saved Article", "https://example.com/saved", ts, ts],
    );

    // Import 11 unsaved articles (triggers eviction to keep 10)
    for (let i = 0; i < 11; i++) {
      await importArticle(db, makeArticle({ url: `https://example.com/${i}` }));
    }

    // Saved article should still exist
    const saved = await db.getFirstAsync<{ id: string }>(
      "SELECT id FROM books WHERE id = 'saved-art'",
    );
    expect(saved).toBeTruthy();
  });
});
