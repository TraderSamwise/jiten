// @vitest-environment jsdom
/** The theme setting, with the real colour scheme code of each platform over a made-up device. */
import React from "react";
import Module, { createRequire } from "module";
import { act, cleanup, renderHook } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThemePreference } from "@/stores/settings";

type Scheme = "light" | "dark";
type Listener = (state: { colorScheme: Scheme }) => void;

/**
 * As RCTAppearance.mm and AppearanceModule.kt have it: a forced scheme hides the phone's own,
 * and a change is only told if the scheme in effect changes. A browser cannot be forced.
 */
const h = vi.hoisted(() => {
  const listeners = new Set<Listener>();
  const device = {
    own: "light" as Scheme,
    forced: null as Scheme | null,
    told: "light" as Scheme,
    listeners,
    inEffect: () => device.forced ?? device.own,
    tell() {
      if (device.inEffect() === device.told) return;
      device.told = device.inEffect();
      listeners.forEach((listener) => listener({ colorScheme: device.told }));
    },
  };
  const reactNative = {
    Platform: { OS: "ios" },
    AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
    AccessibilityInfo: { isReduceMotionEnabled: async () => false, addEventListener() {} },
    Appearance: {
      getColorScheme: () => device.inEffect(),
      setColorScheme(scheme: Scheme | null) {
        device.forced = scheme;
        device.tell();
      },
      addChangeListener(listener: Listener) {
        listeners.add(listener);
        return { remove: () => listeners.delete(listener) };
      },
    },
  };
  return {
    device,
    reactNative,
    interop: null as unknown as {
      colorScheme: { get: () => Scheme; set: (theme: ThemePreference) => void };
    },
  };
});
vi.mock("react-native", () => h.reactNative);
vi.mock("nativewind", () => ({
  get colorScheme() {
    return h.interop.colorScheme;
  },
}));

const loader = Module as unknown as { _load: (id: string, ...rest: unknown[]) => unknown };
const load = loader._load;
loader._load = function (this: unknown, id, ...rest) {
  return id === "react-native" ? h.reactNative : load.call(this, id, ...rest);
};
const RUNTIME = "node_modules/react-native-css-interop/dist/runtime/";
const nodeRequire = createRequire(`${process.cwd()}/x.js`);

const { device } = h;
const turn = (scheme: Scheme) =>
  act(async () => {
    device.own = scheme;
    device.tell();
  });

describe.each(["web", "native"] as const)("the theme on %s", (platform) => {
  let setTheme: (theme: ThemePreference) => Promise<void>;
  const shown = () => h.interop.colorScheme.get();

  async function launch(own: Scheme) {
    cleanup();
    device.listeners.clear();
    Object.assign(device, { own, forced: null, told: own });
    for (const id of Object.keys(nodeRequire.cache))
      if (id.includes("react-native-css-interop")) delete nodeRequire.cache[id];
    vi.resetModules();
    vi.doMock("@/lib/apply-theme", () =>
      platform === "web" ? import("./apply-theme.web") : import("./apply-theme.native"),
    );
    h.interop = nodeRequire(
      `./${RUNTIME}${platform === "web" ? "web/color-scheme" : "native/appearance-observables"}.js`,
    );
    const { useThemeEffect } = await import("./theme-effect");
    const { themeAtom } = await import("@/stores/settings");
    const store = createStore();
    renderHook(() => useThemeEffect(), {
      wrapper: ({ children }) => <Provider store={store}>{children}</Provider>,
    });
    await act(async () => {});
    setTheme = (theme) => act(async () => store.set(themeAtom, theme));
  }

  beforeEach(() => {
    localStorage.clear();
    // Its test mode sets the colour by itself, which no phone does.
    vi.stubEnv("NODE_ENV", "production");
    document.documentElement.className = "";
    document.documentElement.style.setProperty("--css-interop-darkMode", "class dark");
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
  });
  const expectShown = (scheme: Scheme) => {
    expect(shown()).toBe(scheme);
    if (platform === "web")
      expect(document.documentElement.classList.contains("dark")).toBe(scheme === "dark");
  };

  it("follows the device while it is System", async () => {
    await launch("light");
    expectShown("light");
    await turn("dark");
    expectShown("dark");
    await turn("light");
    expectShown("light");
  });

  it("starts dark on a dark device", async () => {
    await launch("dark");
    expectShown("dark");
  });

  it("stays as chosen, whatever the device does", async () => {
    await launch("light");
    await setTheme("dark");
    expectShown("dark");
    await turn("dark");
    await turn("light");
    expectShown("dark");
  });

  it("takes up the device's own again when set back to System", async () => {
    await launch("light");
    await setTheme("dark");
    await setTheme("system");
    expectShown("light");
    await turn("dark");
    expectShown("dark");
    await setTheme("light");
    expectShown("light");
    await setTheme("system");
    expectShown("dark");
  });
});
