import { Directory, File, Paths } from "expo-file-system";
import type { SharedArticle } from "./article-link";

/** What the app and its share extension have in common, as in `app.config.js`. Nobody else gets there. */
const APP_GROUP = "group.tokyo.jiten.mobile";
/**
 * An article stays this long, as the app can start afresh while it opens it, for an update, and is
 * then given the same link once more.
 */
const KEPT_MS = 60 * 60_000;

/** Names begin with the time, so that nobody has to ask the file system for it. */
const newName = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
const timeOf = (name: string) => parseInt(name.split("-")[0], 36);

/** Where articles are left, without those of long ago. */
function openFolder(): Directory {
  const shared = Paths.appleSharedContainers[APP_GROUP];
  if (!shared) throw new Error("The app and its share extension have no folder in common.");
  const folder = new Directory(shared, "articles");
  folder.create({ intermediates: true, idempotent: true });
  for (const file of folder.list()) {
    // Also one of a time to come, as the clock can have been set back since.
    const isRecent = Math.abs(Date.now() - timeOf(file.name)) < KEPT_MS;
    try {
      if (!isRecent) file.delete();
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

/** The article that the share extension left under this name. Throws if there is none. */
export async function readLeftArticle(name: string): Promise<SharedArticle> {
  // A name, and no way to another folder.
  if (!/^[a-z\d]+-[a-z\d]+$/.test(name)) throw new Error("No article has such a name.");
  return JSON.parse(await new File(openFolder(), `${name}.json`).text());
}
