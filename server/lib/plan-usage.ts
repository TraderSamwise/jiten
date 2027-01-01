/** What all databases together have used of the host's plan. */
import { isFirstIn, isNotedIn } from "../../api/_shared/rate-limit";
import { withLimit } from "../../lib/with-limit";
import { askHost } from "./user-database";
import { warnLead } from "./warn-lead";

/** Of the free plan, for a calendar month but for the storage. */
const LIMITS = {
  rows_read: { most: 500_000_000, what: "rows read this month" },
  rows_written: { most: 10_000_000, what: "rows written this month" },
  storage_bytes: { most: 5_000_000_000, what: "bytes stored" },
};
type Key = keyof typeof LIMITS;
const KEYS = Object.keys(LIMITS) as Key[];

/** Those who run the server are told at each. */
const WARN_AT_PERCENT = [90, 75, 50];
const HOUR = 3_600;
/** A token waits no longer than this for all of it. What is not told by then is at the next look. */
const TIMEOUT_MS = 2_000;
/** Nor the message than this for a name. */
const NAME_TIMEOUT_MS = 500;

/** What the host says, which can be anything. */
type Used = Partial<Record<Key, unknown>> | null;
interface DatabaseUsage {
  uuid?: string;
  usage?: Used;
  total?: Used;
}
/** `usage` is what was used, as in the host's own programs. Its documentation calls it what is allowed. */
interface PlanUsage {
  organization?: { usage?: Used; databases?: (DatabaseUsage | null)[] };
}

const numberOr0 = (said: unknown) => (typeof said === "number" ? said : 0);
const usedBy = (key: Key, database: DatabaseUsage | null) =>
  Math.max(numberOr0(database?.usage?.[key]), numberOr0(database?.total?.[key]));

/** The name that the host has for a database, which its usage leaves out, or the id. */
async function nameOf(uuid: string | undefined): Promise<string> {
  const isIt = ({ DbId }: { DbId: string }) => DbId === uuid;
  try {
    const list = askHost("GET", "/databases", []).then((response) => response.json());
    const { databases } = (await withLimit(list, NAME_TIMEOUT_MS)) as {
      databases: { DbId: string; Name: string }[];
    };
    return databases.find(isIt)!.Name;
  } catch {
    return `the one with the id ${uuid}`;
  }
}

/** Once a day for all processes together. Noted only when it was told, or a lost message would be missing for a day. */
async function tellOnce(topic: string, inWords: () => Promise<string>): Promise<void> {
  if (await isNotedIn(24 * HOUR, topic)) return;
  if (await warnLead(topic, await inWords())) await isFirstIn(24 * HOUR, topic);
}

async function look(): Promise<void> {
  if (!(await isFirstIn(HOUR, "plan-usage"))) return;
  const answer = await askHost("GET", "/usage", [])
    .then((response) => response.json() as Promise<PlanUsage | null>)
    .catch(() => null);
  const usage = answer?.organization?.usage;
  const listed = answer?.organization?.databases;
  const databases = Array.isArray(listed) ? listed : [];
  // One that is left out can mean none. All of them cannot, as there is always something stored.
  const said = KEYS.map((key) => usage?.[key]).filter((number) => number !== undefined);
  if (said.length === 0 || said.some((number) => typeof number !== "number"))
    await tellOnce(
      "plan-usage-unknown",
      async () => "The host does not say how much of the plan is used",
    );

  const month = new Date().toISOString().slice(0, 7);
  const check = async (key: Key) => {
    const { most, what } = LIMITS[key];
    const sum = databases.reduce((total, database) => total + usedBy(key, database), 0);
    const used = Math.max(numberOr0(usage?.[key]), sum);
    const percent = WARN_AT_PERCENT.find((step) => used >= (most * step) / 100);
    if (!percent) return;
    // By month, as Sentry may tell of something only when it is new.
    await tellOnce(`plan-${key}-${percent}-${month}`, async () => {
      const number = (n: number) => n.toLocaleString("en-US");
      const [first] = databases.toSorted((a, b) => usedBy(key, b) - usedBy(key, a));
      const by = first ? ` Most by ${await nameOf(first.uuid)}: ${number(usedBy(key, first))}` : "";
      return `Turso: over ${percent}% of the plan, ${number(used)} of ${number(most)} ${what}.${by}`;
    });
  };
  await Promise.all(KEYS.map(check));
}

/** Looks once an hour, and tells of each step once a day, both for all processes together. Never throws. */
export const warnOfPlanUsage = () =>
  withLimit(look(), TIMEOUT_MS).catch((err) =>
    console.error("[plan-usage] Could not look at the usage of all databases:", err),
  );
