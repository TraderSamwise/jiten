import { createClerkClient } from "@clerk/backend";

import { flagsIn, isOnFor, type Flag } from "../../lib/flags";
import { withLimit } from "../../lib/with-limit";

const LIMIT_MS = 2_500;

/** Whether a flag is on for this account, or off if that is not to be had in time. */
export async function isFeatureOnFor(flag: Flag, userId: string): Promise<boolean> {
  if (isOnFor(flag, [])) return true;
  try {
    const { users } = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY });
    const { publicMetadata } = await withLimit(users.getUser(userId), LIMIT_MS);
    return isOnFor(flag, flagsIn(publicMetadata));
  } catch (err) {
    console.warn("[flags] Could not ask for the flags of the account:", err);
    return false;
  }
}
