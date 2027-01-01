import { createClerkClient } from "@clerk/backend";

import { getUtcDay } from "../../api/_shared/rate-limit";
import { withLimit } from "../../lib/with-limit";

const LIMIT_MS = 2_500;
/** Counted as the limits are, in days of UTC, and the day of the sign-up is the first. */
const NEW_FOR_DAYS = 3;
/** Far more accounts than one process meets before it ends. */
const MAX_REMEMBERED = 10_000;

/** When each account was made, which never changes: one question to Clerk for an account and a process. */
const madeAt = new Map<string, number>();

/** Whether an account is in its first days. No, if that is not to be had in time. */
export async function isNewAccount(userId: string): Promise<boolean> {
  let made = madeAt.get(userId);
  if (made === undefined) {
    try {
      const { users } = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY });
      made = (await withLimit(users.getUser(userId), LIMIT_MS)).createdAt;
      if (!Number.isFinite(made)) throw new Error("Clerk did not say when it was made");
    } catch (err) {
      console.warn("[quota] Could not ask for the age of the account:", err);
      return false;
    }
    if (madeAt.size >= MAX_REMEMBERED) madeAt.clear();
    madeAt.set(userId, made);
  }
  const firstOldDay = new Date(made);
  firstOldDay.setUTCDate(firstOldDay.getUTCDate() + NEW_FOR_DAYS);
  return getUtcDay() < getUtcDay(firstOldDay);
}
