import { useState } from "react";
import { clerkErrorMessage } from "@/lib/clerk-errors";

/** What a form of the auth pages shows of its requests. */
export function useAuthRequest() {
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  /** `fallback` is said of a failure that Clerk has no words for. */
  async function run(request: () => Promise<void>, fallback: string) {
    setError("");
    setLoading(true);
    try {
      await request();
    } catch (err) {
      setError(clerkErrorMessage(err, fallback));
    } finally {
      setLoading(false);
    }
  }

  return { error, loading, run, clearError: () => setError("") };
}
