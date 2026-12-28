// @vitest-environment jsdom
import React from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { GlobalErrorHandler } from "@/components/GlobalErrorHandler";
import { useListSortMode, type SortMode } from "./list-sort";

vi.mock("@/components/ErrorScreen", () => ({
  ErrorScreen: ({ message }: { message: string }) => <p>The app is gone: {message}</p>,
}));
vi.mock("@/components/DbRecoveryScreen", () => ({ DbRecoveryScreen: () => null }));

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <React.Suspense>{children}</React.Suspense>
);

/** The page of a list, opened and left again. */
async function onPageOf(listId: string, choose?: SortMode) {
  const page = await act(async () => renderHook(() => useListSortMode(listId), { wrapper }));
  if (choose) await act(async () => page.result.current[1](choose));
  const [shown] = page.result.current;
  page.unmount();
  return shown;
}

it("keeps the order of a list when another list gets one", async () => {
  await AsyncStorage.setItem("listSortModes", JSON.stringify({ kanji: "heisig" }));
  expect(await onPageOf("words", "freq")).toBe("freq");
  expect(await onPageOf("verbs", "added")).toBe("added");

  expect(await onPageOf("kanji")).toBe("heisig");
  expect(await onPageOf("words")).toBe("freq");
  expect(await onPageOf("verbs")).toBe("added");
  expect(JSON.parse((await AsyncStorage.getItem("listSortModes"))!)).toEqual({
    kanji: "heisig",
    words: "freq",
    verbs: "added",
  });
});

it("opens a list although the orders cannot be read, and loses none of them", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await AsyncStorage.setItem("listSortModes", JSON.stringify({ kanji: "heisig" }));
  const failOnce = () =>
    vi.spyOn(AsyncStorage, "getItem").mockRejectedValueOnce(new Error("no storage"));
  failOnce();
  expect(await onPageOf("kanji")).toBe("list");
  expect(await onPageOf("kanji")).toBe("heisig");

  failOnce();
  expect(await onPageOf("words", "freq")).toBe("freq");
  expect(await onPageOf("kanji")).toBe("heisig");
  expect(await onPageOf("words")).toBe("freq");
});

it.each(["getItem", "setItem"] as const)(
  "changes the order for this visit if %s fails, and leaves the others alone",
  async (step) => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("ErrorUtils", { setGlobalHandler: () => {} });
    vi.stubGlobal("onunhandledrejection", undefined);
    // What a browser does with a rejection that nobody handles.
    const report = (reason: unknown) => (globalThis as any).onunhandledrejection({ reason });
    process.on("unhandledRejection", report);
    const stored = JSON.stringify({ kanji: "heisig" });
    await AsyncStorage.setItem("listSortModes", stored);
    const Page = () => {
      const [mode, setMode] = useListSortMode("words");
      return <button onClick={() => setMode("freq")}>{mode}</button>;
    };
    const app = await act(async () =>
      render(
        <GlobalErrorHandler>
          <React.Suspense>
            <Page />
          </React.Suspense>
        </GlobalErrorHandler>,
      ),
    );

    warned.mockClear();
    const failing = vi.spyOn(AsyncStorage, step).mockRejectedValue(new Error("no storage"));
    await act(async () => {
      fireEvent.click(screen.getByText("list"));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    failing.mockRestore();
    process.off("unhandledRejection", report);

    expect(document.body.textContent).toBe("freq");
    expect(warned).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem("listSortModes")).toBe(stored);
    app.unmount();
    vi.unstubAllGlobals();
    expect(await onPageOf("kanji")).toBe("heisig");
  },
);
