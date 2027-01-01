import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  test: {
    include: ["**/*.test.{ts,tsx}"],
    // Some tests load the whole app afresh, which a busy machine takes long over. Set here
    // rather than in the test, where it would override the command line.
    testTimeout: 60_000,
    // A limit, which each process only reaches for if it needs it. With Node's own of 2 GB the
    // longest files of the reader end their process, and the run fails without a failed test.
    execArgv: ["--max-old-space-size=4096"],
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "json-summary"],
      reportsDirectory: "coverage",
      thresholds: {
        statements: 10,
        branches: 8,
        functions: 8,
        lines: 10,
      },
      include: [
        "app/**/*.{ts,tsx}",
        "components/**/*.{ts,tsx}",
        "db/**/*.{ts,tsx}",
        "lib/**/*.{ts,tsx}",
        "packages/**/*.{ts,tsx}",
      ],
      exclude: [
        "**/*.test.{ts,tsx}",
        "**/*.d.ts",
        "coverage/**",
        "scripts/**",
        "test/**",
        "packages/reader-webview/build.ts",
        "packages/reader-webview/bundle.ts",
        "lib/share-extension/**",
      ],
    },
  },
  resolve: {
    alias: {
      // More specific than the "@/" prefix below, so these must come first. They are
      // platform-specific (.native / .web) — resolve to web for tests.
      "@/db/user-provider": path.resolve(__dirname, "db/user-provider.web.tsx"),
      "@/lib/audio-player": path.resolve(__dirname, "lib/audio-player.web.ts"),
      "@/lib/announce": path.resolve(__dirname, "test/__mocks__/announce.ts"),
      "@/lib/confirm": path.resolve(__dirname, "lib/confirm.web.ts"),
      "@/lib/file-transfer": path.resolve(__dirname, "lib/file-transfer.web.ts"),
      "@/lib/apply-theme": path.resolve(__dirname, "lib/apply-theme.web.ts"),
      "@/": path.resolve(__dirname, "") + "/",
      "@tradersamwise/jiten-reader-react-native/reader-view": path.resolve(
        __dirname,
        "packages/japanese-reader/src/reader-view.web.tsx",
      ),
      "@tradersamwise/jiten-reader-react-native": path.resolve(
        __dirname,
        "packages/japanese-reader/src/index.ts",
      ),
      "@tradersamwise/jiten-reader-react-native/furigana-types": path.resolve(
        __dirname,
        "packages/japanese-reader/src/furigana-types.ts",
      ),
      "@tradersamwise/jiten-reader-react-native/":
        path.resolve(__dirname, "packages/japanese-reader/src") + "/",
      "@tradersamwise/jiten-reader-core": path.resolve(
        __dirname,
        "packages/japanese-reader-core/src/index.ts",
      ),
      "@tradersamwise/jiten-reader-core/":
        path.resolve(__dirname, "packages/japanese-reader-core/src") + "/",
      "@tradersamwise/jiten-reader-webview/":
        path.resolve(__dirname, "packages/reader-webview") + "/",
      "react-native": path.resolve(__dirname, "test/__mocks__/react-native.ts"),
      "@react-native-async-storage/async-storage": path.resolve(
        __dirname,
        "test/__mocks__/async-storage.ts",
      ),
      "@/lib/env": path.resolve(__dirname, "test/__mocks__/env.ts"),
      // Its build holds JSX in a .js file, which is read even by a test that mocks it.
      "expo-linear-gradient": path.resolve(__dirname, "test/__mocks__/expo-linear-gradient.ts"),
      // user-provider has platform-specific files (.native.tsx / .web.tsx) — use web for tests
      "./user-provider": path.resolve(__dirname, "db/user-provider.web.tsx"),
    },
  },
});
