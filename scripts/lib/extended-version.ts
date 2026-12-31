import Database from "better-sqlite3";
import * as fs from "fs";

/** Above that of the file and of the manifest, or devices would not fetch the next one. */
export function nextExtendedVersion(extendedPath: string, manifestVersion = 0): number {
  if (!fs.existsSync(extendedPath)) return manifestVersion + 1;
  const db = new Database(extendedPath, { readonly: true });
  try {
    const own = db.prepare("SELECT value FROM ext_meta WHERE key = 'version'").pluck().get();
    return Math.max(Number(own ?? 0), manifestVersion) + 1;
  } finally {
    db.close();
  }
}

export function setExtendedVersion(db: Database.Database, version: number): void {
  db.prepare("INSERT OR REPLACE INTO ext_meta (key, value) VALUES ('version', ?)").run(
    String(version),
  );
}
