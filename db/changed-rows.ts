/**
 * Which rows each upload changed, noted in the cloud along with it. A device that knows the cloud
 * up to some version then looks only at the rows of the uploads since, and not at the whole
 * library. See "Only what was changed" in docs/ARCHITECTURE.md.
 */
import type { Client, InStatement } from "@libsql/client/web";
import type { WrappedUserDb } from "./user-db";
import { getSyncMeta, setSyncMeta } from "./sync-local";
import type { KeysByTable } from "./sync-compare";

const NOTE = "changed_rows:";
/** Padded, so that the notes are in the order of their versions. */
const noteOf = (version: string) => `'${NOTE}' || printf('%012d', ${version})`;
const VERSION = "(SELECT CAST(value AS INTEGER) FROM sync_meta WHERE key = 'push_version')";

/** Of so many uploads. A device that was away for longer compares everything. */
export const NOTES_KEPT = 200;
/** All notes that one sync downloads, which gets through at 20 KB/s. Beyond, it compares. */
const MAX_LENGTH = 1_000_000;

/** `sync_meta` key: the last version of the cloud with a note that this device knows, and its tag. */
export const KNOWN_TAG_KEY = "compared_at_tag";
/** `sync_meta` key: when this device last compared everything. */
const WHOLE_AT_KEY = "compared_whole_at";
const WEEK_MS = 7 * 86_400_000;

/**
 * To come right after a batch has raised the version, in the same transaction: so each version has
 * one note, whoever uploads at the same time. An older copy of the cloud can count through the same
 * versions again, and the tag tells them apart.
 */
export const noteChanged = (tag: string, rows: KeysByTable): InStatement[] => [
  {
    sql: `INSERT OR REPLACE INTO sync_meta (key, value) SELECT ${noteOf(VERSION)}, ?
      WHERE total_changes() > (SELECT CAST(value AS INTEGER) + 1 FROM sync_meta WHERE key = 'push_mark')`,
    args: [JSON.stringify({ tag, rows: Object.fromEntries(rows) })],
  },
  {
    sql: `DELETE FROM sync_meta WHERE key >= '${NOTE}' AND key <= ${noteOf(`MAX(0, ${VERSION} - ${NOTES_KEPT})`)}`,
    args: [],
  },
];

/** The ids go along with the rows of an account. The notes stay, or other devices would send all. */
export const EMPTY_NOTES = `UPDATE sync_meta
  SET value = json_object('tag', json_extract(value, '$.tag'), 'rows', json_object())
  WHERE key LIKE '${NOTE}%'`;

export interface Changed {
  /** Of the note of the last version, if it has one. */
  tag: string | null;
  /** What was changed since the version that this device knows, or null if that is not known. */
  rows: KeysByTable | null;
}

/** What the uploads after `known` changed, up to `version`. Without `known` only the tag. */
export async function readChanged(
  db: WrappedUserDb,
  turso: Client,
  known: number | null,
  version: number,
): Promise<Changed> {
  const note = await knownNote(db);
  const from = known !== null && note?.version === known ? known : version;
  const { rows } = await turso.execute({
    sql: `SELECT COUNT(*) AS notes,
        MAX(iif(key = ${noteOf("?")}, json_extract(value, '$.tag'), NULL)) AS first,
        MAX(iif(key = ${noteOf("?")}, json_extract(value, '$.tag'), NULL)) AS last,
        iif(SUM(length(value)) <= ${MAX_LENGTH},
          json_group_array(json(value)) FILTER (WHERE key > ${noteOf("?")}), NULL) AS listed
      FROM sync_meta WHERE key >= ${noteOf("?")} AND key <= ${noteOf("?")}`,
    args: [from, version, from, from, version],
  });
  const { notes, first, last, listed } = rows[0];
  const isWhole =
    from < version &&
    first === note?.tag &&
    Number(notes) === version - from + 1 &&
    listed !== null;
  return {
    tag: last === null ? null : String(last),
    rows: isWhole ? keysOf(JSON.parse(String(listed))) : null,
  };
}

function keysOf(notes: { rows: Record<string, string[]> }[]): KeysByTable {
  const keys = new Map<string, Set<string>>();
  for (const { rows } of notes)
    for (const [table, some] of Object.entries(rows)) {
      const all = keys.get(table) ?? new Set();
      for (const key of some) all.add(key);
      keys.set(table, all);
    }
  return new Map([...keys].map(([table, some]) => [table, [...some]]));
}

/** This device knows all that the cloud had at `version`. Without a note the one before stays. */
export const noteKnown = async (db: WrappedUserDb, version: number, tag: string | null) => {
  if (tag) await setSyncMeta(db, KNOWN_TAG_KEY, `${version} ${tag}`);
};

export interface KnownNote {
  version: number;
  tag: string;
}

export async function knownNote(db: WrappedUserDb): Promise<KnownNote | null> {
  const [version, tag] = ((await getSyncMeta(db, KNOWN_TAG_KEY)) ?? "").split(" ");
  return tag ? { version: Number(version), tag } : null;
}

/** SQL for the tag of the note of a version, which is to be bound, and NULL if there is none. */
export const TAG_OF = `(SELECT json_extract(value, '$.tag') FROM sync_meta WHERE key = ${noteOf("?")})`;

/**
 * Whether the cloud, now at `version`, has another note in the place of this one. Then it is an
 * older copy that has counted on. Notes are only removed once they are old.
 */
export const isOtherCloud = (known: KnownNote, version: number, tag: string | null): boolean =>
  tag !== known.tag && version - known.version < NOTES_KEPT;

/**
 * Whether everything is to be compared again, should a fault of ours have missed something. Once a
 * week, which begins at another time for each device, so that they do not all do it at once.
 */
export async function isWholeDue(db: WrappedUserDb, mark: string): Promise<boolean> {
  const at = Date.parse((await getSyncMeta(db, WHOLE_AT_KEY)) ?? "");
  const begins = [...mark].reduce(
    (n, letter) => (n * 1_000_003 + letter.charCodeAt(0)) % WEEK_MS,
    0,
  );
  const weekOf = (time: number) => Math.floor((time - begins) / WEEK_MS);
  return Number.isNaN(at) || weekOf(at) !== weekOf(Date.now());
}

export const noteWhole = (db: WrappedUserDb, at: string) => setSyncMeta(db, WHOLE_AT_KEY, at);
