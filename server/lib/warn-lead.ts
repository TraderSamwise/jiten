import { withLimit } from "../../lib/with-limit";
import { addressOf, envelopeOf, newEventId } from "../../lib/sentry-envelope";

/** A request waits no longer than this, as nothing goes on once it is answered. */
const TIMEOUT_MS = 2_000;

/** By topic, the day on which this process last told of it: each user can set one off again and again. */
const toldOn = new Map<string, string>();

/**
 * Tells those who run the server, in Sentry, once a day for each `topic`. As an error, since Sentry's own rule
 * for emails passes over warnings. `message` names no user. Never throws. Without a DSN it is in the log alone.
 */
export async function warnLead(topic: string, message: string): Promise<void> {
  console.warn(`[warning] ${message}`);
  const today = new Date().toISOString().slice(0, 10);
  if (toldOn.get(topic) === today) return;
  toldOn.set(topic, today);
  const address = addressOf(process.env.EXPO_PUBLIC_SENTRY_DSN ?? "");
  if (!address) return;
  const report = {
    event_id: newEventId(),
    timestamp: Math.floor(Date.now() / 1000),
    platform: "node",
    level: "error",
    fingerprint: [topic],
    message,
    tags: { type: "server" },
    sdk: { name: "jiten", version: "1", settings: { infer_ip: "never" } },
  };
  await withLimit(fetch(address, { method: "POST", body: envelopeOf(report) }), TIMEOUT_MS).catch(
    (err) => console.error("[warning] Sentry was not told:", err),
  );
}
