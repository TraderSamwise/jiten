/**
 * This code goes over the air to builds from before Apple's sheet, where a package that asks for
 * its native half as it loads can take the app down with it.
 */
import fs from "fs";
import path from "path";
import { runInNewContext } from "vm";
import { build, type Metafile } from "esbuild";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..");
const APPLE = "expo-apple-authentication";

/** The only other code that knows of Apple's package. */
const CLERK = "@clerk/clerk-expo";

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
  it("does not load the package that it has nothing for", async () => {
    const { metafile } = await build({
      absWorkingDir: ROOT,
      entryPoints: pages,
      outdir: "unused",
      write: false,
      metafile: true,
      bundle: true,
      format: "esm",
      plugins: [
        {
          name: "packages",
          setup(builder) {
            builder.onResolve({ filter: /^[^./]/ }, (args) => {
              const isOurs = args.kind === "entry-point" || /^@\//.test(args.path);
              return isOurs || args.path === CLERK ? undefined : { external: true };
            });
          },
        },
      ],
      alias: { "@": ROOT },
      resolveExtensions: ["ios", "native", ""].flatMap((platform) =>
        ["tsx", "ts", "js"].map((type) => `.${platform && platform + "."}${type}`),
      ),
      loader: { ".png": "empty", ".ttf": "empty", ".html": "text", ".css": "empty" },
      logLevel: "silent",
    });
    const loaded = loadedAtOnce(metafile, pages);
    expect(loaded).toContain("lib/provider-sign-in.ts");
    expect(loaded).toContain("components/auth/ProviderButtons.tsx");
    expect([...loaded].filter((file) => file.includes(`${CLERK}/dist/hooks/`))).not.toEqual([]);
    expect(loaded).not.toContain(APPLE);
    expect(loaded).not.toContain("components/auth/NativeAppleButton.tsx");
    // Both ask for it later, so it is not that it was not found.
    const asking = Object.entries(metafile.inputs).filter(([, file]) =>
      file.imports.some((i) => i.path === APPLE),
    );
    expect(asking.some(([file]) => file.includes(CLERK))).toBe(true);
    expect(asking.map(([file]) => file)).toContain("lib/provider-sign-in.ts");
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
        contents: `export * from "@/lib/provider-sign-in";`,
        resolveDir: ROOT,
      },
      write: false,
      bundle: true,
      format: "cjs",
      // So that an import() is a call of `require`, which can be seen.
      supported: { "dynamic-import": false },
      external: [APPLE, "expo-crypto", "expo-web-browser"],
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
    const loaded: string[] = [];
    const require = (name: string) => {
      loaded.push(name);
      return {};
    };
    const offeredWith = async (modules: Record<string, object>) => {
      const module = { exports: {} as { offeredProviders: () => string[] } };
      runInNewContext(outputFiles[0].text, { module, require, console, expo: { modules } });
      const offered = [...module.exports.offeredProviders()];
      await new Promise((resolve) => setTimeout(resolve));
      return offered;
    };
    expect(await offeredWith({})).toEqual([]);
    expect(await offeredWith({ ExpoAppleAuthentication: {} })).toEqual(["apple", "google"]);
    expect(outputFiles[0].text).toContain(`require("${APPLE}")`);
    expect(loaded).not.toContain(APPLE);
  });
});
