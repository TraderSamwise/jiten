/**
 * An upload can arrive and its answer be lost. So the cloud notes what it takes of each upload, and
 * the next sync of the device goes by that as by the answer. Only for what depends on it: the
 * built-in lists and the letter sizes. See "An answer that was lost" in docs/ARCHITECTURE.md.
 */
import type { InStatement } from "@libsql/client/web";

/** A version of a built-in list, or one of a book with a letter size chosen here at `chosenAt`. */
export interface Sent {
  key: string;
  at: string;
  chosenAt?: string;
  /** Of a list, made from what it says: another device can give another version the same date. */
  says?: number;
}

/** Each sync downloads them. What is not noted is sent again, as if it had not arrived. */
const MAX_NOTED = 50;

/** Its key in the cloud's `sync_meta`. `mark` is the key under which the device's pushes count. */
export const receiptKey = (mark: string) => `${mark}:taken`;

/**
 * To come before the rows in the same batch, as afterwards nobody could tell whose a version is.
 * The cloud takes only what is newer than it has. What it noted of other books and lists stays, and
 * of these if nothing is taken: another upload, from another tab too, can come before or after.
 */
export const leaveReceipt = (mark: string, sent: Sent[]): InStatement => {
  const isNewerThan = (table: string) =>
    `NOT EXISTS (SELECT 1 FROM ${table} t WHERE t.id = sent.id AND t.updated_at >= sent.at)`;
  return {
    sql: `INSERT OR REPLACE INTO sync_meta (key, value)
      WITH sent AS (SELECT value AS note, json_extract(value, '$.key') AS id,
          json_extract(value, '$.at') AS at FROM json_each(?)),
        taken AS (SELECT note, id FROM sent
          WHERE ${isNewerThan("built_in_lists")} AND ${isNewerThan("books")}),
        noted AS (SELECT value AS note, json_extract(value, '$.key') AS id
          FROM json_each((SELECT value FROM sync_meta WHERE key = ?)))
      SELECT ?, json_group_array(json(note)) FROM (
        SELECT note FROM taken UNION ALL
        SELECT note FROM noted WHERE id NOT IN (SELECT id FROM taken) LIMIT ${MAX_NOTED})`,
    args: [JSON.stringify(sent), receiptKey(mark), receiptKey(mark)],
  };
};
