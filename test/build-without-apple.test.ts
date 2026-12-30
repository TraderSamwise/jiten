/**
 * This code goes over the air to builds from before Apple's sheet, where a package that asks for
 * its native half as it loads takes the app down with it.
 */
import fs from "fs";
import path from "path";
import { runInNewContext } from "vm";
import { build, type Metafile } from "esbuild";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..");
const LATE = ["expo-apple-authentication", "expo-crypto"];

const pages = fs
  .readdirSync(path.join(ROOT, "app"), { recursive: true, encoding: "utf8" })
  .filter((file) => /\.tsx?$/.test(file))
  .map((file) => path.join("app", file));

/** Every file and package that is there once the phone's app has loaded all its pages. */
function loadedAtOnce({ inputs }: Metafile, entries: string[]) {
  const loaded = new Set(entries);
  for (const file of loaded)
    for (const { path: next, kind } of inputs[file]?.imports ?? [])
      if (kind !== "dynamic-import") loaded.add(next);
  return loaded;
}

describe("a build without Apple's sheet", () => {
  it("does not load the packages that it has nothing for", async () => {
    const { metafile } = await build({
      absWorkingDir: ROOT,
      entryPoints: pages,
      outdir: "unused",
      write: false,
      metafile: true,
      bundle: true,
      format: "esm",
      packages: "external",
      alias: { "@": ROOT },
      resolveExtensions: [".ios.tsx", ".ios.ts", ".native.tsx", ".native.ts", ".tsx", ".ts", ".js"],
      loader: { ".png": "empty", ".ttf": "empty", ".html": "text", ".css": "empty" },
      logLevel: "silent",
    });
    const loaded = loadedAtOnce(metafile, pages);
    expect(loaded).toContain("lib/provider-sign-in.ts");
    expect(loaded).toContain("components/auth/ProviderButtons.tsx");
    for (const name of LATE) expect(loaded).not.toContain(name);
    expect(loaded).not.toContain("components/auth/NativeAppleButton.tsx");
    // They are in the app, so it is not that they were not found.
    const all = Object.values(metafile.inputs).flatMap((file) => file.imports.map((i) => i.path));
    for (const name of LATE) expect(all).toContain(name);
  });

  it("offers no button though both are switched on", async () => {
    const stubs: Record<string, string> = {
      "react-native": `
        export const Platform = { OS: "ios" };
        export const NativeModules = {};
        export const TurboModuleRegistry = { get: () => null };`,
      "@/lib/env": `export const env = { APPLE_SIGN_IN: true, GOOGLE_SIGN_IN: true };`,
    };
    const { outputFiles } = await build({
      absWorkingDir: ROOT,
      stdin: {
        contents: `export { offeredProviders } from "@/lib/provider-sign-in";`,
        resolveDir: ROOT,
      },
      write: false,
      bundle: true,
      format: "cjs",
      external: [...LATE, "expo-web-browser"],
      alias: {
        "@": ROOT,
        // The package's own way to a native module, without the rest of it.
        "expo-modules-core": path.join(
          ROOT,
          "node_modules/expo-modules-core/src/requireNativeModule.ts",
        ),
      },
      plugins: [
        {
          name: "stubs",
          setup(builder) {
            const names = new RegExp(`^(${Object.keys(stubs).join("|")})$`);
            builder.onResolve({ filter: names }, (args) => ({
              path: args.path,
              namespace: "stub",
            }));
            builder.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
              contents: stubs[args.path],
            }));
          },
        },
      ],
      logLevel: "silent",
    });
    const offeredWith = (modules: Record<string, object>) => {
      const module = { exports: {} as { offeredProviders: () => string[] } };
      runInNewContext(outputFiles[0].text, { module, console, expo: { modules } });
      return [...module.exports.offeredProviders()];
    };
    expect(offeredWith({})).toEqual([]);
    expect(offeredWith({ ExpoAppleAuthentication: {} })).toEqual(["apple", "google"]);
  });
});
