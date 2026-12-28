import { and, eq, isNull, sql } from "drizzle-orm";
import { books } from "@/db/schema";
import { generateId } from "@/db/helpers";
import { startsEdit } from "@/db/web-lock";
import { getUserDrizzle } from "@/db/drizzle";
import type { WrappedUserDb } from "@/db/user-db";
import { capUnsaved } from "./saved-books";

export interface ArticleData {
  title: string;
  content: string;
  url: string;
  byline: string;
  imageUrl: string;
}

/** A page can give its picture without a site, as in `/img/ogp.png` or `//cdn.example.com/ogp.png`. */
function pictureAddress({ imageUrl, url }: ArticleData): string | null {
  try {
    return new URL(imageUrl, url || undefined).href;
  } catch {
    return null;
  }
}

/**
 * Import a web article into the books table (as unsaved/recent), where there is
 * room for ten of them.
 * Returns the new book ID, or that of the copy already here, which has the
 * user's place in it. A page whose text has changed since is another article.
 */
export async function importArticle(userDb: WrappedUserDb, article: ArticleData): Promise<string> {
  const db = getUserDrizzle(userDb);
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
      imageUrl: article.imageUrl ? pictureAddress(article) : null,
      rawContent: article.content,
      saved: 0,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();

  await capUnsaved(userDb, "articles", [id]);

  return id;
}
