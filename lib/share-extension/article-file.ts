import { Directory, File, Paths } from "expo-file-system";
import type { SharedArticle } from "./article-link";

/** What the app and its share extension have in common, as in `app.config.js`. Nobody else gets there. */
const APP_GROUP = "group.tokyo.jiten.mobile";
/**
 * An article stays at least this long, as the app can start afresh while it opens it, for an update, and is
 * then given the same link once more.
 */
const KEPT_MS = 24 * 60 * 60_000;

/** Names begin with the time, so that nobody has to ask the file system for it. */
const newName = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
/** Also of a time to come, as the clock can have been set back since. */
const isRecent = (name: string) =>
  Math.abs(Date.now() - parseInt(name.split("-")[0], 36)) < KEPT_MS;

/** Where articles are left, without those of long ago. */
function openFolder(): Directory {
  const shared = Paths.appleSharedContainers[APP_GROUP];
  if (!shared) throw new Error("The app and its share extension have no folder in common.");
  const folder = new Directory(shared, "articles");
  folder.create({ intermediates: true, idempotent: true });
  for (const file of folder.list()) {
    try {
      if (!isRecent(file.name)) file.delete();
    } catch (err) {
      console.warn("[article-file] An old article stays:", err);
    }
  }
  return folder;
}

/** For the share extension: leaves an article for the app, and gives the link that tells of it. */
export function leaveArticle(article: SharedArticle): string {
  const name = newName();
  const file = new File(openFolder(), `${name}.json`);
  file.create();
  file.write(JSON.stringify(article));
  return `import-article?file=${name}`;
}

/** In the place of what was left, as the app can be given the same link once more. */
export function keepArticle(name: string, article: SharedArticle): void {
  new File(openFolder(), `${name}.json`).write(JSON.stringify(article));
}

/** For the start of the app. Opening the folder does it. */
export const clearOldArticles = (): void => void openFolder();

/**
 * The article that the share extension left under this name, or null if that was long ago: the app
 * gets its last link again whenever it starts afresh. Throws if there is none.
 */
export async function readLeftArticle(name: string): Promise<SharedArticle | null> {
  // A name, and no way to another folder.
  if (!/^[a-z\d]+-[a-z\d]+$/.test(name)) throw new Error("No article has such a name.");
  if (!isRecent(name)) return null;
  return JSON.parse(await new File(openFolder(), `${name}.json`).text());
}
