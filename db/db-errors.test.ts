import { LibsqlError } from "@libsql/client/web";
import { describe, expect, it } from "vitest";
import {
  classifyOpenError,
  isClosedUserDbConnectionError,
  serverRefusalMessage,
} from "./db-errors";
import { DatabaseElsewhereError } from "./web-lock";

describe("classifyOpenError", () => {
  it("treats a raw SQLITE_IOERR (code 10) as transient io, not fatal", () => {
    // The exact shape seen in the wild when the OPFS release handshake times out
    // while the holding tab is busy — must NOT escalate to the recovery screen.
    expect(classifyOpenError(new Error("Error: Error: Error code 10: disk I/O error"))).toBe("io");
    expect(classifyOpenError("disk I/O error")).toBe("io");
  });

  it("matches code 10 as a whole token, not a substring", () => {
    // "code 100"/"code 101" are unrelated — must stay fatal, not be retried as io.
    expect(classifyOpenError(new Error("failed with code 100"))).toBe("fatal");
    expect(classifyOpenError(new Error("code 101 something"))).toBe("fatal");
    expect(classifyOpenError(new Error("Error code 10: disk I/O error"))).toBe("io");
  });

  it("classifies recognised OPFS lock messages as lock", () => {
    for (const msg of [
      "createSyncAccessHandle failed",
      "NoModificationAllowedError",
      "Access Handles cannot be created",
      "Invalid VFS state",
    ]) {
      expect(classifyOpenError(new Error(msg))).toBe("lock");
    }
  });

  it("knows a SQLite that did not arrive, whatever the browser says of it", () => {
    const reason = `section (code 10, "Code") extends past end of the module`;
    const err = new Error(`Error: SQLite could not be loaded: RuntimeError: ${reason}`);
    expect(classifyOpenError(err)).toBe("not-loaded");
  });

  it("treats anything else as fatal", () => {
    expect(classifyOpenError(new Error("no such table: lists"))).toBe("fatal");
    expect(classifyOpenError("malformed database schema")).toBe("fatal");
  });
});

describe("isClosedUserDbConnectionError", () => {
  it("matches the benign reconnect-race message", () => {
    expect(isClosedUserDbConnectionError(new Error("Null connection"))).toBe(true);
    expect(isClosedUserDbConnectionError(new Error("disk I/O error"))).toBe(false);
    const cause = new Error("Null connection");
    expect(isClosedUserDbConnectionError(new Error("Failed query", { cause }))).toBe(true);
    expect(isClosedUserDbConnectionError(undefined)).toBe(false);
  });

  it("matches a database that another window has now", () => {
    const cause = new DatabaseElsewhereError();
    expect(isClosedUserDbConnectionError(cause)).toBe(true);
    expect(isClosedUserDbConnectionError(new Error("Failed query", { cause }))).toBe(true);
  });
});

describe("serverRefusalMessage", () => {
  it("says in plain words that the cloud has no space, or takes nothing", () => {
    const full = new LibsqlError("SQLite error: database or disk is full", "SQLITE_FULL");
    expect(serverRefusalMessage(full)).toMatch(/^Your space in the cloud is full.*support page\.$/);
    expect(serverRefusalMessage(new LibsqlError("no room", "SQLITE_FULL"))).toMatch(/is full/);
    const blocked = new LibsqlError("Operation was blocked", "BLOCKED");
    expect(serverRefusalMessage(blocked)).toMatch(/^Syncing is not available/);
  });

  it("leaves a full device and any other error to others", () => {
    expect(serverRefusalMessage(new Error("database or disk is full"))).toBeNull();
    expect(serverRefusalMessage(new LibsqlError("no such table", "SQLITE_UNKNOWN"))).toBeNull();
    expect(serverRefusalMessage(undefined)).toBeNull();
  });
});
