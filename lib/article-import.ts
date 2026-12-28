import { and, eq, isNull, sql } from "drizzle-orm";
import { books } from "@/db/schema";
import { generateId } from "@/db/helpers";
import { UNSENT_REMOVAL } from "@/db/sync-helpers";
import { startsEdit } from "@/db/web-lock";
import type { UserDrizzle } from "@/db/drizzle";

export interface ArticleData {
  title: string;
  content: string;
  url: string;
  byline: string;
  imageUrl: string;
}

const MAX_UNSAVED = 10;

/**
 * Import a web article into the books table (as unsaved/recent).
 * Caps unsaved articles to MAX_UNSAVED, deleting oldest beyond the limit.
 * Returns the new book ID, or that of the copy already here, which has the
 * user's place in it. A page whose text has changed since is another article.
 */
export async function importArticle(db: UserDrizzle, article: ArticleData): Promise<string> {
  const id = generateId();
  const now = new Date().toISOString();

  const [known] = await startsEdit(
    db
      .select({ id: books.id, saved: books.saved })
      .from(books)
      .where(
        and(
          eq(books.source, "article"),
          eq(books.sourceUrl, article.url),
          eq(books.rawContent, article.content),
          isNull(books.deletedAt),
        ),
      )
      .orderBy(sql`saved DESC`)
      .limit(1),
  );
  if (known) {
    // As new again, or the next clean-up of recent articles could drop it. Not
    // as an edit: another device may have saved it since, and that must win.
    if (!known.saved) {
      await db.update(books).set({ createdAt: now }).where(eq(books.id, known.id));
    }
    return known.id;
  }

  await db
    .insert(books)
    .values({
      id,
      title: article.title || "Untitled Article",
      author: article.byline || "",
      source: "article",
      sourceUrl: article.url,
      imageUrl: article.imageUrl || null,
      rawContent: article.content,
      saved: 0,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();

  // Evict oldest unsaved articles beyond the cap
  await db.run(
    sql`DELETE FROM books WHERE saved = 0 AND deleted_at IS NULL AND source = 'article'
     AND NOT ${sql.raw(UNSENT_REMOVAL)}
     AND id NOT IN (SELECT id FROM books WHERE saved = 0 AND deleted_at IS NULL AND source = 'article' ORDER BY created_at DESC LIMIT ${MAX_UNSAVED})`,
  );

  return id;
}
