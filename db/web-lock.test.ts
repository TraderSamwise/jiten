/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Delivers to every other channel of the name, never to the sender, as the browser does. */
class FakeBroadcastChannel {
  static open = new Set<FakeBroadcastChannel>();
  onmessage: ((event: MessageEvent) => void) | null = null;

  constructor(public readonly name: string) {
    FakeBroadcastChannel.open.add(this);
  }

  postMessage(data: unknown) {
    for (const peer of FakeBroadcastChannel.open) {
      if (peer !== this) queueMicrotask(() => peer.onmessage?.({ data } as MessageEvent));
    }
  }
}

/** Another window, as far as this one can tell. */
function otherWindow() {
  const channel = new FakeBroadcastChannel("jiten-db-lock");
  const heard: { type: string; claim?: { visible: boolean; at: number } }[] = [];
  channel.onmessage = (event) => heard.push(event.data);
  return {
    heard,
    types: () => heard.map((message) => message.type),
    claims: (claim: { visible: boolean; at: number }) =>
      channel.postMessage({ type: "please-release", claim: { id: 0, ...claim } }),
  };
}

const closeVfs = vi.fn();
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("web-lock", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    FakeBroadcastChannel.open.clear();
    vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
    closeVfs.mockReset().mockResolvedValue(undefined);
    (globalThis as any).__expoSqliteCloseVFS = closeVfs;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function openHere() {
    const lock = await import("./web-lock");
    const opened = lock.ensureLockAvailable();
    await wait(300);
    await opened;
    return lock;
  }

  it("asks once for opens that start together", async () => {
    const other = otherWindow();
    const { ensureLockAvailable } = await import("./web-lock");
    const opens = Promise.all([ensureLockAvailable(), ensureLockAvailable()]);
    await wait(300);
    await opens;
    expect(other.types()).toEqual(["please-release"]);
  });

  it("clears the providers before closing, and only then answers", async () => {
    const lock = await openHere();
    const other = otherWindow();
    const order: string[] = [];
    lock.onReleaseRequested(() => order.push("cleared"));
    closeVfs.mockImplementation(async () => void order.push("closed"));

    other.claims({ visible: true, at: Date.now() + 1 });
    await wait(10);

    expect(order).toEqual(["cleared", "closed"]);
    expect(other.types()).toEqual(["released"]);
    expect(lock.isDatabaseElsewhere()).toBe(true);
    await expect(lock.ensureLockAvailable()).rejects.toThrow("open in another window");
  });

  it("keeps the databases from an older claim, and from a window out of view", async () => {
    const lock = await openHere();
    const other = otherWindow();

    other.claims({ visible: true, at: 1 });
    other.claims({ visible: false, at: Date.now() + 1000 });
    await wait(10);

    expect(lock.isDatabaseElsewhere()).toBe(false);
    expect(closeVfs).not.toHaveBeenCalled();
    // Answered with the better claim, so the other window knows to wait.
    expect(other.types()).toEqual(["please-release", "please-release"]);
  });

  it("takes them back even from a claim dated ahead of this clock", async () => {
    const lock = await openHere();
    const other = otherWindow();
    const ahead = Date.now() + 3_600_000;
    other.claims({ visible: true, at: ahead });
    await wait(10);

    lock.takeDatabase();
    await wait(10);

    expect(lock.isDatabaseElsewhere()).toBe(false);
    expect(other.heard.at(-1)?.claim?.at).toBeGreaterThan(ahead);
  });

  it("closes again when asked again, for a stray query takes the handles back", async () => {
    await openHere();
    const other = otherWindow();
    const at = Date.now() + 1;
    other.claims({ visible: true, at });
    await wait(10);
    other.claims({ visible: true, at });
    await wait(10);
    expect(closeVfs).toHaveBeenCalledTimes(2);
  });

  it("does not answer for databases it never opened", async () => {
    const lock = await import("./web-lock");
    lock.onReleaseRequested(() => {});
    const other = otherWindow();
    other.claims({ visible: true, at: Date.now() });
    await wait(10);
    expect(other.heard).toEqual([]);
    expect(lock.isDatabaseElsewhere()).toBe(false);
  });
});
