import { useEffect } from "react";
import { useUserDb } from "@/db/user-provider";
import { useDatabase } from "@/db/provider";
import { runAssociationBackfill } from "@/db/association-backfill";

/**
 * Headless: populates the personal primitive-association index once, when both the user
 * DB and the primitives of the course are ready. Best-effort — a failure never blocks the app.
 */
export function AssociationBackfill() {
  const userDb = useUserDb();
  const courseDb = useDatabase().course?.db;

  useEffect(() => {
    if (!userDb || !courseDb) return;
    let cancelled = false;
    runAssociationBackfill(userDb, courseDb).catch((e) => {
      if (!cancelled) console.warn("[AssociationBackfill] failed:", String(e));
    });
    return () => {
      cancelled = true;
    };
  }, [userDb, courseDb]);

  return null;
}
