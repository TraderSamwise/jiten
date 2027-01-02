import type * as SQLite from "expo-sqlite";

import { getAcceptedReadings } from "@/lib/typing-utils";
import { getEntries } from "./search";

/** The words with the same text in all their meanings, in the order a card has them. */
const SAME_MEANING = `
  WITH meaning AS (
    SELECT entry_id, group_concat(glosses, char(10)) AS text
    FROM (SELECT entry_id, glosses FROM senses
          WHERE entry_id IN (SELECT value FROM json_each(?)) ORDER BY entry_id, id)
    GROUP BY entry_id
  )
  SELECT json_group_array(entry_id) AS ids FROM meaning GROUP BY text HAVING count(*) > 1`;

/**
 * For each of these words that shares its whole meaning with others of them, what may be typed for those: どなた has だれ
 * and 誰.
 * One query for all of them, as a list may have ten thousand.
 */
export async function readTwinReadings(
  dictDb: SQLite.SQLiteDatabase,
  entryIds: number[],
): Promise<Map<number, string[]>> {
  const rows = await dictDb.getAllAsync<{ ids: string }>(SAME_MEANING, [JSON.stringify(entryIds)]);
  const groups = rows.map((row) => JSON.parse(row.ids) as number[]);
  const entries = await getEntries(dictDb, groups.flat());
  const readings = new Map(entries.map((entry) => [entry.id, getAcceptedReadings(entry)]));
  return new Map(
    groups.flatMap((ids) =>
      ids.map((id) => [
        id,
        ids.filter((other) => other !== id).flatMap((other) => readings.get(other) ?? []),
      ]),
    ),
  );
}
