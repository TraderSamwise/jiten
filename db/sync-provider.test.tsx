/**
 * Sync provider integration tests.
 *
 * Renders the real SyncProvider with mocked dependencies (DB, Turso, sync engine)
 * and tests timing, dirty flags, foreground/background behavior, and the sync loop.
 *
 * @vitest-environment jsdom
 */
import React from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { AppState } from "react-native";
import { env } from "@/lib/env";
import { getCloudAccess } from "@/lib/turso-token";
import { createTestDb } from "@/test/test-db";
import { setDataOwner } from "./data-owner";
import type { SyncResult } from "./sync-engine";
import { moveCardsInCloud } from "./moved-cards";
import { resetLocalUserData } from "./sync-helpers";
import { createTursoClient } from "./turso-client";
import type { WrappedUserDb } from "./user-db";

// ---------------------------------------------------------------------------
// Mocks — must be before SyncProvider import
// ---------------------------------------------------------------------------

const mockExecute = vi.fn();
const mockSync = vi.fn().mockResolvedValue({ ok: true, pulled: 0, pushed: 0 });

const mockClockCheck = vi.fn(async (..._: unknown[]) => {});

vi.mock("./sync-engine", () => ({
  REFUSED_KEY: "refused_rows",
  sync: (...args: any[]) => mockSync(...args),
  isNetworkError: (err: unknown) => /Failed to fetch/.test(String(err)),
  noteClockSetBack: (...args: unknown[]) => mockClockCheck(...args),
}));

const { reportStorageFull } = vi.hoisted(() => ({ reportStorageFull: vi.fn() }));
vi.mock("./storage-full", () => ({ reportStorageFull }));
vi.mock("./moved-cards", () => ({ moveCardsInCloud: vi.fn().mockResolvedValue(undefined) }));
vi.mock("./turso-client", () => ({
  createTursoClient: vi.fn(() => ({ execute: mockExecute, batch: vi.fn() })),
  isSyncEnabled: () => true,
}));

vi.mock("@/lib/turso-token", () => ({
  getCloudAccess: vi.fn().mockResolvedValue({ jwt: "mock-token", url: "libsql://mock" }),
}));

let mockUserDb: WrappedUserDb | null = null;

vi.mock("./user-provider", () => ({
  useUserDb: () => mockUserDb,
}));

vi.mock("./provider", () => ({
  useDatabase: () => ({ dictDb: null, audioDb: null, triggerBackgroundDownloads: vi.fn() }),
}));

vi.mock("@/stores/bookmarks", () => ({
  useBookmarkStore: Object.assign(() => ({}), {
    getState: () => ({ load: vi.fn().mockResolvedValue(undefined) }),
  }),
}));

vi.mock("@/stores/lists", () => ({
  useListsStore: Object.assign(() => ({}), {
    getState: () => ({ load: vi.fn().mockResolvedValue(undefined) }),
  }),
}));

vi.mock("./sync-helpers", async (original) => ({
  ...(await original<typeof import("./sync-helpers")>()),
  resetLocalUserData: vi.fn().mockResolvedValue(undefined),
  hasLocalData: vi.fn().mockResolvedValue(false),
}));

import { SyncProvider, useSync, SYNC_INTERVAL_MS, FORCE_SYNC_EVERY_N } from "./sync-provider";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createWrapper(userId = "test-user") {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <SyncProvider userId={userId} isAccountConfirmed getToken={async () => "mock-token"}>
        {children}
      </SyncProvider>
    );
  };
}

/**
 * Flush all pending promises and timers. With fake timers, we need to
 * repeatedly advance by 0 and yield to the microtask queue until everything
 * settles. The init flow has chained async effects (reconciliation → turso
 * token → dirty check → triggerSync) so we need multiple rounds.
 */
async function settle(rounds = 20) {
  for (let i = 0; i < rounds; i++) {
    vi.advanceTimersByTime(0);
    await act(async () => {
      await Promise.resolve();
    });
  }
}

/** Advance fake timers by ms and settle */
async function advance(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await settle(5);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("SyncProvider", () => {
  let db: ReturnType<typeof createTestDb>;

  beforeEach(async () => {
    vi.useFakeTimers();
    db = createTestDb();
    await setDataOwner(db, "test-user");
    mockUserDb = db;
    mockSync.mockClear();
    mockSync.mockResolvedValue({ ok: true, pulled: 0, pushed: 0 });
    (AppState as any)._reset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    db.close();
    mockUserDb = null;
  });

  // -------------------------------------------------------------------------
  // Initial sync
  // -------------------------------------------------------------------------

  it("triggers sync on mount when last sync was long ago", async () => {
    renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    expect(mockSync).toHaveBeenCalled();
  });

  it("skips initial sync when last sync was recent", async () => {
    await db.runAsync("INSERT INTO sync_meta (key, value) VALUES (?, ?)", [
      "last_sync_completed_at",
      new Date().toISOString(),
    ]);
    renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    expect(mockSync).not.toHaveBeenCalled();
  });

  it("syncs on mount when the last sync lies in the future", async () => {
    await db.runAsync("INSERT INTO sync_meta (key, value) VALUES (?, ?)", [
      "last_sync_completed_at",
      new Date(Date.now() + 3 * 86_400_000).toISOString(),
    ]);
    renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    expect(mockSync).toHaveBeenCalledTimes(1);
  });

  it("triggers sync on mount when dirty flag is persisted", async () => {
    // Set both recent sync AND dirty flag — dirty should win
    await db.runAsync("INSERT INTO sync_meta (key, value) VALUES (?, ?)", [
      "last_sync_completed_at",
      new Date().toISOString(),
    ]);
    await db.runAsync("INSERT INTO sync_meta (key, value) VALUES (?, ?)", ["sync_dirty", "1"]);
    renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    expect(mockSync).toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // markDirty
  // -------------------------------------------------------------------------

  it("markDirty persists sync_dirty to the database", async () => {
    await db.runAsync("INSERT INTO sync_meta (key, value) VALUES (?, ?)", [
      "last_sync_completed_at",
      new Date().toISOString(),
    ]);
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    mockSync.mockClear();

    act(() => {
      result.current.markDirty();
    });
    await settle();

    const row = await db.getFirstAsync<{ value: string }>(
      "SELECT value FROM sync_meta WHERE key = ?",
      ["sync_dirty"],
    );
    expect(row?.value).toBe("1");
  });

  // -------------------------------------------------------------------------
  // Sync loop — dirty-gated with force every Nth tick
  // -------------------------------------------------------------------------

  it("sync loop skips when not dirty", async () => {
    await db.runAsync("INSERT INTO sync_meta (key, value) VALUES (?, ?)", [
      "last_sync_completed_at",
      new Date().toISOString(),
    ]);
    renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    mockSync.mockClear();

    // Advance through several ticks — not enough for force sync
    for (let i = 0; i < FORCE_SYNC_EVERY_N - 1; i++) {
      await advance(SYNC_INTERVAL_MS);
    }
    expect(mockSync).not.toHaveBeenCalled();
  });

  it("sync loop fires when dirty", async () => {
    await db.runAsync("INSERT INTO sync_meta (key, value) VALUES (?, ?)", [
      "last_sync_completed_at",
      new Date().toISOString(),
    ]);
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    mockSync.mockClear();

    act(() => {
      result.current.markDirty();
    });
    await advance(SYNC_INTERVAL_MS);
    expect(mockSync).toHaveBeenCalledTimes(1);
  });

  it("sync loop force-fires at the Nth tick even when clean", async () => {
    await db.runAsync("INSERT INTO sync_meta (key, value) VALUES (?, ?)", [
      "last_sync_completed_at",
      new Date().toISOString(),
    ]);
    renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    mockSync.mockClear();

    // Advance through N ticks
    await advance(SYNC_INTERVAL_MS * FORCE_SYNC_EVERY_N);
    expect(mockSync).toHaveBeenCalled();
  });

  it("successful sync clears dirty flag from database", async () => {
    await db.runAsync("INSERT INTO sync_meta (key, value) VALUES (?, ?)", [
      "last_sync_completed_at",
      new Date().toISOString(),
    ]);
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();

    // Mark dirty
    act(() => {
      result.current.markDirty();
    });
    await settle();

    // Verify dirty is set
    let row = await db.getFirstAsync<{ value: string }>(
      "SELECT value FROM sync_meta WHERE key = ?",
      ["sync_dirty"],
    );
    expect(row?.value).toBe("1");

    // Trigger sync via loop tick
    await advance(SYNC_INTERVAL_MS);
    // Wait for the 500ms progress bar delay
    await advance(600);
    await settle();

    // Dirty flag should be cleared from DB
    row = await db.getFirstAsync<{ value: string }>("SELECT value FROM sync_meta WHERE key = ?", [
      "sync_dirty",
    ]);
    expect(row).toBeNull();
  });

  it("stays dirty when something changes while a sync runs", async () => {
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    await advance(600);
    let finish!: (result: unknown) => void;
    mockSync.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    act(() => result.current.markDirty());
    await advance(SYNC_INTERVAL_MS);
    act(() => result.current.markDirty());
    finish({ ok: true, pulled: 0, pushed: 1 });
    await settle();
    await advance(600);
    expect(result.current.isDirty).toBe(true);
    const flag = "SELECT value FROM sync_meta WHERE key = 'sync_dirty'";
    expect(await db.getFirstAsync(flag)).toEqual({ value: "1" });

    mockSync.mockClear();
    await advance(SYNC_INTERVAL_MS + 600);
    expect(mockSync).toHaveBeenCalledTimes(1);
    expect(result.current.isDirty).toBe(false);
    expect(await db.getFirstAsync(flag)).toBeNull();
  });

  it("compares at once when opened or asked, and leaves it to the engine otherwise", async () => {
    const inBackground = () => mockSync.mock.calls.map((args) => args[2].background);
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    await advance(600);
    expect(inBackground()).toEqual([false]);

    mockSync.mockClear();
    act(() => result.current.markDirty());
    await advance(SYNC_INTERVAL_MS + 600);
    for (const asked of [undefined, true]) {
      await act(async () => {
        void result.current.triggerSync(asked);
      });
      await advance(600);
    }
    expect(inBackground()).toEqual([true, true, false]);
    expect(mockSync.mock.calls[0][2].userId).toBe("test-user");
  });

  it("asks the server nothing if the data is another account's by then", async () => {
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    await advance(600);
    mockSync.mockClear();
    mockExecute.mockClear();
    await setDataOwner(db, "someone-else");
    await act(async () => {
      void result.current.triggerSync(true);
    });
    await advance(600);
    expect(mockSync).not.toHaveBeenCalled();
    expect(mockExecute).not.toHaveBeenCalled();
    expect(result.current.lastError).toMatch(/another account/);
  });

  // -------------------------------------------------------------------------
  // Foreground / background
  // -------------------------------------------------------------------------

  it("going to background fires silent sync when dirty", async () => {
    await db.runAsync("INSERT INTO sync_meta (key, value) VALUES (?, ?)", [
      "last_sync_completed_at",
      new Date().toISOString(),
    ]);
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    mockSync.mockClear();

    act(() => {
      result.current.markDirty();
    });
    act(() => {
      (AppState as any)._simulateChange("background");
    });
    await settle();
    expect(mockSync).toHaveBeenCalled();
  });

  it("going to background skips when not dirty", async () => {
    await db.runAsync("INSERT INTO sync_meta (key, value) VALUES (?, ?)", [
      "last_sync_completed_at",
      new Date().toISOString(),
    ]);
    renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    mockSync.mockClear();

    act(() => {
      (AppState as any)._simulateChange("background");
    });
    await settle();
    expect(mockSync).not.toHaveBeenCalled();
  });

  it("returning to foreground fires sync when dirty", async () => {
    await db.runAsync("INSERT INTO sync_meta (key, value) VALUES (?, ?)", [
      "last_sync_completed_at",
      new Date().toISOString(),
    ]);
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    mockSync.mockClear();

    act(() => {
      result.current.markDirty();
    });
    act(() => {
      (AppState as any)._simulateChange("active");
    });
    await settle();
    expect(mockSync).toHaveBeenCalled();
  });

  it("returning to foreground fires sync when elapsed >= interval", async () => {
    await db.runAsync("INSERT INTO sync_meta (key, value) VALUES (?, ?)", [
      "last_sync_completed_at",
      new Date().toISOString(),
    ]);
    renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    mockSync.mockClear();

    // Advance past the sync interval (simulating time in background)
    await advance(SYNC_INTERVAL_MS + 1000);
    mockSync.mockClear();

    act(() => {
      (AppState as any)._simulateChange("active");
    });
    await settle();
    expect(mockSync).toHaveBeenCalled();
  });

  it("returning to foreground skips when clean and recently synced", async () => {
    // Mount and let initial sync run (sets lastSyncCompletedRef)
    renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    // Wait for the 500ms progress bar delay
    await advance(600);
    await settle();
    mockSync.mockClear();

    // Immediately go background → foreground
    act(() => {
      (AppState as any)._simulateChange("background");
    });
    act(() => {
      (AppState as any)._simulateChange("active");
    });
    await settle();
    expect(mockSync).not.toHaveBeenCalled();
  });

  it("returning to foreground fires sync when the clock was set back meanwhile", async () => {
    renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    await advance(600);
    mockSync.mockClear();
    act(() => (AppState as any)._simulateChange("background"));
    vi.setSystemTime(Date.now() - 2 * 3_600_000);
    act(() => (AppState as any)._simulateChange("active"));
    await settle();
    expect(mockSync).toHaveBeenCalledTimes(1);
  });

  // -------------------------------------------------------------------------
  // triggerSync marks dirty
  // -------------------------------------------------------------------------

  it("triggerSync marks dirty flag in database before syncing", async () => {
    // Hold the sync open so it doesn't clear the dirty flag before we check
    let resolveSync: (v: any) => void;
    mockSync.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSync = resolve;
        }),
    );

    await db.runAsync("INSERT INTO sync_meta (key, value) VALUES (?, ?)", [
      "last_sync_completed_at",
      new Date().toISOString(),
    ]);
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    // Initial sync skipped (recent last_sync_completed_at, not dirty)

    // Call triggerSync (the public API used by list import, delete, etc.)
    await act(async () => {
      result.current.triggerSync();
    });
    await settle();

    // Dirty flag should have been set in the database
    const row = await db.getFirstAsync<{ value: string }>(
      "SELECT value FROM sync_meta WHERE key = ?",
      ["sync_dirty"],
    );
    expect(row?.value).toBe("1");
    // And sync should have been called
    expect(mockSync).toHaveBeenCalled();

    // Clean up: resolve the pending sync
    await act(async () => {
      resolveSync!({ ok: true, pulled: 0, pushed: 0 });
    });
    await advance(600);
    await settle();
  });

  it("triggerSync persists dirty flag even when sync is already in progress", async () => {
    // Make sync take a while so we can trigger a second one during it
    let resolveSync: (v: any) => void;
    mockSync.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSync = resolve;
        }),
    );

    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();

    // First sync is now in progress (from init). Clear the dirty flag manually
    // to simulate it being clean before the mutation.
    await db.runAsync("DELETE FROM sync_meta WHERE key = ?", ["sync_dirty"]);

    // Call triggerSync while the first sync is in progress — this is the
    // exact scenario that used to lose data (mutation during active sync).
    await act(async () => {
      result.current.triggerSync();
    });
    await settle();

    // Dirty flag must be persisted BEFORE the queued sync runs
    const row = await db.getFirstAsync<{ value: string }>(
      "SELECT value FROM sync_meta WHERE key = ?",
      ["sync_dirty"],
    );
    expect(row?.value).toBe("1");

    // Resolve the in-progress sync so the queued one can run
    await act(async () => {
      resolveSync!({ ok: true, pulled: 0, pushed: 0 });
    });
    await settle();
    // Wait for progress bar delay
    await advance(600);
    await settle();
  });

  it("notes a book another device removed as soon as the sync has pulled it", async () => {
    await db.runAsync("INSERT INTO sync_meta (key, value) VALUES ('remote_schema_version', '1')");
    mockExecute.mockResolvedValue({ rows: [{ id: "book" }] });
    let noted: unknown;
    mockSync.mockImplementation(async (...args: any[]) => {
      await db.runAsync(
        `INSERT INTO books (id, title, source, saved, created_at, updated_at)
         VALUES ('book', 'book', 'import', 0, '2026', '2026')`,
      );
      await args[2].onPullApplied(1);
      noted = await db.getFirstAsync("SELECT key FROM sync_meta WHERE key LIKE 'removed_book:%'");
      return { ok: true, pulled: 1, pushed: 0 };
    });
    renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    expect(noted).toEqual({ key: "removed_book:book" });
  });

  it("tells the pages of rows that came instead of what it sent", async () => {
    mockSync.mockResolvedValue({ ok: true, pulled: 0, pushed: 1 });
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    await advance(1000);
    expect(result.current.lastPullAt).toBeNull();
    mockSync.mockResolvedValue({ ok: true, pulled: 1, pushed: 0 });
    await act(async () => void result.current.triggerSync());
    await settle();
    expect(result.current.lastPullAt).not.toBeNull();
  });

  it("tells the pages of rows it has pulled before it goes on", async () => {
    mockSync.mockImplementation(async (...args: any[]) => {
      await args[2].onPullApplied(1);
      return new Promise(() => {});
    });
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    expect(result.current).toMatchObject({ lastSyncAt: null, lastPullAt: expect.any(String) });
  });

  it("has the pages look again after a sync that failed, as it may have brought rows", async () => {
    mockSync.mockResolvedValue({ ok: false, error: "full", pulled: 0, pushed: 0 });
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    expect(result.current).toMatchObject({ lastSyncAt: null, lastPullAt: expect.any(String) });
  });

  it.each([
    ["is tried again at the next tick", "SERVER_ERROR: Server returned HTTP status 401", 2, "idle"],
    ["waits for a change or the tenth tick", "no such table: lists", 1, "error"],
  ])("a sync that failed %s (%s)", async (_what, error, syncs, syncStatus) => {
    mockSync.mockResolvedValue({ ok: false, error, pulled: 0, pushed: 0 });
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    expect(mockSync).toHaveBeenCalledOnce();
    expect(result.current.syncStatus).toBe("error");
    await advance(SYNC_INTERVAL_MS);
    expect(mockSync).toHaveBeenCalledTimes(syncs);
    // The second try takes the banner away and does not announce the same failure again.
    expect(result.current).toMatchObject({ syncStatus, lastError: error });
  });

  it("asks for another token than the one refused, for 10 seconds at most", async () => {
    renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    const [access, renew] = vi.mocked(createTursoClient).mock.lastCall!;
    expect(access).toEqual({ jwt: "mock-token", url: "libsql://mock" });

    vi.mocked(getCloudAccess).mockResolvedValueOnce({ ...access, jwt: "new" });
    expect(await renew("mock-token")).toEqual({ ...access, jwt: "new" });
    expect(vi.mocked(getCloudAccess).mock.lastCall).toEqual([
      ...["test-user", expect.any(Function), env.API_BASE_URL],
      ...["mock-token", false],
    ]);

    vi.mocked(getCloudAccess).mockReturnValueOnce(new Promise(() => {}));
    const late = expect(renew("new")).rejects.toThrow("timed out");
    await advance(10_000);
    await late;
  });

  it("waits for a running sync before the device's data gives way to the cloud's", async () => {
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    await advance(600);
    let finish!: (value: SyncResult) => void;
    mockSync.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    act(() => void result.current.triggerSync());
    await settle();
    vi.mocked(resetLocalUserData).mockClear();
    act(() => void result.current.syncWithChoice("use-cloud"));
    await advance(1000);
    expect(resetLocalUserData).not.toHaveBeenCalled();
    await act(async () => finish({ ok: true, pulled: 0, pushed: 0 }));
    for (const ms of [600, 200]) {
      await advance(ms);
      await settle();
    }
    expect(resetLocalUserData).toHaveBeenCalledOnce();
    expect(moveCardsInCloud).toHaveBeenCalledBefore(vi.mocked(resetLocalUserData));
  });

  it("withoutSync waits for a running sync and holds back the next one", async () => {
    let finishSync: (v: any) => void;
    mockSync.mockImplementation(() => new Promise((resolve) => (finishSync = resolve)));
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    expect(mockSync).toHaveBeenCalledTimes(1);

    let finishTask: () => void;
    const task = vi.fn(() => new Promise<void>((resolve) => (finishTask = resolve)));
    let done: Promise<void>;
    act(() => void (done = result.current.withoutSync(task)));
    await advance(300);
    expect(task).not.toHaveBeenCalled();

    // The sync still holds its progress bar for a moment, then the task's poll.
    await act(async () => finishSync!({ ok: true, pulled: 0, pushed: 0 }));
    await advance(600);
    await settle();
    await advance(200);
    await settle();
    expect(task).toHaveBeenCalledTimes(1);

    await act(async () => void result.current.triggerSync());
    await advance(1000);
    expect(mockSync).toHaveBeenCalledTimes(1);

    finishTask!();
    await act(async () => done!);
    await settle();
    expect(mockSync).toHaveBeenCalledTimes(2);

    await act(async () => finishSync!({ ok: true, pulled: 0, pushed: 0 }));
    await advance(600);
  });

  // A restore awaits triggerSync() and must neither fail with it nor believe it.
  it("triggerSync resolves when the sync throws", async () => {
    mockSync.mockRejectedValue(new Error("Network request failed"));
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    let answer: unknown;
    await act(async () => void (answer = await result.current.triggerSync()));
    expect(answer).toMatchObject({ ok: false });
  });

  it("says that storage is full if a sync finds it so", async () => {
    const error = "Error code 13: database or disk is full";
    mockSync.mockResolvedValue({ ok: false, error, pulled: 0, pushed: 0 });
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    await act(async () => void (await result.current.triggerSync()));
    expect(reportStorageFull).toHaveBeenCalledWith(error);
  });

  it("triggerSync answers for the sync that had to wait for the one still running", async () => {
    let finishSync: (v: any) => void;
    mockSync.mockImplementation(() => new Promise((resolve) => (finishSync = resolve)));
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    const answers: SyncResult[] = [];
    await act(async () => {
      for (let i = 0; i < 2; i++)
        void result.current.triggerSync().then((answer) => answers.push(answer));
    });
    expect(mockSync).toHaveBeenCalledTimes(1);

    await act(async () => finishSync!({ ok: true, pulled: 0, pushed: 0 }));
    await advance(600);
    expect(mockSync).toHaveBeenCalledTimes(2);
    expect(answers).toEqual([]);
    await act(async () => finishSync!({ ok: false, error: "failed", pulled: 0, pushed: 0 }));
    expect(answers.map((answer) => answer.error)).toEqual(["failed", "failed"]);
  });

  it("says why the clock could not be checked, and tries again", async () => {
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    await advance(600);
    mockSync.mockClear();
    // For the change that it notes, and for the sync.
    for (let i = 0; i < 2; i++) mockClockCheck.mockRejectedValueOnce(new Error("disk I/O error"));
    let answer: SyncResult | undefined;
    await act(async () => void result.current.triggerSync(true).then((r) => (answer = r)));
    await settle();
    expect(answer).toMatchObject({ ok: false, error: "disk I/O error" });
    expect(result.current).toMatchObject({ syncStatus: "error", lastError: "disk I/O error" });
    expect(mockSync).not.toHaveBeenCalled();
    await advance(SYNC_INTERVAL_MS);
    await advance(600);
    expect(mockSync).toHaveBeenCalledTimes(1);
    expect(result.current).toMatchObject({ syncStatus: "idle", lastError: null });
  });

  it("checks the clock for this account's server, at a change and before a sync", async () => {
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    await advance(600);
    const client = vi.mocked(createTursoClient).mock.results.at(-1)!.value;
    mockClockCheck.mockClear();
    act(() => result.current.markDirty());
    expect(mockClockCheck.mock.calls).toEqual([[db, client]]);
    await advance(SYNC_INTERVAL_MS);
    expect(mockClockCheck.mock.calls).toEqual([
      [db, client],
      [db, client],
    ]);
    expect(mockClockCheck.mock.lastCall![1]).toBe(client);
  });

  it("answers all who wait for a sync if the account leaves before it begins", async () => {
    const { result, unmount } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    await advance(600);
    mockSync.mockClear();
    let finishCheck!: () => void;
    mockClockCheck.mockResolvedValueOnce();
    mockClockCheck.mockImplementationOnce(() => new Promise((resolve) => (finishCheck = resolve)));
    let answers = 0;
    await act(async () => {
      for (let i = 0; i < 2; i++) void result.current.triggerSync(true).then(() => answers++);
    });
    unmount();
    expect(answers).toBe(0);
    finishCheck();
    await settle();
    expect(answers).toBe(2);
    expect(mockSync).not.toHaveBeenCalled();
  });

  describe("the sync before the device is cleared", () => {
    const optionsOfLast = () => mockSync.mock.calls.at(-1)![2];

    it("is a thorough one, though it waits together with another", async () => {
      const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
      await settle();
      await advance(600);
      let finishSync!: (v: SyncResult) => void;
      mockSync.mockImplementationOnce(() => new Promise((resolve) => (finishSync = resolve)));
      await act(async () => void result.current.triggerSync());
      await settle();
      expect(optionsOfLast().beforeClearing).toBe(false);
      mockSync.mockImplementationOnce(() => new Promise(() => {}));
      await act(async () => void result.current.replaceWithCloud({ mayLose: async () => false }));
      await settle();
      await act(async () => void result.current.triggerSync());
      const calls = mockSync.mock.calls.length;
      await act(async () => finishSync({ ok: true, pulled: 0, pushed: 0 }));
      await advance(600);
      expect(mockSync).toHaveBeenCalledTimes(calls + 1);
      expect(optionsOfLast().beforeClearing).toBe(true);
    });

    it("is a thorough one, though other work began before it", async () => {
      const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
      await settle();
      await advance(600);
      const calls = mockSync.mock.calls.length;
      let finishCheck!: () => void;
      let finishWork!: () => void;
      mockClockCheck.mockImplementationOnce(
        () => new Promise((resolve) => (finishCheck = resolve)),
      );
      mockSync.mockImplementationOnce(() => new Promise(() => {}));
      await act(async () => void result.current.replaceWithCloud({ mayLose: async () => false }));
      await settle();
      const work = () => new Promise<void>((resolve) => (finishWork = resolve));
      await act(async () => void result.current.withoutSync(work));
      await act(async () => finishCheck());
      await settle();
      expect(mockSync).toHaveBeenCalledTimes(calls);
      await act(async () => finishWork());
      await advance(600);
      expect(mockSync).toHaveBeenCalledTimes(calls + 1);
      expect(optionsOfLast().beforeClearing).toBe(true);
    });
  });

  it("compares at once in one more try only, as it reads the whole library", async () => {
    mockSync.mockResolvedValue({ ok: false, error: "Failed to fetch", pulled: 0, pushed: 0 });
    renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    for (let i = 0; i < 3; i++) await advance(SYNC_INTERVAL_MS);
    const background = mockSync.mock.calls.map(([, , options]) => options.background);
    expect(background).toEqual([false, false, true, true]);
  });

  it("tries what the user asks for, though the loop's sync before it found no connection", async () => {
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    await advance(600);
    let finishSync: (v: any) => void;
    mockSync.mockImplementationOnce(() => new Promise((resolve) => (finishSync = resolve)));
    act(() => result.current.markDirty());
    await advance(SYNC_INTERVAL_MS);
    let answer: SyncResult | undefined;
    await act(async () => void result.current.triggerSync(true).then((r) => (answer = r)));
    await act(async () => finishSync!({ ok: false, error: "Failed to fetch" }));
    await advance(600);
    expect(answer).toMatchObject({ ok: true });
    expect(result.current.lastError).toBeNull();
  });

  it("compares in the next try if a return to the app waited for the sync that failed", async () => {
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    await advance(600);
    let finishSync: (v: any) => void;
    mockSync.mockImplementationOnce(() => new Promise((resolve) => (finishSync = resolve)));
    await act(async () => void result.current.triggerSync());
    await act(async () => (AppState as any)._simulateChange("active"));
    const calls = mockSync.mock.calls.length;
    await act(async () => finishSync!({ ok: false, error: "Failed to fetch" }));
    await advance(600);
    expect(mockSync).toHaveBeenCalledTimes(calls);
    await advance(SYNC_INTERVAL_MS);
    expect(mockSync.mock.calls.at(-1)![2].background).toBe(false);
  });

  it("tells the user who asked, though the app asked for the same sync later", async () => {
    let finishSync: (v: any) => void;
    mockSync.mockImplementation(() => new Promise((resolve) => (finishSync = resolve)));
    const { result } = renderHook(() => useSync(), { wrapper: createWrapper() });
    await settle();
    await act(async () => {
      void result.current.triggerSync(true);
      void result.current.triggerSync();
    });
    await act(async () => finishSync!({ ok: true, pulled: 0, pushed: 0 }));
    await advance(600);
    await act(async () => finishSync!({ ok: false, error: "Failed to fetch" }));
    expect(result.current.syncStatus).toBe("error");
    expect(result.current.lastError).toContain("connection");
  });

  // -------------------------------------------------------------------------
  // Disabled sync (local user)
  // -------------------------------------------------------------------------

  it("does nothing for local user", async () => {
    const { result } = renderHook(() => useSync(), {
      wrapper: createWrapper("local"),
    });
    await settle();
    await advance(SYNC_INTERVAL_MS * FORCE_SYNC_EVERY_N);

    expect(result.current.syncStatus).toBe("disabled");
    expect(mockSync).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // Constants
  // -------------------------------------------------------------------------

  it("SYNC_INTERVAL_MS is 30 seconds", () => {
    expect(SYNC_INTERVAL_MS).toBe(30_000);
  });

  it("FORCE_SYNC_EVERY_N is 10 (= 5 min)", () => {
    expect(FORCE_SYNC_EVERY_N).toBe(10);
    expect(SYNC_INTERVAL_MS * FORCE_SYNC_EVERY_N).toBe(300_000);
  });
});
