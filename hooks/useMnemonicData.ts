import { useEffect, useState } from "react";
import { useUserDb } from "@/db/user-provider";
import { useDatabase } from "@/db/provider";
import { getKanjiBatchAsync, getPrimitivesForKanjiAsync } from "@/db/kanji-search";
import type { KanjiPrimitive } from "@/db/types";

export interface MnemonicData {
  mnemonic: string | null;
  /** What `{self}` stands for in the story: the keyword, or the meaning of a kanji without one. */
  self: string | null;
  primaryKeywords: string[];
  primitives: KanjiPrimitive[];
}

const EMPTY: MnemonicData = {
  mnemonic: null,
  self: null,
  primaryKeywords: [],
  primitives: [],
};

export function useMnemonicData(literal: string | null | undefined): MnemonicData {
  const userDb = useUserDb();
  const { dictDb, course } = useDatabase();
  const [data, setData] = useState<MnemonicData>(EMPTY);

  useEffect(() => {
    if (!userDb || !dictDb || !literal) {
      setData(EMPTY);
      return;
    }
    let cancelled = false;

    (async () => {
      const noteRow = await userDb.getFirstAsync<{ mnemonic: string; keyword: string | null }>(
        "SELECT mnemonic, keyword FROM user_kanji_notes WHERE literal = ? AND deleted_at IS NULL",
        [literal],
      );
      if (cancelled) return;
      const mnemonic = noteRow?.mnemonic ?? null;
      if (!mnemonic) {
        // Not EMPTY: a keyword override with no story still has to reach the
        // keyword face, which would otherwise silently show Heisig's instead.
        setData({
          mnemonic: null,
          self: null,
          primaryKeywords: noteRow?.keyword ? [noteRow.keyword] : [],
          primitives: [],
        });
        return;
      }

      const [selfBatch, primitives] = await Promise.all([
        getKanjiBatchAsync(dictDb, [literal]),
        course?.db
          ? getPrimitivesForKanjiAsync(course.db, literal)
          : Promise.resolve<KanjiPrimitive[]>([]),
      ]);
      if (cancelled) return;

      const primaryKeywords = [noteRow?.keyword, course?.frames.get(literal)?.keyword].filter(
        (keyword) => !!keyword,
      ) as string[];
      const self = primaryKeywords[0] ?? selfBatch[0]?.meanings[0] ?? null;

      setData({ mnemonic, self, primaryKeywords, primitives });
    })().catch(() => {
      if (!cancelled) setData(EMPTY);
    });

    return () => {
      cancelled = true;
    };
  }, [userDb, dictDb, course, literal]);

  return data;
}
