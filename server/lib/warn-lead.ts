import { withLimit } from "../../lib/with-limit";
import { addressOf, envelopeOf, newEventId } from "../../lib/sentry-envelope";

/** A request waits no longer than this, as nothing goes on once it is answered. */
const TIMEOUT_MS = 2_000;

/**
 * Tells those who run the server, in Sentry, which writes an email for each `topic` that is new.
 * `message` names no user. Never throws. Without a DSN it is in the log alone.
 */
export async function warnLead(topic: string, message: string): Promise<void> {
  console.warn(`[warning] ${message}`);
  const address = addressOf(process.env.EXPO_PUBLIC_SENTRY_DSN ?? "");
  if (!address) return;
  const report = {
    event_id: newEventId(),
    timestamp: Math.floor(Date.now() / 1000),
    platform: "node",
    level: "warning",
    fingerprint: [topic],
    message,
    tags: { type: "server" },
    sdk: { name: "jiten", version: "1", settings: { infer_ip: "never" } },
  };
  await withLimit(fetch(address, { method: "POST", body: envelopeOf(report) }), TIMEOUT_MS).catch(
    (err) => console.error("[warning] Sentry was not told:", err),
  );
}
