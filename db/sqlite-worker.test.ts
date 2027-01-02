/** What the patches to expo-sqlite's worker are for. */
import { readFileSync } from "fs";
import { gunzipSync } from "zlib";
import Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { classifyOpenError } from "@/db/db-errors";
import { USER_DB_MIGRATIONS } from "@/db/user-migrations";
import { Opfs, startWorker, type SqliteWorker } from "@/test/sqlite-worker";

let opfs: Opfs;
beforeEach(() => {
  opfs = new Opfs();
});

const count = async (worker: SqliteWorker, where = "1") =>
  (await worker.getFirstAsync<{ n: number }>(`SELECT count(*) AS n FROM t WHERE ${where}`))!.n;

/** A user database in its file, written by the SQLite 3.50.3 that expo-sqlite 16 brings. */
const SAVED_FILE = `H4sIAAAAAAACA+3XMUoDURDG8XkvEkghKwgu6aZUkIh6AVd5SHAVXV9hCpENWWEhUciuhQewUVtJ7RWSTq8TRNLbS4JY
2Gir/n8wAzNM9XWzdlVk/UanLfinTHV0tjFYXxqdkgUAAAAA/F3HR3FeZnp+2e+lpW7KghgjW6oiYj/q81EUkbkv83esNG4X56fHwVCCIXkD
AAAAAPAzsamGYWiuy7Tdzbp5URazZncSF3mnPtqOnc5Wupx3tHng3a5L9DBp7kdJS/dca1Uv0l6m3p34lelvboOJBG/BhGwBAAAAAPjtarYi
9fHzw/jprmYqUn8Z3Lw+3r8DAZ9FqAAwAAA=`;

const WASM = readFileSync("node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm");

describe("the patched SQLite worker", () => {
  it("opens the file that a browser has stored, and writes it the same way", async () => {
    const saved = new Uint8Array(gunzipSync(Buffer.from(SAVED_FILE, "base64")));
    opfs.files.set("00o58r8l9fo", saved);
    // The other five of the pool, one of which the journal takes.
    for (let i = 0; i < 5; i++) opfs.files.set(`unused${i}`, new Uint8Array(4096));
    const worker = await startWorker(opfs);
    await worker.open();
    const lists = () => worker.getAllAsync("SELECT * FROM lists");
    expect(await lists()).toEqual([
      { id: 1, name: "旅行" },
      { id: 2, name: "仕事" },
    ]);

    await worker.runAsync("INSERT INTO lists (name) VALUES ('学校')");
    await worker.closeVfs();
    // Its name and the sum over it come first, and the database from 4096 on.
    const file = opfs.files.get("00o58r8l9fo")!;
    expect(file.subarray(0, 4096)).toEqual(saved.subarray(0, 4096));
    const db = new Database(Buffer.from(file.subarray(4096)));
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(db.prepare("SELECT name FROM lists WHERE id = 3").get()).toEqual({ name: "学校" });
    db.close();
  });

  it("says that SQLite did not arrive, and starts once it does", async () => {
    const worker = await startWorker(opfs);
    // The start of a real one, as of a connection that broke off.
    const cut = async () =>
      new Response(WASM.subarray(0, 300_000), { headers: { "content-type": "application/wasm" } });
    const fetches = vi.spyOn(globalThis, "fetch").mockImplementation(cut);
    const failure = await worker.open().catch((err: unknown) => err);
    fetches.mockRestore();
    expect(classifyOpenError(failure)).toBe("not-loaded");
    await worker.open();
    expect(await worker.getFirstAsync("SELECT 1 AS one")).toEqual({ one: 1 });
  });

  it("has full-text search with word stems, which the dictionary's tables need", async () => {
    const worker = await startWorker(opfs);
    await worker.open();
    await worker.execAsync(`CREATE VIRTUAL TABLE t USING fts5 (x, tokenize = 'porter unicode61');
      INSERT INTO t VALUES ('hot springs'), ('spring water'), ('dog')`);
    const found = `SELECT x FROM t WHERE t MATCH '"hot" "spring"'`;
    expect(await worker.getAllAsync(found)).toEqual([{ x: "hot springs" }]);
  });

  it("closes a database whose full-text search was used, and leaves the others alone", async () => {
    const worker = await startWorker(opfs);
    await worker.open();
    await worker.execAsync("CREATE TABLE t (x)");
    for (const finalizeUnusedStatementsBeforeClosing of [true, false, true]) {
      const options = { finalizeUnusedStatementsBeforeClosing };
      const other = { nativeDatabaseId: 2, databasePath: ":memory:" };
      await worker.send("open", { ...other, options });
      await worker.send("exec", {
        ...other,
        source: `CREATE VIRTUAL TABLE f USING fts5 (x); INSERT INTO f VALUES ('water');
          SELECT x FROM f WHERE f MATCH 'water'`,
      });
      await worker.send("close", other);
      await worker.execAsync("INSERT INTO t VALUES (1)");
    }
    expect(await count(worker)).toBe(3);
  });

  it("undoes a transaction in which the file could not be read", async () => {
    const worker = await startWorker(opfs);
    await worker.open();
    const row = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)";
    await worker.execAsync(`CREATE TABLE t (x, y); PRAGMA cache_size = 5;
      INSERT INTO t ${row} SELECT 'old', hex(zeroblob(200)) FROM n`);
    for (const nth of [1, 5, 9, 13]) {
      let reads = 0;
      opfs.onRead = () => {
        if (++reads === nth) throw new DOMException("gone", "InvalidStateError");
      };
      await expect(worker.execAsync("UPDATE t SET x = 'new'")).rejects.toThrow("disk I/O error");
      opfs.onRead = null;
      expect(await count(worker, "x = 'old'")).toBe(2000);
    }
    const check = await worker.getFirstAsync("PRAGMA integrity_check");
    expect(check).toEqual({ integrity_check: "ok" });
  });

  it("runs a prepared statement again after it failed", async () => {
    const worker = await startWorker(opfs);
    await worker.open();
    await worker.execAsync("CREATE TABLE t (x UNIQUE); INSERT INTO t VALUES (1)");
    const insert = { nativeDatabaseId: 1, nativeStatementId: 1 };
    await worker.send("prepare", { ...insert, source: "INSERT INTO t VALUES (?)" });
    const run = (x: number) =>
      worker.send("run", {
        ...insert,
        bindParams: [x],
        bindBlobParams: {},
        shouldPassAsArray: true,
      });
    await expect(run(1)).rejects.toThrow("UNIQUE constraint");
    await run(2);
    await worker.send("finalize", insert);
    expect(await count(worker)).toBe(2);
  });

  it("opens once the other window has let go, after an open that failed", async () => {
    const a = await startWorker(opfs);
    await a.open();
    await a.execAsync("CREATE TABLE t (x); INSERT INTO t VALUES (1)");
    const b = await startWorker(opfs);
    await expect(b.open()).rejects.toThrow("Access Handles");
    await expect(b.open()).rejects.toThrow("Access Handles");

    await a.closeVfs();
    await b.open();
    expect(await count(b)).toBe(1);
  });

  it("keeps no handle of an open that failed half way", async () => {
    const a = await startWorker(opfs);
    await a.open();
    await a.closeVfs();
    const last = [...opfs.files.keys()].at(-1)!;
    opfs.openIn.set(last, a);

    const b = await startWorker(opfs);
    await expect(b.open()).rejects.toThrow("Access Handles");
    expect(b.handles()).toBe(0);

    opfs.openIn.delete(last);
    await b.open();
    expect(b.handles()).toBe(opfs.files.size);
  });

  it("says why a statement failed, and still does away with it", async () => {
    const a = await startWorker(opfs);
    const options = { finalizeUnusedStatementsBeforeClosing: false };
    await a.send("open", { nativeDatabaseId: 1, databasePath: "user.db", options });
    await a.execAsync("CREATE TABLE t (x UNIQUE); INSERT INTO t VALUES (1)");
    await expect(a.runAsync("INSERT INTO t VALUES (1)")).rejects.toThrow("UNIQUE constraint");
    await expect(a.runAsync("ROLLBACK")).rejects.toThrow("no transaction is active");
    // SQLite refuses to close a database that has a statement left.
    await a.send("close", { nativeDatabaseId: 1 });
  });

  it("says so when a statement fails only as it ends", async () => {
    const a = await startWorker(opfs);
    await a.open();
    await a.execAsync(`PRAGMA foreign_keys = ON; CREATE TABLE p (id INTEGER PRIMARY KEY);
      CREATE TABLE t (x REFERENCES p (id) DEFERRABLE INITIALLY DEFERRED)`);
    // It stops at the row that it returns, and is committed when it is done away with.
    const insert = a.runAsync("INSERT INTO t VALUES (1) RETURNING rowid");
    await expect(insert).rejects.toThrow("FOREIGN KEY constraint");
    expect(await count(a)).toBe(0);
  });

  it("does not take the handles back for a late statement", async () => {
    const a = await startWorker(opfs);
    await a.open();
    await a.execAsync("CREATE TABLE t (x)");
    await a.closeVfs();
    await expect(a.execAsync("INSERT INTO t VALUES (1)")).rejects.toThrow("Database not found");
    await expect(count(a)).rejects.toThrow("Database not found");
    expect(a.handles()).toBe(0);
    await a.closeVfs();
  });

  it("closes a database that was still opening when the handles were given up", async () => {
    const a = await startWorker(opfs);
    await a.open();
    await a.execAsync("CREATE TABLE t (x); INSERT INTO t VALUES (1)");
    const image = await a.send("serialize", { nativeDatabaseId: 1, schemaName: "main" });
    await a.closeVfs();

    // The dictionary's copy in memory and the user's file, neither waited for.
    const copy = { nativeDatabaseId: 2, databasePath: ":memory:", options: {} };
    const file = { nativeDatabaseId: 3, databasePath: "user.db", options: {} };
    const opening = [a.send("open", { ...copy, serializedData: image }), a.send("open", file)];
    await a.closeVfs();
    await Promise.all(opening);
    expect(a.handles()).toBe(0);
    for (const nativeDatabaseId of [2, 3]) {
      const read = a.send("exec", { nativeDatabaseId, source: "SELECT * FROM t" });
      await expect(read).rejects.toThrow("Database not found");
    }

    const b = await startWorker(opfs);
    await b.open();
    expect(await count(b)).toBe(1);
  });

  it("leaves the other databases alone when there is no memory for one more", async () => {
    const a = await startWorker(opfs);
    await a.open();
    await a.execAsync("CREATE TABLE t (x); INSERT INTO t VALUES (1)");
    // Says that it is larger than what is left of the 2 GB, but has only 4 MB to copy.
    const image = { byteLength: 2_147_000_000, length: 4_000_000 };
    const open = { nativeDatabaseId: 2, databasePath: ":memory:", options: {} };
    await expect(a.send("open", { ...open, serializedData: image })).rejects.toThrow(
      "out of memory",
    );

    await a.execAsync("INSERT INTO t VALUES (2)");
    expect(await count(a)).toBe(2);
  });

  it("does not count what a trigger changes, by which the app tells if a row was written", async () => {
    const db = await startWorker(opfs);
    await db.open();
    for (const sql of USER_DB_MIGRATIONS) await db.execAsync(sql);
    const future = "2999-01-01T00:00:00.000Z";
    const save = `INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(literal) DO UPDATE SET mnemonic = excluded.mnemonic, updated_at = excluded.updated_at`;
    for (const literal of ["水", "火"]) await db.runAsync(save, [literal, "old", future]);
    const now = "2026-12-28T10:00:00.250Z";
    expect(await db.runAsync(save, ["水", "new", now])).toMatchObject({ changes: 1 });
    const all = "UPDATE user_kanji_notes SET updated_at = ?";
    expect(await db.runAsync(all, [now])).toMatchObject({ changes: 2 });
    const dates = "SELECT updated_at AS at FROM user_kanji_notes ORDER BY at";
    expect(await db.getAllAsync(dates)).toEqual([
      { at: "2999-01-01T00:00:00.300Z" },
      { at: "2999-01-01T00:00:00.600Z" },
    ]);
  });

  it("rolls back a transaction that is cut off, even with a statement left open", async () => {
    const a = await startWorker(opfs);
    await a.open();
    const row = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)";
    await a.execAsync("PRAGMA journal_mode = MEMORY; CREATE TABLE t (x, y)");
    await a.execAsync(`INSERT INTO t ${row} SELECT 'old', hex(zeroblob(200)) FROM n`);
    // More than the page cache holds, so part of it is in the file before the commit.
    await a.execAsync("PRAGMA cache_size = 5; BEGIN; UPDATE t SET x = 'new'");
    // As left by a query that the hand-over cut off between two of its messages.
    const query = { nativeDatabaseId: 1, nativeStatementId: 1 };
    await a.send("prepare", { ...query, source: "SELECT x FROM t" });
    await a.send("step", query);
    await a.closeVfs();

    const b = await startWorker(opfs);
    await b.open();
    expect(await count(b, "x = 'old'")).toBe(2000);
  });
});

it.each([
  ["Asia/Tokyo", "2026-03-11 11:00:00"],
  ["America/New_York", "2026-03-10 22:00:00"],
])("knows the local time, which the study day goes by (%s)", async (zone, local) => {
  vi.stubEnv("TZ", zone);
  try {
    const worker = await startWorker(opfs);
    await worker.open();
    await worker.execAsync("CREATE TABLE t (x); INSERT INTO t VALUES ('2026-03-11T02:00:00.000Z')");
    expect(await count(worker, `datetime(x, 'localtime') = '${local}'`)).toBe(1);
  } finally {
    vi.unstubAllEnvs();
  }
});
