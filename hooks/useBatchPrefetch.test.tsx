/**
 * @vitest-environment jsdom
 */
import { renderHook, waitFor, act, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setAiConsent } from "@/lib/ai-consent";
import { AiNotAllowedError, AiQuotaError, AiUnavailableError } from "@/lib/ai-errors";
import { allowAi } from "@/test/ai-allowed";
import { useBatchPrefetch } from "./useBatchPrefetch";

beforeEach(() => void allowAi());
afterEach(cleanup);

/** Each item becomes one round, so round counts are easy to reason about. */
function renderPump(fetchBatch: (batch: number[]) => Promise<string[]>, lookahead = 2) {
  return renderHook(
    ({ fetch }: { fetch: typeof fetchBatch }) =>
      useBatchPrefetch<number, string>({
        batchSize: 2,
        lookahead,
        defaultErrorMessage: "Could not generate.",
        fetchBatch: fetch,
      }),
    { initialProps: { fetch: fetchBatch } },
  );
}

const items = Array.from({ length: 10 }, (_, i) => i + 1);

describe("useBatchPrefetch", () => {
  it("stops at the lookahead and resumes when the player advances", async () => {
    const fetchBatch = vi.fn(async (batch: number[]) => batch.map(String));
    const { result } = renderPump(fetchBatch);

    await act(async () => {
      await result.current.start(items);
    });

    // Lookahead of 2 is already satisfied by the opening batch
    expect(fetchBatch).toHaveBeenCalledTimes(1);
    expect(result.current.rounds).toEqual(["1", "2"]);
    expect(result.current.hasMore).toBe(true);

    await act(async () => {
      result.current.ensureAhead(2);
    });

    await waitFor(() => expect(result.current.rounds).toHaveLength(4));
  });

  it("never puts two items with the same key into one batch", async () => {
    const fetchBatch = vi.fn(async (batch: number[]) => batch.map(String));
    const { result } = renderHook(() =>
      useBatchPrefetch<number, string>({
        batchSize: 2,
        lookahead: 10,
        defaultErrorMessage: "Could not generate.",
        keyOf: (item) => item % 10,
        fetchBatch,
      }),
    );
    await act(async () => {
      await result.current.start([1, 11, 21, 2, 3]);
    });
    await waitFor(() => expect(result.current.hasMore).toBe(false));
    expect(fetchBatch.mock.calls.map(([batch]) => batch)).toEqual([[1, 2], [11, 3], [21]]);
  });

  it("falls back to the default message when a non-Error is thrown", async () => {
    const fetchBatch = vi
      .fn<(batch: number[]) => Promise<string[]>>()
      .mockResolvedValueOnce(["1", "2"])
      .mockRejectedValue("just a string");
    const { result } = renderPump(fetchBatch, 10);

    await act(async () => {
      await result.current.start(items);
    });

    await waitFor(() => expect(result.current.error).toBe("Could not generate."));
  });

  it("calls the newest fetchBatch after a re-render, not the one start() closed over", async () => {
    const first = vi.fn(async (batch: number[]) => batch.map(String));
    const second = vi.fn(async (batch: number[]) => batch.map((n) => `new-${n}`));

    const { result, rerender } = renderPump(first);
    await act(async () => {
      await result.current.start(items);
    });
    expect(first).toHaveBeenCalledTimes(1);

    rerender({ fetch: second });
    await act(async () => {
      result.current.ensureAhead(2);
    });

    await waitFor(() => expect(second).toHaveBeenCalledTimes(1));
    expect(result.current.rounds).toEqual(["1", "2", "new-3", "new-4"]);
  });

  it("takes a no for the whole game, and does not ask twice", async () => {
    const fetchBatch = vi.fn().mockRejectedValue(new AiNotAllowedError());
    const { result } = renderPump(fetchBatch);
    await act(async () => {
      await expect(result.current.start(items)).rejects.toThrow("nothing was sent");
    });
    await act(async () => result.current.ensureAhead(4));
    expect(fetchBatch).toHaveBeenCalledTimes(1);
  });

  it("stops, without a question, once AI is switched off during a game", async () => {
    let isAllowed = true;
    const ask = vi.fn(async () => true);
    setAiConsent({ isAllowed: () => isAllowed, ask });
    const fetchBatch = vi.fn(async (batch: number[]) => batch.map(String));
    const { result } = renderPump(fetchBatch);
    await act(async () => void (await result.current.start(items)));
    isAllowed = false;
    await act(async () => result.current.ensureAhead(4));
    await act(async () => result.current.ensureAhead(6));
    expect(fetchBatch).toHaveBeenCalledTimes(1);
    expect(ask).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({
      rounds: ["1", "2"],
      hasMore: false,
      quotaExhausted: false,
      error: expect.stringContaining("nothing was sent"),
    });
  });

  it("does not ask about the first batch again, if it failed after AI was switched off", async () => {
    let isAllowed = true;
    setAiConsent({ isAllowed: () => isAllowed, ask: vi.fn() });
    const fetchBatch = vi.fn(async (): Promise<string[]> => {
      isAllowed = false;
      throw new Error("no connection");
    });
    const { result } = renderPump(fetchBatch);
    await act(async () => {
      await expect(result.current.start(items)).rejects.toThrow("nothing was sent");
    });
    expect(fetchBatch).toHaveBeenCalledTimes(1);
  });

  it("does not ask about a batch that failed while AI was switched off", async () => {
    let isAllowed = true;
    setAiConsent({ isAllowed: () => isAllowed, ask: vi.fn() });
    const fetchBatch = vi.fn(async (batch: number[]) => batch.map(String));
    const { result } = renderPump(fetchBatch);
    await act(async () => void (await result.current.start(items)));
    fetchBatch.mockImplementation(async () => {
      isAllowed = false;
      throw new Error("no connection");
    });
    await act(async () => result.current.ensureAhead(4));
    expect(fetchBatch).toHaveBeenCalledTimes(2);
    expect(result.current.error).toMatch(/nothing was sent/);
  });

  it("does not ask an AI that is not available again, for the first batch or a later one", async () => {
    const refused = vi.fn().mockRejectedValue(new AiUnavailableError("not available"));
    const first = renderPump(refused);
    await act(async () => {
      await expect(first.result.current.start(items)).rejects.toThrow("not available");
    });
    expect(refused).toHaveBeenCalledTimes(1);

    const later = vi.fn().mockResolvedValueOnce(["1", "2"]).mockImplementation(refused);
    const { result } = renderPump(later, 10);
    await act(async () => void (await result.current.start(items)));
    await waitFor(() => expect(result.current.hasMore).toBe(false));
    expect(later).toHaveBeenCalledTimes(2);
    expect(result.current).toMatchObject({ quotaExhausted: false, error: "not available" });
  });

  it("stops the queue when the quota is spent", async () => {
    const fetchBatch = vi
      .fn<(batch: number[]) => Promise<string[]>>()
      .mockResolvedValueOnce(["1", "2"])
      .mockRejectedValue(new AiQuotaError("no quota"));
    const { result } = renderPump(fetchBatch, 10);

    await act(async () => {
      await result.current.start(items);
    });

    await waitFor(() => expect(result.current.quotaExhausted).toBe(true));
    // Opening batch, then one refused batch — no retry, no grinding through the queue
    expect(fetchBatch).toHaveBeenCalledTimes(2);
    expect(result.current.hasMore).toBe(false);
  });
});
