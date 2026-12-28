/**
 * A measurement, not a check (JTN-68): what each journal costs, on real files.
 * Runs only if OUT names a file for the results.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { it, vi } from "vitest";
import { startWorker, Storage, type Files } from "@/test/journal-storage";
import { fill, migrate, review, workloads } from "@/test/journal-workloads";

vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));
console.log = () => {};

const { env } = process;
const MODES = (env.MODES ?? "MEMORY,DELETE,TRUNCATE,PERSIST").split(",");
const SIZE = Number(env.SIZE ?? 40_000);
const LOAD = env.LOAD ?? "review";
const report = (line: object) => fs.appendFileSync(env.OUT!, JSON.stringify(line) + "\n");
const median = (all: number[]) => [...all].sort((a, b) => a - b)[Math.floor(all.length / 2)];
const ms = (value: number) => +value.toFixed(2);

async function migrated(more: (db: any) => Promise<void> = async () => {}): Promise<Files> {
  const storage = new Storage();
  const worker = await startWorker(storage);
  await worker.open("MEMORY");
  await migrate(worker.exec);
  await more(worker.db);
  await worker.closeVfs();
  return storage.files;
}

/** The files as real ones, in a folder of their own. */
function onDisk(files: Files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jtn68-"));
  for (const [name, bytes] of files) fs.writeFileSync(path.join(dir, name), bytes.view());
  const flush = env.FLUSH === "real" ? fs.fsyncSync : () => {};
  const storage = new Storage(new Map(files), { path: dir, flush });
  return { storage, remove: () => fs.rmSync(dir, { recursive: true }) };
}

it.skipIf(!env.OUT)(LOAD, { timeout: 3_000_000 }, async () => {
  const load = workloads(SIZE)[LOAD];
  const files = await migrated((db) =>
    LOAD === "review" ? fill(db, SIZE, SIZE) : load.before(db),
  );
  for (const journal of LOAD === "review" ? MODES : []) {
    const storage = new Storage();
    const worker = await startWorker(storage);
    await worker.open(journal);
    await migrate(worker.exec);
    report({ load: "the first open ever", journal, ...storage.counts });
  }
  for (const journal of MODES) {
    const { storage, remove } = onDisk(files);
    try {
      const starts: number[] = [];
      let startFlushes = 0;
      if (LOAD === "review")
        for (let i = 0; i < 9; i++) {
          const worker = await startWorker(storage);
          storage.resetCounts();
          const t = performance.now();
          await worker.open(journal);
          await worker.db.getFirstAsync("PRAGMA user_version");
          await worker.db.getFirstAsync("SELECT value FROM app_flags WHERE key = 'x'");
          starts.push(performance.now() - t);
          startFlushes = storage.counts.flush;
          await worker.closeVfs();
        }
      const worker = await startWorker(storage);
      await worker.open(journal);
      const mode = await worker.db.getFirstAsync<object>("PRAGMA journal_mode");

      const spans: { from: number; to: number }[] = [];
      let from: number | null = null;
      let last = 0;
      storage.onWrite = () => {
        last = performance.now();
        from ??= last;
      };
      worker.onCommit(() => {
        if (from !== null) spans.push({ from, to: last });
        from = null;
      });
      storage.resetCounts();
      const began = performance.now();
      const each: number[] = [];
      if (LOAD === "review") {
        for (let n = 0; n < 200; n++) {
          const t = performance.now();
          await review(worker.db, (n * 7919) % SIZE, n);
          each.push(performance.now() - t);
        }
      } else {
        await load.run(worker.db);
      }
      const took = performance.now() - began;
      const { counts } = storage;
      const open = spans.reduce((sum, span) => sum + span.to - span.from, 0);
      await worker.closeVfs();
      report({
        load: LOAD,
        journal,
        mode,
        size: SIZE,
        seconds: +(took / 1000).toFixed(2),
        ...counts,
        commits: spans.length,
        shareMidCommit: +(open / took).toFixed(3),
        longestMs: ms(Math.max(...spans.map((span) => span.to - span.from))),
        ...(each.length > 0 && {
          startMs: ms(median(starts)),
          startFlushes,
          reviewMs: ms(median(each)),
          flushesPerReview: counts.flush / each.length,
          writesPerReview: counts.write / each.length,
        }),
      });
    } finally {
      remove();
    }
  }
});
