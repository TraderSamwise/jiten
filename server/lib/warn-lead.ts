import { withLimit } from "../../lib/with-limit";
import { addressOf, envelopeOf, newEventId } from "../../lib/sentry-envelope";

/** A request waits no longer than this, as nothing goes on once it is answered. */
const TIMEOUT_MS = 2_000;

/** After Sentry did not take it. Each request would wait for another try. */
const AGAIN_AFTER_MS = 30 * 60_000;

/** By topic, the day on which this process told of it, or until when it waits: each user can set one off again and again. */
const quiet = new Map<string, { day: string; until: number }>();

/**
 * Tells those who run the server, in Sentry, once a day for each `topic`, and whether Sentry took it now. As an
 * error, since Sentry's own rule for emails passes over warnings. `message` names no user. Never throws. Without a
 * DSN it is in the log alone, and that is all there is to do.
 */
export async function warnLead(topic: string, message: string): Promise<boolean> {
  console.warn(`[warning] ${message}`);
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const last = quiet.get(topic);
  if (last?.day === day && now < last.until) return false;
  quiet.set(topic, { day, until: Infinity });
  const address = addressOf(process.env.EXPO_PUBLIC_SENTRY_DSN ?? "");
  if (!address) return true;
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
  try {
    const sent = fetch(address, { method: "POST", body: envelopeOf(report) });
    const { ok, status } = await withLimit(sent, TIMEOUT_MS);
    if (ok) return true;
    console.error(`[warning] Sentry did not take it: ${status}`);
  } catch (err) {
    console.error("[warning] Sentry was not told:", err);
  }
  quiet.set(topic, { day, until: now + AGAIN_AFTER_MS });
  return false;
}
