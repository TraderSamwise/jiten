import { and, eq, isNull, sql } from "drizzle-orm";
import { books } from "@/db/schema";
import { generateId } from "@/db/helpers";
import { startsEdit } from "@/db/web-lock";
import { getUserDrizzle } from "@/db/drizzle";
import type { WrappedUserDb } from "@/db/user-db";
import { capUnsaved, findPushedOut } from "./saved-books";
import { webAddress } from "./web-address";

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
    return webAddress(new URL(imageUrl, webAddress(url) ?? undefined).href);
  } catch {
    return null;
  }
}

/** The copy that is here already, if its text has not changed since. */
async function findCopy(userDb: WrappedUserDb, { url, content }: ArticleData) {
  const [known] = await getUserDrizzle(userDb)
    .select({ id: books.id, saved: books.saved })
    .from(books)
    .where(
      and(
        eq(books.source, "article"),
        eq(books.sourceUrl, webAddress(url) ?? ""),
        eq(books.rawContent, content),
        isNull(books.deletedAt),
      ),
    )
    .orderBy(sql`saved DESC`)
    .limit(1);
  return known;
}

/** The unsaved articles that would make room for this one. */
export const findPushedOutBy = async (userDb: WrappedUserDb, article: ArticleData) =>
  (await findCopy(userDb, article)) ? [] : findPushedOut(userDb, "articles");

/**
 * Import a web article into the books table (as unsaved/recent), where there is
 * room for ten of them. Those that go for it are only of `mayGo`, if that is given.
 * Returns the new book ID, or that of the copy already here, which has the
 * user's place in it. A page whose text has changed since is another article.
 */
export async function importArticle(
  userDb: WrappedUserDb,
  article: ArticleData,
  mayGo?: string[],
): Promise<string> {
  const db = getUserDrizzle(userDb);
  const id = generateId();
  const now = new Date().toISOString();

  const known = await startsEdit(findCopy(userDb, article));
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
      sourceUrl: webAddress(article.url) ?? "",
      imageUrl: article.imageUrl ? pictureAddress(article) : null,
      rawContent: article.content,
      saved: 0,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();

  await capUnsaved(userDb, "articles", [id], mayGo);

  return id;
}
