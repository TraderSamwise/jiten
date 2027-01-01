/** The due cards of all lists in one query, held against the count that the page of each list has. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@/test/test-db";
import { countDueByList } from "./due-counts";
import { countDueCards } from "./missing-cards";
import { countSimpleCards } from "./simple-queue";
import { dateToSrsEpochDays } from "@/stores/simple-srs";

const HOUR = 3_600_000;
let db: ReturnType<typeof createTestDb>;

beforeEach(() => {
  db = createTestDb();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  db.close();
});

/** The same numbers each time. */
function randomOf(seed: number) {
  let state = seed;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
}

const addList = (id: string, mode: string, perSession: number | null = null) =>
  db.runAsync(
    `INSERT INTO lists (id, name, flashcard_mode, new_per_session, created_at, updated_at)
     VALUES (?, '', ?, ?, '', '')`,
    [id, mode, perSession],
  );

/** A word in a list with a card that has a schedule of each mode, due at a time. */
async function addCard(
  listId: string,
  word: number,
  card: { state: number; due: number; stage: number | null; interval: number | null },
) {
  await db.runAsync(
    "INSERT INTO list_entries (id, list_id, entry_id, added_at, updated_at) VALUES (?, ?, ?, '', '')",
    [`${listId}/${word}`, listId, word],
  );
  const due = new Date(card.due);
  await db.runAsync(
    `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
       scheduled_days, reps, lapses, state, simple_stage, simple_n, simple_interval, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, 1, 1, 1, 1, 0, ?, ?, ?, ?, '', '')`,
    [
      `${listId}/${word}`,
      word,
      listId,
      due.toISOString(),
      card.state,
      card.stage,
      card.stage === 1 ? dateToSrsEpochDays(due) : card.stage,
      card.interval,
    ],
  );
}

it("counts a word of two lists in each by the card it has there, in the mode of the list", async () => {
  const [past, future] = [Date.now() - 50 * HOUR, Date.now() + 200 * HOUR];
  for (const [id, mode] of [
    ["fsrs", "srs"],
    ["simple", "simple_srs"],
    ["inOrder", "add_order"],
    ["gone", "srs"],
    ["later", "simple_srs"],
  ])
    await addList(id, mode);
  for (const word of [1, 2]) {
    await addCard("fsrs", word, { state: 2, due: past, stage: null, interval: null });
    await addCard("inOrder", word, { state: 2, due: past, stage: 1, interval: 1 });
    await addCard("gone", word, { state: 2, due: past, stage: 1, interval: 1 });
    await addCard("later", word, { state: 2, due: future, stage: 1, interval: 20 });
  }
  await addCard("simple", 1, { state: 0, due: past, stage: 1, interval: 1 });
  await db.runAsync("UPDATE lists SET deleted_at = 'x' WHERE id = 'gone'");
  expect(await countDueByList(db, 3)).toEqual(
    new Map([
      ["fsrs", 2],
      ["simple", 1],
    ]),
  );
});

describe("the number of each list is that of its session", () => {
  it.each([
    ["Europe/Berlin", 3, "2026-05-14T09:00:00"],
    ["Europe/Berlin", 3, "2026-05-15T02:59:59"],
    ["Europe/Berlin", 3, "2026-05-15T03:00:00"],
    ["Asia/Tokyo", 0, "2026-05-15T00:00:00"],
    // The hour that the day begins at is left out, and comes twice.
    ["Europe/Berlin", 2, "2026-03-29T12:00:00"],
    ["Europe/Berlin", 2, "2026-10-25T12:00:00"],
    ["America/Los_Angeles", 1, "2026-11-01T12:00:00"],
    ["America/Los_Angeles", 4, "2026-11-01T03:30:00"],
    ["America/Los_Angeles", 4, "2026-03-08T12:00:00"],
  ])("in %s with a day from %i:00 at %s", async (zone, resetHour, now) => {
    vi.stubEnv("TZ", zone);
    vi.useFakeTimers({ now: new Date(now), toFake: ["Date"] });
    const random = randomOf(7);
    const lists = ["srs", "simple_srs"].flatMap((mode) =>
      [1, 5, null].map((perSession) => ({ id: `${mode}/${perSession}`, mode, perSession })),
    );
    await db.runAsync("BEGIN");
    for (const { id, mode, perSession } of lists) {
      await addList(id, mode, perSession);
      for (let word = 1; word <= 120; word++)
        await addCard(id, word, {
          state: Math.floor(random() * 4),
          // Mostly of whole hours, which the day begins at.
          due: Date.now() + Math.round(random() * 80 - 40) * HOUR + (random() < 0.3 ? 1 : 0),
          stage: [null, 0, 1, 1][Math.floor(random() * 4)],
          interval: random() < 0.1 ? null : Math.round(random() * 60) / 24,
        });
    }
    await db.runAsync("UPDATE srs_cards SET deleted_at = 'x' WHERE entry_id % 20 = 0");
    await db.runAsync("UPDATE list_entries SET deleted_at = 'x' WHERE entry_id % 15 = 0");
    await db.runAsync("COMMIT");

    const counts = await countDueByList(db, resetHour);
    for (const { id, mode } of lists) {
      const inSession =
        mode === "srs"
          ? await countDueCards(db, id, resetHour)
          : (await countSimpleCards(db, id, resetHour)).due;
      expect(inSession).toBeGreaterThan(0);
      expect([id, counts.get(id)]).toEqual([id, inSession]);
    }
  });
});
