import { REST_WORKS } from "./ai-errors";

interface ApiQuotaPayload {
  limit?: unknown;
  remaining?: unknown;
  resetAt?: unknown;
  cost?: unknown;
}

export function formatQuotaReset(resetAtSeconds: number): string {
  const resetDate = new Date(resetAtSeconds * 1000);
  const resetTime = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(resetDate);
  const timezone = new Intl.DateTimeFormat(undefined, {
    timeZoneName: "short",
  })
    .formatToParts(resetDate)
    .find((part) => part.type === "timeZoneName")?.value;

  return timezone ? `${resetTime} ${timezone}` : `${resetTime} local time`;
}

function backAt(resetAt: unknown): string {
  const seconds = Number(resetAt);
  return Number.isFinite(seconds) && seconds > 0
    ? `It is back on ${formatQuotaReset(seconds)}.`
    : "It is back tomorrow.";
}

export function getApiErrorMessage(body: unknown, fallback: string): string {
  if (!body || typeof body !== "object") return fallback;
  const payload = body as Record<string, unknown>;

  if (payload.code === "global_quota_exceeded") {
    return `Jiten's AI is used up for today. ${backAt(payload.resetAt)} ${REST_WORKS}`;
  }
  if (payload.code === "quota_exceeded") {
    const quota = payload.quota as ApiQuotaPayload | undefined;
    return `You have used up your AI for today. ${backAt(quota?.resetAt)} ${REST_WORKS}`;
  }

  return typeof payload.error === "string" ? payload.error : fallback;
}
