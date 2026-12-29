/**
 * Two furigana readings reported from the reader on 2026-11-08, both on a
 * kanji standing alone in its run.
 *
 * The resolver and the tap read the same characters and disagree: the ruby over
 * 娘 says じょう while tapping it says むすめ. Pinned here because the fix is a
 * ranking change and this is where it would show.
 */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { resolveFuriganaBatch } from "./furigana";
import { smartLookupWithOffset } from "./lookup";

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  dict?.close();
  ext?.close();
});
const wrap = (db: Database.Database) => ({
  async getAllAsync<T>(sql: string, p?: unknown[]): Promise<T[]> {
    return db.prepare(sql).all(...(p ?? [])) as T[];
  },
  async getFirstAsync<T>(sql: string, p?: unknown[]): Promise<T | null> {
    return (db.prepare(sql).get(...(p ?? [])) as T) ?? null;
  },
});

describe.skipIf(!hasBothDbs)("furigana over a kanji standing alone", () => {
  /**
   * JMdict holds two common entries spelled 娘: 1355930 娘/じょう and 1531190
   * 娘/むすめ. The tap ranked むすめ first and the resolver wrote じょう over
   * every bare 娘 on the page — a ranking disagreement between two readers of
   * the same table, not a missing rule.
   */
  it("娘 reads むすめ, the same word the tap answers", async () => {
    const furigana = await resolveFuriganaBatch(["娘"], wrap(dict!), wrap(ext!));
    expect(furigana["娘"]?.reading).toBe("むすめ");

    const text = "娘の無事を黙ってられるか";
    const [top] = await smartLookupWithOffset(text, 0, wrap(dict!), wrap(ext!));
    expect(top.entries[0].kana[0].text).toBe("むすめ");
  });

  /**
   * The same tie, on the commonest word there is. 人 before kana — 人が, 人は —
   * is ひと, and the reader was printing じん over it. This one surface is 65
   * of the 100 chunks the render sweep moves.
   */
  it("人 reads ひと, not じん", async () => {
    const furigana = await resolveFuriganaBatch(["人", "仏", "瓦", "米"], wrap(dict!), wrap(ext!));
    expect(furigana["人"]?.reading).toBe("ひと");
    expect(furigana["仏"]?.reading).toBe("ほとけ");
    expect(furigana["瓦"]?.reading).toBe("かわら");
    expect(furigana["米"]?.reading).toBe("こめ");
  });

  /** What the published dictionary answers, the furigana and the tap alike. */
  it.each(
    (
      "本ほん 件けん 敵てき 席せき 詩し 字じ 文ぶん 門もん 円えん 案あん 軍ぐん 市し 面めん 気き 点てん 服ふく " +
      "娘むすめ 心こころ 空そら 床ゆか 角かど 音おと 街まち 眼め 主ぬし 頭あたま 外そと 秋あき 金かね"
    ).split(" "),
  )("%s", async (pair) => {
    const [literal, reading] = [pair[0], pair.slice(1)];
    const furigana = await resolveFuriganaBatch([literal], wrap(dict!), wrap(ext!));
    expect(furigana[literal]?.reading).toBe(reading);
    for (const after of ["が", "。"]) {
      const [top] = await smartLookupWithOffset(`。${literal}${after}`, 1, wrap(dict!), wrap(ext!));
      expect(top.entries[0].kana[0].text).toBe(reading);
    }
  });

  it("勢, 取, 問 and 願 are no suffixes, and 願 is the prayer", async () => {
    const furigana = await resolveFuriganaBatch(["勢", "取", "問", "願"], wrap(dict!), wrap(ext!));
    expect(["勢", "取", "問", "願"].map((literal) => furigana[literal]?.reading)).toEqual([
      "いきおい",
      "とり",
      "とい",
      "がん",
    ]);
  });

  /**
   * A compound is untouched: the kun preference is only for a kanji standing
   * on its own, because an on reading of a single character is normally part
   * of a compound and a compound would be a longer surface.
   */
  it("leaves compounds alone", async () => {
    const furigana = await resolveFuriganaBatch(["人間", "米国", "瓦解"], wrap(dict!), wrap(ext!));
    expect(furigana["人間"]?.reading).toBe("にんげん");
    expect(furigana["米国"]?.reading).toBe("べいこく");
    expect(furigana["瓦解"]?.reading).toBe("がかい");
  });

  /**
   * 遅え is the colloquial 遅い, which nothing in the dictionary spells, so the
   * kanji run is the single character 遅 and the resolver falls back to the
   * on-reading — and marks it a name. Fixing this is the same 〜い → 〜え rule
   * the tap needs (see lookup.reported-taps.test.ts); there is no furigana-side
   * fix, because by the time the resolver sees 遅 alone the verb is gone.
   */
  it("遅 in 遅えよ gets the on-reading, as a name", async () => {
    const furigana = await resolveFuriganaBatch(["遅"], wrap(dict!), wrap(ext!));
    expect(furigana["遅"]?.reading).toBe("ち");
    expect(furigana["遅"]?.isName).toBe(true);
  });
});
