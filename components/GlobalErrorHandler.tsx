import React, { useEffect, useState } from "react";
import { ErrorScreen, checkForUpdates } from "@/components/ErrorScreen";
import { DbRecoveryScreen } from "@/components/DbRecoveryScreen";
import { captureException } from "@/lib/sentry";
import { isClosedUserDbConnectionError, isStorageFullError } from "@/db/db-errors";
import { reportStorageFull } from "@/db/storage-full";
import { isDatabaseElsewhere } from "@/db/web-lock";

interface CaughtError {
  message: string;
  stack?: string;
  source: string;
}

function isDbError(error: CaughtError): boolean {
  // Errors explicitly reported by our DB wrapper
  if (error.source === "Database Error") return true;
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
    const error = { message, stack, source: "Unhandled Promise Rejection" };
    // A query of a screen that has gone, along with the database it was meant for: its
    // account has left, or another window has the databases, which the gate tells the user.
    if (isClosedUserDbConnectionError(reason) || (isDatabaseElsewhere() && isDbError(error))) {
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

export function GlobalErrorHandler({ children }: { children: React.ReactNode }) {
  const [error, setError] = useState<CaughtError | null>(null);

  useEffect(() => {
    globalErrorSetter = setError;
    setupGlobalHandlers();
    return () => {
      globalErrorSetter = null;
    };
  }, []);

  if (error) {
    const dismiss = () => setError(null);

    if (isDbError(error)) {
      return <DbRecoveryScreen error={error} onDismiss={dismiss} />;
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
