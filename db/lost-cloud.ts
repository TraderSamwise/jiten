/**
 * The host can lose an account's database, and then an empty one, or an older copy, stands in its
 * place. The devices still have everything. So each leaves a mark of its own in the cloud, which
 * counts its pushes, and sends all of its data again if the cloud has less than the device knows.
 * See "A cloud that was lost" in docs/ARCHITECTURE.md.
 */
import type { Client, InStatement } from "@libsql/client/web";
import { isOtherCloud, KNOWN_TAG_KEY, knownNote, type KnownNote } from "./changed-rows";
import { askServer, sendClearing, type ServerState } from "./cleared-history";
import { isStorageFullError, serverRefusalMessage } from "./db-errors";
import { generateId } from "./helpers";
import { SESSIONS_CLEARED_UNTIL_KEY, takeNothingAsSent } from "./sync-helpers";
import {
  CARDS_MOVED_KEY,
  COMPARED_VERSION_KEY,
  getSyncMeta,
  KNOWN_VERSIONS,
  NotStoredError,
  setSyncMeta,
  writeForSure,
} from "./sync-local";
import { COLUMNS_CACHE_KEY, prepareServer, SCHEMA_VERSION_KEY } from "./sync-schema";
import type { WrappedUserDb } from "./user-db";

/**
 * Which mark in the cloud is this device's, and after a space what it is known to have counted, if
 * it is there, and then the version and the tag of its last upload. In one note, as two tabs of a
 * browser can sync at once, each with its own mark.
 */
const MARK_KEY = "mark_in_cloud";

async function readMark(db: WrappedUserDb) {
  const [mark, pushes, version, tag] = ((await getSyncMeta(db, MARK_KEY)) ?? "").split(" ");
  const note: KnownNote | null = tag ? { version: Number(version), tag } : null;
  return { mark, pushes, note };
}

/** No device ever had a version this much higher, so older builds compare as well. */
const VERSION_STEP = 1000;

/** Counts a batch in this device's mark, if it raised the version. To come right after that. */
export const countPush = (mark: string): InStatement => ({
  sql: `INSERT INTO sync_meta (key, value) SELECT ?, 1
    WHERE ? <> '' AND total_changes() >
      (SELECT CAST(value AS INTEGER) + 1 FROM sync_meta WHERE key = 'push_mark')
    ON CONFLICT(key) DO UPDATE SET value = value + 1`,
  args: [mark, mark],
});

/**
 * What the cloud has counted, along with the note that it was sent: both, or it is sent again.
 * Without a new `note` that of the last upload stays.
 */
export async function notePushes(
  db: WrappedUserDb,
  mark: string,
  pushes: number,
  note?: KnownNote | null,
): Promise<void> {
  const last = note ?? (await readMark(db)).note;
  await setSyncMeta(
    db,
    MARK_KEY,
    [mark, pushes, ...(last ? [last.version, last.tag] : [])].join(" "),
  );
}

/** The cloud lacks what this device knows to have been there. */
class LostCloudError extends Error {
  constructor() {
    super("The cloud has lost what this device had sent.");
    this.name = "LostCloudError";
  }
}

async function askCloud(db: WrappedUserDb, turso: Client) {
  const { mark, pushes, note: sent } = await readMark(db);
  const compared = Number((await getSyncMeta(db, COMPARED_VERSION_KEY)) ?? 0);
  const clearedUntil = (await getSyncMeta(db, SESSIONS_CLEARED_UNTIL_KEY)) ?? "";
  // An upload of this device can be later than what it knows of others. The cloud has all before it.
  const known = await knownNote(db);
  const note = sent && sent.version > (known?.version ?? 0) ? sent : known;
  const isShort = (server: ServerState) =>
    // A clearing raises no version and no count, and that date never goes back.
    (server.until ?? "") < clearedUntil ||
    (pushes !== undefined && (server.pushes ?? -1) < Number(pushes)) ||
    // It only ever rises. What is lost then can be what other devices had sent.
    server.version < compared ||
    // Others have brought it back to there, maybe with the same mark.
    (note !== null && isOtherCloud(note, server.version, server.tag));
  const ask = (surely: boolean) => askServer(turso, mark, surely, note?.version);
  let server = await ask(false).catch((err) => {
    if (!isLostCloud(err)) throw err;
  });
  if (!server || isShort(server)) server = await ask(true);
  if (isShort(server)) throw new LostCloudError();
  return { server, mark, counted: pushes === undefined ? null : Number(pushes) };
}

/**
 * Asks the cloud for its state, and leaves this device's mark if it has none yet. Throws if the
 * cloud was lost, before anything is sent or taken by what this device knows of it.
 */
export async function meetCloud(
  db: WrappedUserDb,
  turso: Client,
): Promise<{ server: ServerState; mark: string }> {
  const { server, mark: own, counted } = await askCloud(db, turso);
  if (counted !== null) {
    // An upload arrived whose answer did not. What it brought may be taken for sent from here on,
    // see `receipts.ts`, and then its loss has to be noticed too.
    if ((server.pushes ?? 0) > counted) await notePushes(db, own, server.pushes!).catch(() => {});
    return { server, mark: own };
  }
  const mark = own || `pushes_of:${generateId()}`;
  try {
    // Before the cloud gets it, or each try of a device without room would leave another one.
    await setSyncMeta(db, MARK_KEY, mark);
    await turso.execute({
      sql: "INSERT OR IGNORE INTO sync_meta (key, value) VALUES (?, 0)",
      args: [mark],
    });
    await writeForSure(db, async (tx) => {
      await notePushes(tx, mark, 0);
      // The cloud may have been lost before this device had a mark there.
      await tx.runAsync("DELETE FROM sync_meta WHERE key = ?", [COMPARED_VERSION_KEY]);
    });
  } catch (err) {
    // A device without room can still send, and a cloud that takes nothing can be read.
    const isNoRoom = isStorageFullError(err) || err instanceof NotStoredError;
    if (!isNoRoom && !serverRefusalMessage(err)) throw err;
    return { server, mark: own };
  }
  return { server, mark };
}

/** Whether something failed because the cloud is not what this device took it to be. */
export function isLostCloud(err: unknown): boolean {
  if (err instanceof LostCloudError) return true;
  // Of the cloud's client, as this device's own database has other errors.
  return (
    err instanceof Error &&
    err.name.startsWith("Libsql") &&
    /no such (table|column)|has no column named/i.test(err.message)
  );
}

/** Throws unless the cloud is known to have what was sent. For before this device gives it up. */
export async function requireKnownCloud(db: WrappedUserDb, turso: Client): Promise<void> {
  try {
    await askCloud(db, turso);
  } catch (err) {
    if (!isLostCloud(err)) throw err;
    throw new Error("The cloud has lost what this device had sent. Sync first, to send it again.", {
      cause: err,
    });
  }
}

/**
 * Sets the cloud up, and has this sync send everything. What tells that the cloud was lost goes
 * last: should this break off, the next sync sees it too.
 */
export async function beginAnew(db: WrappedUserDb, turso: Client): Promise<void> {
  const { mark, pushes = 0 } = await readMark(db);
  const compared = Number((await getSyncMeta(db, COMPARED_VERSION_KEY)) ?? 0);
  const clearedUntil = await getSyncMeta(db, SESSIONS_CLEARED_UNTIL_KEY);
  await writeForSure(db, async (tx) => {
    await takeNothingAsSent(tx);
    // Nor does a built-in list there go back to what is here, so the larger place stays.
    await tx.runAsync(
      `DELETE FROM sync_meta WHERE key LIKE '${KNOWN_VERSIONS}%' OR key IN (?, ?, ?)`,
      [SCHEMA_VERSION_KEY, COLUMNS_CACHE_KEY, CARDS_MOVED_KEY],
    );
  });
  await prepareServer(db, turso);
  const version =
    "COALESCE((SELECT CAST(value AS INTEGER) FROM sync_meta WHERE key = 'push_version'), 0)";
  const results = await turso.batch(
    [
      {
        // Not if only a column was missing, or a fault of ours there would wake every device.
        sql: `INSERT OR REPLACE INTO sync_meta (key, value)
          SELECT 'push_version', ${VERSION_STEP} + MAX(?, ${version}) WHERE ${version} < ? OR
            COALESCE((SELECT CAST(value AS INTEGER) FROM sync_meta WHERE key = ?), -1) < ?`,
        args: [compared, compared, mark, Number(pushes)],
      },
      // Another device may still have that history, and send it. The date is by the server's clock.
      ...(clearedUntil ? sendClearing(clearedUntil, clearedUntil) : []),
      `SELECT value FROM sync_meta WHERE key = '${SESSIONS_CLEARED_UNTIL_KEY}'`,
    ],
    "write",
  );
  // The cloud refuses the date if sessions were brought in since. Then that stands, and the date
  // goes, or each sync would take the cloud for lost. Else it stays, should this happen again.
  const inCloud = String(results[results.length - 1].rows[0]?.value ?? "");
  await db.runAsync("DELETE FROM sync_meta WHERE key IN (?, ?, ?) OR (key = ? AND value > ?)", [
    ...[MARK_KEY, COMPARED_VERSION_KEY, KNOWN_TAG_KEY, SESSIONS_CLEARED_UNTIL_KEY, inCloud],
  ]);
}
