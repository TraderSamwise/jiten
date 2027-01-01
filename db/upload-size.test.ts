/** What an upload sends, by the app's own library and its patch in `patches/`. */
import { createClient, type InStatement } from "@libsql/client/web";
import { beforeEach, expect, it } from "vitest";
import { answerOverHttp, createSyncServer } from "@/test/sync-server";

const PUT = `INSERT OR IGNORE INTO words (id, word, place) VALUES (?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET word = excluded.word, place = excluded.place`;
const word = (id: number, text = `word ${id}`, place = id / 3): InStatement => ({
  sql: PUT,
  args: [id, text, place],
});

let cloud: ReturnType<typeof createSyncServer>;
const bodies: string[] = [];
const client = createClient({
  url: "libsql://example.com",
  authToken: "token",
  fetch: async (request: Request) => {
    if (request.method === "GET") return new Response("", { status: 200 });
    bodies.push(await request.text());
    return answerOverHttp(cloud, bodies.at(-1)!);
  },
});

beforeEach(() => {
  bodies.length = 0;
  cloud = createSyncServer();
  cloud.exec("CREATE TABLE words (id INTEGER PRIMARY KEY, word TEXT UNIQUE, place REAL)");
});

it("names a statement once that all rows of a table share", async () => {
  const results = await client.migrate([
    ...Array.from({ length: 500 }, (_, i) => word(i + 1)),
    "SELECT COUNT(*) AS n FROM words",
  ]);
  expect(results[500].rows[0].n).toBe(500);
  expect(results.slice(0, 500).every(({ rowsAffected }) => rowsAffected === 1)).toBe(true);
  expect(bodies).toHaveLength(1);
  expect(bodies[0].split("INSERT OR IGNORE")).toHaveLength(2);
  expect(cloud.prepare("SELECT * FROM words WHERE id = 7").get()).toEqual({
    id: 7,
    word: "word 7",
    place: 7 / 3,
  });
});

it("still says which row the server refused, and takes none of them", async () => {
  await client.migrate([word(1), word(2)]);
  const refused = client.migrate([word(3), word(4), word(1, "word 2"), word(5)]);
  await expect(refused).rejects.toMatchObject({ statementIndex: 2, code: "SQLITE_CONSTRAINT" });
  expect(cloud.prepare("SELECT COUNT(*) FROM words").pluck().get()).toBe(2);
});

it("sends more kinds of statements than it can name", async () => {
  const some = Array.from({ length: 80 }, (_, i) => `SELECT ${i} AS n`);
  const results = await client.migrate([...some, ...some]);
  expect(results.map(({ rows }) => rows[0].n)).toEqual([...some, ...some].map((_, i) => i % 80));
});
