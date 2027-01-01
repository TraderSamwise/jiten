import React, { useEffect, useRef, useState } from "react";
import { ErrorScreen, checkForUpdates } from "@/components/ErrorScreen";
import { DbRecoveryScreen } from "@/components/DbRecoveryScreen";
import { captureException } from "@/lib/sentry";
import { isClosedUserDbConnectionError, isStorageFullError, isUserDbError } from "@/db/db-errors";
import { isDictionaryDamage, onDictionaryDamage } from "@/db/dictionary-errors";
import { reportStorageFull } from "@/db/storage-full";
import { isDatabaseElsewhere } from "@/db/web-lock";
import { resetDictionary } from "@/lib/reset-dictionary";

interface CaughtError {
  message: string;
  stack?: string;
  source: string;
  /** What gave it, where that is known. Only the user's database may be offered a reset. */
  database?: "user" | "dictionary";
}

const databaseOf = (err: unknown): CaughtError["database"] =>
  isUserDbError(err) ? "user" : isDictionaryDamage(err) ? "dictionary" : undefined;

/** Whichever database it was. The cloud's server and every downloaded file word theirs so too. */
function soundsLikeSqlite(error: CaughtError): boolean {
  // Errors from expo-sqlite web worker — all flow through workerMessageHandler.
  // Also match common SQLite error strings as fallback in case function names get minified.
  // The worker starts every message of SQLite with its code, and its client adds "Error: ".
  const text = `${error.message} ${error.stack ?? ""}`;
  return (
    /^(Error: )*Error code \d+: /.test(error.message) ||
    text.includes("workerMessageHandler") ||
    text.includes("WorkerChannel") ||
    text.includes("expo-sqlite") ||
    text.includes("SQL logic error") ||
    text.includes("SQLITE_") ||
    text.includes("database is locked") ||
    text.includes("no such table") ||
    text.includes("no such column")
  );
}

let globalErrorSetter: ((error: CaughtError) => void) | null = null;

/** Call this from DB wrappers to surface query errors as recoverable DB errors */
export function notifyDbError(err: unknown, sql?: string) {
  // The personal association index (primitive_note_assoc) is best-effort and rebuildable;
  // its query failures must never surface the recovery UI or reload the page. Still report
  // to Sentry (tagged) for diagnostics, then stop.
  const bestEffort = sql?.includes("primitive_note_assoc") ?? false;

  // Always report to Sentry, even if we auto-refresh
  captureException(err, {
    tags: { type: "database", bestEffort: bestEffort ? "true" : "false" },
  });

  if (bestEffort) return;
  // The data is sound then, and a reset would lose it for nothing.
  if (isStorageFullError(err)) return reportStorageFull(err);

  // Web: stale background tabs can produce transient WASM SQLite errors.
  // Auto-refresh once — if the error recurs after refresh, show recovery UI.
  if (
    typeof window !== "undefined" &&
    typeof localStorage !== "undefined" &&
    typeof window.location?.reload === "function"
  ) {
    const KEY = "jiten_db_err_refresh";
    const last = localStorage.getItem(KEY);
    const now = Date.now();
    // If no recent auto-refresh (or last one was >30s ago), try refreshing
    if (!last || now - Number(last) > 30_000) {
      localStorage.setItem(KEY, String(now));
      window.location.reload();
      return;
    }
    // Already refreshed recently — clear the flag and fall through to error UI
    localStorage.removeItem(KEY);
  }

  const message = err instanceof Error ? err.message : String(err);
  const stack = err instanceof Error ? err.stack : undefined;
  globalErrorSetter?.({
    message: sql ? `${message}\n\nQuery: ${sql}` : message,
    stack,
    source: "Database Error",
    database: "user",
  });
}

function setupGlobalHandlers() {
  // Catch uncaught JS exceptions
  ErrorUtils.setGlobalHandler((error: Error, isFatal?: boolean) => {
    captureException(error, {
      tags: { type: "uncaught", fatal: isFatal ? "true" : "false" },
    });
    globalErrorSetter?.({
      message: `${isFatal ? "[Fatal] " : ""}${error.message}`,
      stack: error.stack,
      source: "Uncaught Exception",
      database: databaseOf(error),
    });
    // Log but don't call original handler — it terminates the app on fatal errors
    console.error("[GlobalErrorHandler]", error);
  });

  // Catch unhandled promise rejections
  const originalRejection = (global as any).onunhandledrejection;
  (global as any).onunhandledrejection = (event: any) => {
    const reason = event?.reason;
    const message =
      reason instanceof Error
        ? reason.message
        : typeof reason === "string"
          ? reason
          : JSON.stringify(reason);
    const stack = reason instanceof Error ? reason.stack : undefined;
    const error = {
      message,
      stack,
      source: "Unhandled Promise Rejection",
      database: databaseOf(reason),
    };
    // A query of a screen that has gone, along with the database it was meant for: its
    // account has left, or another window has the databases, which the gate tells the user.
    if (
      isClosedUserDbConnectionError(reason) ||
      (isDatabaseElsewhere() && soundsLikeSqlite(error))
    ) {
      return;
    }
    // The save that a screen did not wait for. Resetting the database is no cure for it.
    if (isStorageFullError(reason)) {
      reportStorageFull(reason);
      return;
    }
    captureException(reason, { tags: { type: "unhandled_rejection" } });
    globalErrorSetter?.(error);
    originalRejection?.(event);
  };
}

/** A later error does not take the place of one that matters more. */
const weight = ({ database }: CaughtError) =>
  database === "user" ? 2 : database === "dictionary" ? 1 : 0;

function DamagedDictionary({ onDismiss }: { onDismiss: () => void }) {
  const [isWaiting, setIsWaiting] = useState(false);
  const load = async () => {
    if (isWaiting) return;
    setIsWaiting(true);
    await resetDictionary().finally(() => setIsWaiting(false));
  };
  return (
    <ErrorScreen
      title="The dictionary is damaged"
      source="Jiten has to load it again, and the recordings with it"
      message="Your lists, cards and books are not part of it. They stay as they are."
      primaryAction={{
        label: isWaiting ? "Please wait..." : "Load the dictionary again",
        onPress: load,
      }}
      // Not while it waits, as the files would then go from under the app.
      secondaryAction={isWaiting ? undefined : { label: "Not now", onPress: onDismiss }}
    />
  );
}

export function GlobalErrorHandler({ children }: { children: React.ReactNode }) {
  const [error, setError] = useState<CaughtError | null>(null);

  /** Until the next start: whoever goes on with it damaged should not be stopped by every search. */
  const goesOnDamaged = useRef(false);

  useEffect(() => {
    const show = (next: CaughtError) => {
      if (next.database === "dictionary" && goesOnDamaged.current) return;
      setError((shown) => (shown && weight(shown) > weight(next) ? shown : next));
    };
    globalErrorSetter = show;
    setupGlobalHandlers();
    const stopHearing = onDictionaryDamage((err) => {
      if (goesOnDamaged.current || isDatabaseElsewhere()) return;
      captureException(err, { tags: { type: "database" } });
      show({ message: String(err), source: "Dictionary", database: "dictionary" });
    });
    return () => {
      stopHearing();
      globalErrorSetter = null;
    };
  }, []);

  if (error) {
    const dismiss = () => setError(null);

    if (error.database === "user") {
      return <DbRecoveryScreen error={error} onDismiss={dismiss} />;
    }
    if (error.database === "dictionary") {
      const goOn = () => {
        goesOnDamaged.current = true;
        dismiss();
      };
      return <DamagedDictionary onDismiss={goOn} />;
    }

    return (
      <ErrorScreen
        source={error.source}
        message={error.message}
        stack={error.stack}
        primaryAction={{ label: "Dismiss", onPress: dismiss }}
        secondaryAction={{
          label: "Check for Updates",
          onPress: () => checkForUpdates(dismiss),
        }}
      />
    );
  }

  return <>{children}</>;
}
