import { describe, expect, it } from "vitest";
import { type FileToRead, fileOfText, openBackup, UnreadableBackupError } from "./backup-reader";

const NOTES = [
  { literal: "水", mnemonic: 'a "story", {with} [marks] \\ and \\" \n %41 𠮷', n: -1.5e-7 },
  { literal: "}]", mnemonic: null, n: 0 },
];
const ANSWERS = Array.from({ length: 2500 }, (_, i) => ({
  id: `a${i}`,
  // Also what the end of a row looks like.
  typed_answer: i % 3 ? "たべる\\" : i % 2 ? '"},{"],[' : null,
  correct: i % 2,
}));
const OLD = { version: 1, exportedAt: "x", tables: { practice_events: ANSWERS, notes: NOTES } };
const asColumns = (rows: object[]) => ({
  columns: Object.keys(rows[0]),
  rows: rows.map((row) => Object.values(row)),
});
const NEW = {
  version: 2,
  exportedAt: "x",
  data: { practice_events: asColumns(ANSWERS), notes: asColumns(NOTES) },
  counts: { practice_events: ANSWERS.length, notes: NOTES.length },
};

/** One that gives no more than so many bytes at once, and counts what it gives. */
function slow(text: string, most: number) {
  const file = fileOfText(text);
  const asked: number[] = [];
  const read: FileToRead["read"] = (from, length) => {
    asked.push(from);
    return file.read(from, Math.min(length, most));
  };
  return { file: { ...file, read }, asked };
}
async function readAll(file: FileToRead) {
  const backup = await openBackup(file);
  const answers: any[] = [];
  for await (const some of backup.historyOf("practice_events")) answers.push(...some);
  return { ...backup, answers };
}

describe.each([
  ["indented, as until December 2026", JSON.stringify(OLD, null, 2)],
  ["compact", JSON.stringify(OLD)],
  ["with the columns named once", JSON.stringify(NEW)],
  ["the same, indented by an editor", `\uFEFF${JSON.stringify(NEW, null, "\t")}\r\n`],
])("a file %s", (_, text) => {
  it.each([7, 64, 1000, 1_000_000])("is read %i bytes at a time", async (most) => {
    const { tables, history, answers } = await readAll(slow(text, most).file);
    expect(tables).toEqual({ notes: NOTES });
    expect(history).toEqual({ practice_events: ANSWERS.length });
    expect(answers).toEqual(ANSWERS);
  });

  it("is refused wherever it is cut off", async () => {
    const whole = text.trimEnd().length;
    const places = [0, 1, 20, 60, 200, whole >> 1, whole - 200, whole - 60, whole - 2, whole - 1];
    for (const end of places)
      await expect(openBackup(fileOfText(text.slice(0, end))), `at ${end}`).rejects.toThrow(
        UnreadableBackupError,
      );
  });

  it("is refused if a part is missing or doubled", async () => {
    const [from, to] = [text.indexOf('a1200"') + 2, text.indexOf('a1300"')];
    for (const broken of [text.slice(0, from) + text.slice(to + 9), `${text}${text.slice(-40)}`])
      await expect(openBackup(fileOfText(broken))).rejects.toThrow(UnreadableBackupError);
  });
});

it("reads the history again only from where it begins", async () => {
  const first = { version: 1, tables: { notes: Array(400).fill(NOTES[0]), review_logs: ANSWERS } };
  const { file, asked } = slow(JSON.stringify(first), 1000);
  const backup = await openBackup(file);
  const pieces = asked.length;
  asked.length = 0;
  const batches: any[] = [];
  for await (const some of backup.historyOf("review_logs")) batches.push(...some);
  expect(batches).toEqual(ANSWERS);
  expect(asked[0]).toBeGreaterThan(30_000);
  expect(asked.length).toBeLessThan(pieces);
});

it("does not hold more than a few pieces of a large file", async () => {
  const rows = Array.from({ length: 60_000 }, (_, i) => ({ id: `r${i}`, due: "2027-01-01" }));
  const { file } = slow(JSON.stringify({ version: 1, tables: { review_logs: rows } }), 50_000);
  let largest = 0;
  const backup = await openBackup(file);
  for await (const some of backup.historyOf("review_logs"))
    largest = Math.max(largest, some.length);
  expect(largest).toBeLessThan(5000);
});

it("says that a file of a newer app needs one, whatever else is in it", async () => {
  const text = '{"version":3,"something":[new]';
  await expect(openBackup(fileOfText(text))).rejects.toThrow("Update the app");
});

it.each([
  ["a counted row is missing", { ...NEW, counts: { practice_events: 2500, notes: 3 } }],
  ["a table is missing", { ...NEW, counts: { ...NEW.counts, lists: 1 } }],
  ["nothing was counted", { ...NEW, counts: undefined }],
  ["a row lacks a value", { ...NEW, data: { ...NEW.data, notes: { columns: ["a"], rows: [[]] } } }],
])("refuses a file in which %s", async (_, file) => {
  await expect(openBackup(fileOfText(JSON.stringify(file)))).rejects.toThrow("damaged");
});

it.each([
  "",
  "[]",
  "{}",
  '"x"',
  '{"version":1}',
  '{"tables":{"lists":[]}}',
  '{"list":{"name":"x"}}',
])("does not take %s for a backup", async (text) => {
  await expect(openBackup(fileOfText(text))).rejects.toThrow("not a backup of Jiten");
});

it("leaves it to the restore what to do with a table of an old file that is none", async () => {
  const tables = { lists: 5, srs_cards: [null, 3, [1], { id: "c" }], review_logs: [null, "x"] };
  const text = JSON.stringify({ version: 1, tables });
  const backup = await openBackup(fileOfText(text));
  expect(backup.tables).toEqual({ lists: 5, srs_cards: tables.srs_cards });
  expect(backup.history).toEqual({ review_logs: 2 });
});

it.each(["[,1]", "[1,,2]", "[1,]", "[,]"])("refuses a comma too many, as in %s", async (rows) => {
  const text = `{"version":1,"tables":{"lists":${rows}}}`;
  for (const most of [4, 5, 6, 7, 1000])
    await expect(openBackup(slow(text, most).file), `${most}`).rejects.toThrow("damaged");
});

it("does not pass over that the file is another one by the time the history is wanted", async () => {
  const tables = (count: number) => ({ review_logs: ANSWERS.slice(0, count) });
  const text = (count: number) => JSON.stringify({ version: 1, tables: tables(count) });
  let file = fileOfText(text(20));
  const backup = await openBackup({ size: file.size, read: (...part) => file.read(...part) });
  file = fileOfText(text(10).padEnd(file.size));
  await expect(async () => {
    for await (const _ of backup.historyOf("review_logs"));
  }).rejects.toThrow("damaged");
});

it("says why a file could not be read", async () => {
  const read = async () => Promise.reject(new Error("The disk was removed."));
  await expect(openBackup({ size: 100, read })).rejects.toThrow("The disk was removed.");
});
