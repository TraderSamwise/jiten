/** Whether expo-sqlite's file pool on the web can carry a journal at all (JTN-68). */
import { describe, expect, it, vi } from "vitest";
import {
  apply,
  copyFiles,
  startWorker,
  Storage,
  type Files,
  type Op,
} from "@/test/journal-storage";
import { cardId, fill, migrate } from "@/test/journal-workloads";

vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));

const MODES = ["MEMORY", "DELETE", "TRUNCATE", "PERSIST"];
const ON_DISK = ["DELETE", "TRUNCATE", "PERSIST", "TRUNCATE+EXCLUSIVE"];
const CARDS = 400;

/** The SQLite files in the pool, by the name in each file's header, with their sizes. */
function pool(files: Files) {
  const named: Record<string, number> = {};
  for (const bytes of files.values()) {
    const head = bytes.view().subarray(0, 512);
    const name = new TextDecoder().decode(head.subarray(0, head.indexOf(0)));
    if (name) named[name] = bytes.size - 4096;
  }
  return named;
}

/** What a journal starts with if it is to be played back. */
function hotJournal(files: Files) {
  for (const bytes of files.values()) {
    const head = new TextDecoder().decode(bytes.view().subarray(0, 32));
    if (head.startsWith("/user.db-journal")) return bytes.view()[4096] ? "hot" : "empty";
  }
  return "none";
}

async function filled(journal: string) {
  const storage = new Storage();
  const worker = await startWorker(storage);
  await worker.open(journal);
  await migrate(worker.exec);
  await fill(worker.db, CARDS);
  return { storage, worker };
}

/** A large update that spills to the file, not committed. */
async function halfWrite(worker: Awaited<ReturnType<typeof startWorker>>) {
  await worker.exec("PRAGMA cache_size = 20");
  await worker.db.runAsync("BEGIN");
  await worker.db.runAsync("UPDATE srs_cards SET reps = 77, front_mode = hex(zeroblob(60))");
}

async function check(storage: Storage, journal: string) {
  const worker = await startWorker(storage);
  await worker.open(journal);
  const sound = await worker.db.getFirstAsync<{ integrity_check: string }>(
    "PRAGMA integrity_check",
  );
  const changed = await worker.db.getFirstAsync<{ n: number }>(
    "SELECT count(*) AS n FROM srs_cards WHERE reps = 77",
  );
  await worker.closeVfs();
  return { integrity: sound?.integrity_check, changed: changed?.n };
}

const sound = { integrity: "ok", changed: 0 };

describe("which journals the layer has", () => {
  it.each([...MODES, "TRUNCATE+EXCLUSIVE", "PERSIST+EXCLUSIVE", "WAL", "WAL+EXCLUSIVE"])(
    "%s",
    async (journal) => {
      const worker = await startWorker(new Storage());
      await worker.open(journal);
      await worker.exec("CREATE TABLE t (x)");
      const mode = await worker.db.getFirstAsync<{ journal_mode: string }>("PRAGMA journal_mode");
      console.info(`asked for ${journal}, got ${mode?.journal_mode}`);
      await worker.closeVfs();
    },
  );
});

describe.each(ON_DISK)("%s", (journal) => {
  it("leaves nothing to play back after a hand-over in mid-write", async () => {
    const { storage, worker } = await filled(journal);
    await halfWrite(worker);
    expect(hotJournal(storage.files)).toBe("hot");
    await worker.closeVfs();
    expect(storage.handles()).toBe(0);
    console.info(journal, "after the hand-over:", hotJournal(storage.files), pool(storage.files));
    expect(hotJournal(storage.files)).not.toBe("hot");
    for (const next of [journal, "MEMORY"])
      expect(await check(new Storage(copyFiles(storage.files)), next)).toEqual(sound);
  });

  it.each([journal, "MEMORY"])("is played back by a window that uses %s", async (next) => {
    const { storage, worker } = await filled(journal);
    await halfWrite(worker);
    const files = copyFiles(storage.files);
    expect(hotJournal(files)).toBe("hot");
    expect(await check(new Storage(files), next)).toEqual(sound);
    expect(hotJournal(files)).not.toBe("hot");
  });

  it("does not play an old journal into a database made anew by the recovery screen", async () => {
    const { storage, worker } = await filled(journal);
    await halfWrite(worker);
    const files = copyFiles(storage.files);
    const again = await startWorker(new Storage(files));
    await again.send("deleteDatabase", { databasePath: "user.db" });
    await again.closeVfs();
    expect(pool(files)["/user.db"]).toBeUndefined();

    const fresh = await startWorker(new Storage(files));
    await fresh.open(journal);
    await migrate(fresh.exec);
    const rows = await fresh.db.getFirstAsync<{ n: number }>("SELECT count(*) AS n FROM srs_cards");
    expect(rows?.n).toBe(0);
    await fresh.closeVfs();
    expect(await check(new Storage(files), journal)).toEqual(sound);
  });

  it("recovers when the recovery is itself cut off, at every change it makes", async () => {
    const { storage, worker } = await filled(journal);
    await halfWrite(worker);
    const files = copyFiles(storage.files);
    const recovering = new Storage(copyFiles(files));
    recovering.recording = true;
    expect(await check(recovering, journal)).toEqual(sound);
    const { ops } = recovering;
    const step = Math.max(1, Math.floor(ops.length / 60));
    for (let n = 0; n <= ops.length; n += step) {
      const cut = copyFiles(files);
      ops.slice(0, n).forEach((op: Op) => apply(cut, op));
      expect(await check(new Storage(cut), journal)).toEqual(sound);
    }
  });
});

it.each(MODES)("%s with no free file in the pool", async (journal) => {
  const { storage, worker } = await filled("MEMORY");
  await worker.closeVfs();
  let taken = 0;
  for (const bytes of storage.files.values())
    if (!bytes.view()[0]) {
      taken += 1;
      const other = await startWorker(storage);
      await other.send("open", {
        nativeDatabaseId: 1,
        databasePath: `other-${taken}.db`,
        options: {},
      });
      await other.exec("PRAGMA journal_mode = MEMORY; CREATE TABLE t (x)");
      await other.closeVfs();
    }
  const full = await startWorker(storage);
  await full.open(journal);
  const outcome = await full.db
    .runAsync("UPDATE srs_cards SET reps = 1 WHERE id = ?", [cardId(1)])
    .then(
      () => "written",
      (err) => String(err),
    );
  console.info(journal, `with ${Object.keys(pool(storage.files)).length} files:`, outcome);
  await full.closeVfs();
});
