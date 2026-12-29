import { useEffect } from "react";
import { announce } from "@/lib/announce";

/** Announces `message` when it comes up and when it changes. */
export function useAnnouncement(message: string | false | null | undefined) {
  useEffect(() => {
    if (message) announce(message);
  }, [message]);
}
