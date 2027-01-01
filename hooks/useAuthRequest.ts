import { useEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import { clerkErrorMessage } from "@/lib/clerk-errors";

/** What a form of the auth pages shows of its requests. */
export function useAuthRequest() {
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const isUnderWay = useRef(false);
  const sentFrom = useRef<Element | null>(null);

  // A browser takes the focus from a button that is disabled, and does not give it back.
  useEffect(() => {
    if (loading || Platform.OS !== "web") return;
    const button = sentFrom.current as HTMLElement | null;
    sentFrom.current = null;
    if (button?.isConnected && document.activeElement === document.body) button.focus();
  }, [loading]);

  /** `fallback` is said of a failure that Clerk has no words for. */
  async function run(request: () => Promise<void>, fallback: string) {
    // The buttons are disabled meanwhile, but a field takes Enter again, also from a key held down.
    if (isUnderWay.current) return;
    isUnderWay.current = true;
    if (Platform.OS === "web") sentFrom.current = document.activeElement;
    setError("");
    setLoading(true);
    try {
      await request();
    } catch (err) {
      setError(clerkErrorMessage(err, fallback));
    } finally {
      isUnderWay.current = false;
      setLoading(false);
    }
  }

  return { error, loading, run, clearError: () => setError("") };
}
