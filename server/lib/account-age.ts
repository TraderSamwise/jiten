import { createClerkClient } from "@clerk/backend";

import { getUtcDay } from "../../api/_shared/rate-limit";
import { withLimit } from "../../lib/with-limit";

const LIMIT_MS = 2_500;
/** Counted as the limits are, in days of UTC, and the day of the sign-up is the first. */
const NEW_FOR_DAYS = 3;
/** Far more accounts than one process meets before it ends. */
const MAX_REMEMBERED = 10_000;

/** After no answer. Every request of the account would wait for another. */
const ASK_AGAIN_MS = 60_000;

/** When each account was made, or null without an answer: one question to Clerk for an account and a process. */
const madeAt = new Map<string, { asked: number; answer: Promise<number | null> }>();

async function ask(userId: string): Promise<number | null> {
  try {
    const { users } = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY });
    const { createdAt } = await withLimit(users.getUser(userId), LIMIT_MS);
    if (Number.isFinite(createdAt)) return createdAt;
    throw new Error("Clerk did not say when it was made");
  } catch (err) {
    console.warn("[quota] Could not ask for the age of the account:", err);
    return null;
  }
}

/** Whether an account is in its first days. Null if that is not to be had in time. */
export async function isNewAccount(userId: string): Promise<boolean | null> {
  let known = madeAt.get(userId);
  if (!known || ((await known.answer) === null && Date.now() - known.asked >= ASK_AGAIN_MS)) {
    if (madeAt.size >= MAX_REMEMBERED) madeAt.clear();
    known = { asked: Date.now(), answer: ask(userId) };
    madeAt.set(userId, known);
  }
  const made = await known.answer;
  if (made === null) return null;
  const firstOldDay = new Date(made);
  firstOldDay.setUTCDate(firstOldDay.getUTCDate() + NEW_FOR_DAYS);
  return getUtcDay() < getUtcDay(firstOldDay);
}
