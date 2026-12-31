import { spawn } from "child_process";
import * as fs from "fs";
import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import { tmpdir } from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const DATA = [
  "dictionary.db",
  "dictionary-mini.db",
  "dictionary-audio.db",
  "dictionary-strokes.db",
  "dictionary-extended.db",
  "dictionary-course.db",
];
const MANIFEST = "dict-manifest.json";

/**
 * Runs a copy of the script in a directory of its own. PATH holds a `gh` that puts the files
 * where a local server, the address of the app, hands them out, so nothing here can reach the
 * real release.
 */
describe("publish-dict.mjs", () => {
  let dir: string;
  let server: Server;
  /** What happens, in order. */
  let steps: string[];
  /** What the address answers for a file, in place of what was uploaded. */
  let answers: Record<string, () => { status: number; body: string } | undefined>;
  const at = (...parts: string[]) => path.join(dir, ...parts);

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(tmpdir(), "publish-dict-"));
    for (const sub of ["scripts", "assets", "bin", "published"]) fs.mkdirSync(at(sub));
    fs.copyFileSync(path.resolve(__dirname, "publish-dict.mjs"), at("scripts", "publish-dict.mjs"));
    steps = [];
    answers = {};
    server = createServer((request, response) => {
      const file = path.basename(request.url!);
      if (file === "uploaded") {
        steps.push(`upload ${decodeURIComponent(request.url!.split("/")[1])}`);
        return response.end();
      }
      const stored = at("published", file);
      const { status, body } = answers[file]?.() ?? {
        status: fs.existsSync(stored) ? 200 : 404,
        body: fs.existsSync(stored) ? fs.readFileSync(stored, "utf8") : "",
      };
      steps.push(`get ${file}`);
      response.writeHead(status).end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    gh("exit 0");
    settings(`EXPO_PUBLIC_DICT_MANIFEST_URL=${address()}/${MANIFEST}`);
    for (const file of DATA) {
      fs.writeFileSync(at("assets", file), `new ${file}`);
      fs.writeFileSync(at("published", file), `old ${file}`);
    }
    fs.writeFileSync(at("published", MANIFEST), "{}");
    manifest({});
  });
  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const address = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const settings = (text: string) => fs.writeFileSync(at(".env.production"), `A=b\n${text}\n`);

  /** `gh release upload v1 <files> --repo ... --clobber`, which ends as `end` says. */
  function gh(end: string) {
    const script = `#!/bin/sh
PATH=/usr/bin:/bin
[ "$1 $2 $3" = "release upload v1" ] || exit 9
echo "$@" >> "${at("gh.log")}"
for file in "$@"; do
  [ -f "$file" ] || continue
  cp "$file" "${at("published")}/"
  names="$names+$(basename "$file")"
done
echo "$names" >> "${at("uploads.log")}"
${end}
`;
    fs.writeFileSync(at("bin", "gh"), script, { mode: 0o755 });
  }

  const sizeOf = (file: string) => fs.statSync(at("assets", file)).size;
  function manifest(changes: object) {
    const part = (name: string, version: number) => ({
      version,
      sizeBytes: sizeOf(`dictionary-${name}.db`),
    });
    const whole = {
      version: 28,
      sizeBytes: sizeOf("dictionary.db"),
      miniSizeBytes: sizeOf("dictionary-mini.db"),
      audioVersion: 23,
      audioSizeBytes: sizeOf("dictionary-audio.db"),
      strokes: part("strokes", 4),
      extended: part("extended", 5),
      course: part("course", 1),
    };
    fs.writeFileSync(at("assets", MANIFEST), JSON.stringify({ ...whole, ...changes }));
  }

  async function publish() {
    // The pauses between two looks at the address take no time here.
    const hurry = "const real=setTimeout;globalThis.setTimeout=(f,_,...a)=>real(f,0,...a)";
    const child = spawn(
      process.execPath,
      [
        "--import",
        `data:text/javascript,${encodeURIComponent(hurry)}`,
        at("scripts/publish-dict.mjs"),
      ],
      { env: { NODE_ENV: "test", PATH: at("bin") } },
    );
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const status = await new Promise((resolve) => child.on("close", resolve));
    const log = at("uploads.log");
    const uploads = fs.existsSync(log)
      ? fs
          .readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map((line) => line.split("+").slice(1))
      : [];
    return { status, output, uploads };
  }

  it("uploads the data, compares each file at the app's address, and uploads the manifest last", async () => {
    let manifestThen: string | undefined;
    answers["dictionary-course.db"] = () => {
      manifestThen = fs.readFileSync(at("published", MANIFEST), "utf8");
      return undefined;
    };
    const { status, output, uploads } = await publish();
    expect(output).toContain("✅ Published");
    expect(status).toBe(0);
    expect(uploads).toEqual([DATA, [MANIFEST]]);
    expect(steps).toEqual([...DATA, MANIFEST].map((file) => `get ${file}`));
    expect(manifestThen).toBe("{}");
    for (const file of [...DATA, MANIFEST])
      expect(fs.readFileSync(at("published", file))).toEqual(fs.readFileSync(at("assets", file)));
    expect(fs.readFileSync(at("gh.log"), "utf8")).toContain(
      "--repo TraderSamwise/jiten-data --clobber",
    );
  });

  it("waits while the address still has the file from before", async () => {
    let left = 3;
    answers["dictionary-extended.db"] = () =>
      left-- > 0 ? { status: 200, body: "old dictionary-extended.db" } : undefined;
    const { status, uploads } = await publish();
    expect(status).toBe(0);
    expect(uploads.at(-1)).toEqual([MANIFEST]);
    expect(steps.filter((step) => step === "get dictionary-extended.db")).toHaveLength(4);
  });

  it.each([
    ["another file of the same size", { status: 200, body: "NEW dictionary-extended.db" }],
    ["a file cut short", { status: 200, body: "new dictionary-ext" }],
    ["none", { status: 404, body: "new dictionary-extended.db" }],
  ])("stops before the manifest if the address has %s", async (_, answer) => {
    answers["dictionary-extended.db"] = () => answer;
    const { status, output, uploads } = await publish();
    expect(status).toBe(1);
    expect(uploads).toEqual([DATA]);
    expect(output).toContain("dictionary-extended.db is not what was uploaded");
    expect(output).toContain("The manifest was not uploaded");
    expect(fs.readFileSync(at("published", MANIFEST), "utf8")).toBe("{}");
  });

  it("stops before the manifest if the upload fails, or the address does not answer", async () => {
    gh("exit 4");
    const failed = await publish();
    expect(failed).toMatchObject({ status: 1, uploads: [DATA] });
    expect(failed.output).toContain("gh ended with 4");
    expect(steps).toEqual([]);

    fs.rmSync(at("uploads.log"));
    gh("exit 0");
    settings(`EXPO_PUBLIC_DICT_MANIFEST_URL="http://127.0.0.1:1/${MANIFEST}"`);
    const silent = await publish();
    expect(silent).toMatchObject({ status: 1, uploads: [DATA] });
    expect(silent.output).toContain("no answer");
  });

  it("does not call it published while the address has the manifest from before", async () => {
    answers[MANIFEST] = () => ({ status: 200, body: "{}" });
    const { status, output } = await publish();
    expect(status).toBe(1);
    expect(output).toContain("dict-manifest.json is not what was uploaded");
    expect(output).not.toContain("Published");
  });

  const refuses = async (...messages: string[]) => {
    const { status, output, uploads } = await publish();
    expect({ status, uploads }).toEqual({ status: 1, uploads: [] });
    for (const message of [...messages, "Nothing was uploaded."]) expect(output).toContain(message);
    return output;
  };

  it("names the command that makes a missing course file, and none that rebuilds the rest", async () => {
    fs.rmSync(at("assets", "dictionary-course.db"));
    fs.rmSync(at("assets", "dictionary-audio.db"));
    const output = await refuses(
      "dictionary-course.db is missing. Make it: yarn build:course",
      "--pattern dictionary-audio.db",
    );
    expect(output).not.toContain("build:db");
  });

  it.each([
    [
      "the manifest yarn build:db writes",
      { extended: undefined, course: undefined },
      "extended, course",
    ],
    ["no base version", { version: undefined }, "base"],
    ["a section without a version", { strokes: { sizeBytes: 1 } }, "strokes"],
  ])("refuses %s", async (_, changes, names) => {
    manifest(changes);
    await refuses(`no version for: ${names}\n`);
  });

  it("takes audio without a version, which is the first there was", async () => {
    manifest({ audioVersion: undefined });
    expect((await publish()).status).toBe(0);
  });

  it("refuses a file that is not the one the manifest speaks of", async () => {
    manifest({ extended: { version: 5, sizeBytes: 7 } });
    await refuses("dictionary-extended.db has 26 bytes, and dict-manifest.json says 7.");
  });

  it("refuses a manifest that is cut short, and release settings without the address", async () => {
    fs.writeFileSync(at("assets", MANIFEST), '{"version": 28,');
    await refuses("dict-manifest.json cannot be read");
    manifest({});
    settings("");
    await refuses(".env.production does not name EXPO_PUBLIC_DICT_MANIFEST_URL");
  });
});
