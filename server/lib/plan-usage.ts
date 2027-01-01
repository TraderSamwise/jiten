/** What all databases together have used of the host's plan. Once one limit is reached, it closes them all. */
import { isFirstIn } from "../../api/_shared/rate-limit";
import { withLimit } from "../../lib/with-limit";
import { askHost, USAGE_TIMEOUT_MS } from "./user-database";
import { warnLead } from "./warn-lead";

/** Of the free plan, for a calendar month but for the storage. */
const LIMITS = {
  rows_read: { most: 500_000_000, what: "rows read this month" },
  rows_written: { most: 10_000_000, what: "rows written this month" },
  storage_bytes: { most: 5_000_000_000, what: "bytes stored" },
};
type Used = Partial<Record<keyof typeof LIMITS, number>>;

/** Those who run the server are told at each. */
const WARN_AT_PERCENT = [90, 75, 50];
const HOUR = 3_600;

/** `usage` is what was used, as in the host's own programs. Its documentation calls it what is allowed. */
interface PlanUsage {
  organization?: { usage?: Used; databases?: { uuid: string; usage?: Used; total?: Used }[] };
}

const ask = async <T>(path: string): Promise<T> =>
  withLimit(
    askHost("GET", path, []).then((response) => response.json() as Promise<T>),
    USAGE_TIMEOUT_MS,
  );

/** The name that the host has for a database, which its usage leaves out, or the id. */
async function nameOf(uuid: string): Promise<string> {
  const list = ask<{ databases: { DbId: string; Name: string }[] }>("/databases");
  const { databases } = await list.catch(() => ({ databases: [] }));
  return databases.find(({ DbId }) => DbId === uuid)?.Name ?? `the one with the id ${uuid}`;
}

/** Looks once an hour, and tells of each step once a day, both for all processes together. Never throws. */
export async function warnOfPlanUsage(): Promise<void> {
  try {
    if (!(await isFirstIn(HOUR, "plan-usage"))) return;
    const { organization } = await ask<PlanUsage>("/usage");
    if (!organization?.usage) throw new Error("The answer has no usage");
    const month = new Date().toISOString().slice(0, 7);
    for (const key of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
      const { most, what } = LIMITS[key];
      const used = organization.usage[key] ?? 0;
      const percent = WARN_AT_PERCENT.find((step) => used >= (most * step) / 100);
      // By month, as Sentry may tell of something only when it is new.
      const topic = `plan-${key}-${percent}-${month}`;
      if (!percent || !(await isFirstIn(24 * HOUR, topic))) continue;
      const of = ({ usage, total }: { usage?: Used; total?: Used }) =>
        Math.max(usage?.[key] ?? 0, total?.[key] ?? 0);
      const [first] = [...(organization.databases ?? [])].sort((a, b) => of(b) - of(a));
      const numbers = [used, most].map((n) => n.toLocaleString("en-US"));
      const by = first
        ? ` Most by ${await nameOf(first.uuid)}: ${of(first).toLocaleString("en-US")}`
        : "";
      await warnLead(
        topic,
        `Turso: over ${percent}% of the plan, ${numbers[0]} of ${numbers[1]} ${what}.${by}`,
      );
    }
  } catch (err) {
    console.error("[plan-usage] Could not look at the usage of all databases:", err);
  }
}
