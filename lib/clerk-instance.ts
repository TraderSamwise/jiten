import { env } from "@/lib/env";

/**
 * The instance of the sign-in service that this build uses, by its host, which is what the
 * publishable key holds: `pk_live_` and `<host>$` in base64. Empty without a key.
 */
export function clerkInstance(): string {
  const key = env.CLERK_PUBLISHABLE_KEY;
  if (!key) return "";
  return atob(key.replace(/^pk_(test|live)_/, "")).replace(/\$$/, "");
}
