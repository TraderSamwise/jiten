/** What the patches to expo-sqlite's worker are for. */
import { beforeEach, describe, expect, it } from "vitest";
import { Opfs, startWorker, type SqliteWorker } from "@/test/sqlite-worker";

let opfs: Opfs;
beforeEach(() => {
  opfs = new Opfs();
});

const count = async (worker: SqliteWorker, where = "1") =>
  (await worker.getFirstAsync<{ n: number }>(`SELECT count(*) AS n FROM t WHERE ${where}`))!.n;

describe("the patched SQLite worker", () => {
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
