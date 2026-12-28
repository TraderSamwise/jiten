import path from "path";

import { Ignore } from "eas-cli/build/vcs/local";
import { describe, expect, it } from "vitest";

// EAS CLI's own reading of .easignore, asked about names only: no settings file is opened.
describe("files a cloud build uploads", () => {
  it("leaves local server settings behind and takes the release settings", async () => {
    const rules = await Ignore.createForCopyingAsync(path.resolve(__dirname, ".."));

    expect(rules.ignores(".env")).toBe(true);
    expect(rules.ignores(".env.local")).toBe(true);
    expect(rules.ignores(".env.production")).toBe(false);
  });
});
