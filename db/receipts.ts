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
}

/** Its key in the cloud's `sync_meta`. `mark` is the key under which the device's pushes count. */
export const receiptKey = (mark: string) => `${mark}:taken`;

/**
 * To come before the rows in the same batch, since two devices can give a version the same date:
 * afterwards nobody could tell whose it is. The cloud takes only what is newer than it has.
 * What another tab sends a second time stays noted.
 */
export const leaveReceipt = (mark: string, sent: Sent[]): InStatement => {
  const isNewerThan = (table: string) => `NOT EXISTS (SELECT 1 FROM ${table} WHERE
    id = json_extract(sent.value, '$.key') AND updated_at >= json_extract(sent.value, '$.at'))`;
  return {
    sql: `INSERT OR REPLACE INTO sync_meta (key, value)
      SELECT ?, json_group_array(json(sent.value)) FROM json_each(?) AS sent
      WHERE (${isNewerThan("built_in_lists")} AND ${isNewerThan("books")})
        OR instr((SELECT value FROM sync_meta WHERE key = ?), json(sent.value)) > 0`,
    args: [receiptKey(mark), JSON.stringify(sent), receiptKey(mark)],
  };
};
