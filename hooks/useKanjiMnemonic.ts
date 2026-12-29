import { useState, useEffect, useCallback, useRef } from "react";
import { useUserDb } from "@/db/user-provider";
import { useDatabase } from "@/db/provider";
import { useSync } from "@/db/sync-provider";
import { updateAssociationsForNote } from "@/db/primitive-associations";

interface KanjiNote {
  literal: string;
  mnemonic: string | null;
  keyword: string | null;
  /** The read failed, so the two above being null means "unknown", not "none". */
  readFailed: boolean;
}

export function useKanjiMnemonic(literal: string) {
  const userDb = useUserDb();
  const courseDb = useDatabase().course?.db ?? null;
  const { markDirty } = useSync();
  const [note, setNote] = useState<KanjiNote | null>(null);
  const shown = note?.literal === literal ? note : null;
  const wanted = useRef(literal);
  wanted.current = literal;

  /** Never rejects. What was read before stays if this read fails. */
  const reload = useCallback(async () => {
    if (!userDb || !literal) return;
    let read: KanjiNote | null = null;
    try {
      const row = await userDb.getFirstAsync<{ mnemonic: string; keyword: string | null }>(
        "SELECT mnemonic, keyword FROM user_kanji_notes WHERE literal = ? AND deleted_at IS NULL",
        [literal],
      );
      read = {
        literal,
        mnemonic: row?.mnemonic || null,
        keyword: row?.keyword || null,
        readFailed: false,
      };
    } catch {
      // The database wrapper has reported it.
    }
    if (wanted.current !== literal) return;
    setNote(
      (before) =>
        read ??
        (before?.literal === literal
          ? before
          : { literal, mnemonic: null, keyword: null, readFailed: true }),
    );
  }, [userDb, literal]);

  useEffect(() => {
    reload();
  }, [reload]);

  /**
   * Writes the one column, because this page may have read the other before
   * another page, or a sync, changed it. Rejects if the text was not stored.
   */
  const save = useCallback(
    async (column: "mnemonic" | "keyword", text: string) => {
      if (!userDb || !literal) throw new Error("The database is not open, so this was not saved.");
      const value = text.trim() || null;
      const other = column === "mnemonic" ? "keyword" : "mnemonic";
      const now = new Date().toISOString();
      setNote((before) => ({
        ...(before?.literal === literal
          ? before
          : { literal, mnemonic: null, keyword: null, readFailed: false }),
        [column]: value,
      }));
      try {
        // Neither touches a note that already says this: a newer date would
        // win over what another device wrote in the meantime.
        const { changes } = value
          ? await userDb.runAsync(
              `INSERT INTO user_kanji_notes (literal, mnemonic, keyword, updated_at) VALUES (?, ?, ?, ?)
               ON CONFLICT(literal) DO UPDATE SET
                 ${column} = excluded.${column},
                 ${other} = CASE WHEN deleted_at IS NULL THEN ${other} ELSE excluded.${other} END,
                 updated_at = excluded.updated_at,
                 deleted_at = NULL
               WHERE deleted_at IS NOT NULL OR ${column} IS NOT excluded.${column}`,
              [
                literal,
                column === "mnemonic" ? value : "",
                column === "keyword" ? value : null,
                now,
              ],
            )
          : await userDb.runAsync(
              `UPDATE user_kanji_notes SET
                 ${column} = ${column === "mnemonic" ? "''" : "NULL"},
                 updated_at = ?,
                 deleted_at = CASE WHEN COALESCE(${other}, '') = '' THEN ? END
               WHERE literal = ? AND deleted_at IS NULL AND COALESCE(${column}, '') <> ''`,
              [now, now, literal],
            );
        if (changes > 0) markDirty();
      } finally {
        await reload();
      }
      if (column === "mnemonic") {
        // Keep the personal association index in step with the saved story (best-effort).
        updateAssociationsForNote(userDb, courseDb, literal, value).catch(() => {});
      }
    },
    [userDb, courseDb, literal, markDirty, reload],
  );

  const saveMnemonic = useCallback((text: string) => save("mnemonic", text), [save]);
  const saveKeyword = useCallback((text: string) => save("keyword", text), [save]);

  return {
    mnemonic: shown?.mnemonic ?? null,
    keyword: shown?.keyword ?? null,
    // Until this is true, `mnemonic` being null means "not read yet", not "none".
    loaded: shown !== null,
    readFailed: shown?.readFailed ?? false,
    reload,
    saveMnemonic,
    saveKeyword,
  };
}
