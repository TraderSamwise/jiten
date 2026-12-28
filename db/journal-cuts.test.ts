/**
 * A measurement, not a check (JTN-68): cut writes off at random points and reopen.
 * Runs only if OUT names a file for the results; TIME=1 cuts at random moments.
 */
import { createHash } from "crypto";
import fs from "fs";
import { expect, it, vi } from "vitest";
import {
  apply,
  copyFiles,
  startWorker,
  Storage,
  type Files,
  type Op,
} from "@/test/journal-storage";
import { migrate, workloads } from "@/test/journal-workloads";

vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));
console.log = () => {};

const { env } = process;
const MODES = (env.MODES ?? "MEMORY,DELETE,TRUNCATE,PERSIST").split(",");
const LOADS = (env.LOADS ?? "review,sync,first sync,restore,list import,book text").split(",");
const CUTS = Number(env.CUTS ?? 40);
const SIZE = Number(env.SIZE ?? 1500);

let seed = Number(env.SEED ?? 1);
const random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

interface Seen {
  outcome: string;
  rows: string;
  detail?: string;
}

async function look(files: Files, journal: string): Promise<Seen> {
  const worker = await startWorker(new Storage(files));
  let stage = "opening";
  try {
    await worker.open(journal);
    const { db } = worker;
    // What the app reads before it shows anything; if this fails there is no rescue.
    stage = "starting";
    await db.getFirstAsync("PRAGMA user_version");
    await db.getFirstAsync("SELECT value FROM app_flags WHERE key = 'default_ids_migrated'");
    stage = "checking";
    const tables = await db.getAllAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    );
    const check = await db.getAllAsync<{ integrity_check: string }>("PRAGMA integrity_check(3)");
    const text = check.map((row) => row.integrity_check).join("; ");
    if (text !== "ok") {
      let unreadable = 0;
      for (const { name } of tables)
        await db.getAllAsync(`SELECT * FROM ${name}`).catch(() => (unreadable += 1));
      return {
        outcome: unreadable ? "damaged, a table unreadable" : "damaged",
        rows: "",
        detail: text.slice(0, 160),
      };
    }
    const hash = createHash("sha1");
    for (const { name } of tables) {
      const rows = await db.getAllAsync<object>(`SELECT * FROM ${name}`);
      hash.update(
        name +
          rows
            .map((row) => JSON.stringify(row))
            .sort()
            .join("\n"),
      );
    }
    return { outcome: "sound", rows: hash.digest("hex") };
  } catch (err) {
    return {
      outcome: stage === "checking" ? "check fails" : "does not open",
      rows: "",
      detail: `${stage}: ${err}`,
    };
  } finally {
    await worker.closeVfs().catch(() => {});
  }
}

/** The files after `n` changes, and perhaps part of the next one. */
function killedAt(before: Files, ops: Op[], n: number, torn: boolean): Files {
  const files = copyFiles(before);
  for (let i = 0; i < n; i++) apply(files, ops[i]);
  const next = ops[n];
  if (torn && next?.t === "write") apply(files, next, Math.floor(random() * next.data.length));
  return files;
}

/** As after the power fails: of what was not flushed, any part may be missing. */
function lostPowerAt(before: Files, ops: Op[], n: number): Files {
  const files = copyFiles(before);
  const flushed = new Map<string, number>();
  for (let i = 0; i < n; i++) if (ops[i].t === "flush") flushed.set(ops[i].f, i);
  const keep = random();
  for (let i = 0; i < n; i++)
    if (i < (flushed.get(ops[i].f) ?? -1) || random() < keep) apply(files, ops[i]);
  return files;
}

for (const name of LOADS)
  for (const journal of MODES)
    it.skipIf(!env.OUT)(`${name}, ${journal}`, { timeout: 3_000_000 }, async () => {
      const load = workloads(SIZE)[name];
      const storage = new Storage();
      const worker = await startWorker(storage);
      await worker.open(journal);
      await migrate(worker.exec);
      await load.before(worker.db);

      const before = copyFiles(storage.files);
      storage.recording = true;
      const commits: number[] = [0];
      worker.onCommit(() => {
        if (storage.ops.length > commits.at(-1)!) commits.push(storage.ops.length);
      });
      const times: number[] = [];
      storage.onChange = () => times.push(performance.now());
      const began = performance.now();
      await load.run(worker.db);
      const ended = performance.now();
      const { ops } = storage;
      const writes = ops.flatMap((op, i) => (op.t === "flush" ? [] : [i]));

      const states = new Map<number, Promise<Seen>>();
      const stateAt = (commit: number) => {
        if (!states.has(commit))
          states.set(commit, look(killedAt(before, ops, commits[commit], false), journal));
        return states.get(commit)!;
      };
      const cut = async (files: Files, n: number) => {
        const seen = await look(files, env.REOPEN ?? journal);
        if (seen.outcome !== "sound") return seen;
        const last = commits.findLastIndex((at) => at <= n);
        const earlier = await stateAt(last);
        const next = last + 1 < commits.length ? await stateAt(last + 1) : earlier;
        expect([earlier.outcome, next.outcome]).toEqual(["sound", "sound"]);
        const whole = seen.rows === earlier.rows || seen.rows === next.rows;
        if (whole) return { ...seen, outcome: "as before or after" };
        for (let i = last - 1; i >= 0 && commits.length < 100; i--)
          if ((await stateAt(i)).rows === seen.rows)
            return { ...seen, outcome: "later commits lost" };
        return { ...seen, outcome: "sound, rows half written" };
      };

      const tally: Record<string, Record<string, number>> = { killed: {}, power: {} };
      const examples: Record<string, string | undefined> = {};
      let midway = 0;
      for (let i = 0; i < CUTS; i++) {
        // At a random write, or with TIME at a random moment of the whole run.
        const moment = began + random() * (ended - began);
        const n = env.TIME
          ? times.filter((at) => at <= moment).length
          : writes[Math.floor(random() * writes.length)] + 1;
        const start = commits.findLast((at) => at <= n)!;
        if (ops.slice(start, n).some((op) => op.t === "write")) midway += 1;
        const cuts = {
          killed: killedAt(before, ops, n, !env.TIME && random() < 0.5),
          ...(!env.TIME && { power: lostPowerAt(before, ops, n) }),
        };
        for (const [kind, files] of Object.entries(cuts)) {
          const { outcome, detail } = await cut(files, n);
          tally[kind][outcome] = (tally[kind][outcome] ?? 0) + 1;
          examples[outcome] ??= detail;
        }
      }
      const size = [...before.values()].reduce((sum, file) => sum + file.size, 0);
      const line = {
        name,
        journal,
        reopen: env.REOPEN,
        at: env.TIME ? "a random moment" : "a random write",
        cuts: CUTS,
        midway,
        size: SIZE,
        mb: +(size / 1e6).toFixed(1),
        ops: ops.length,
        commits: commits.length - 1,
        ...tally,
        examples,
      };
      fs.appendFileSync(env.OUT!, JSON.stringify(line) + "\n");
    });
