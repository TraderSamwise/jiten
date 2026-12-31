import Database from "better-sqlite3";
import { spawn } from "child_process";
import * as fs from "fs";
import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import { tmpdir } from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DICT_BASE_VERSION, FIRST_AUDIO_VERSION } from "../db/dict-version";

const DATA = [
  "dictionary.db",
  "dictionary-mini.db",
  "dictionary-audio.db",
  "dictionary-strokes.db",
  "dictionary-extended.db",
  "dictionary-course.db",
];
const MANIFEST = "dict-manifest.json";
/** All of them but the audio, which stays as it is. */
const RAISED = DATA.filter((file) => file !== "dictionary-audio.db");
/** An audio file, told from another of the same size by its text. */
function audioFile(text: string, rows = 1): Buffer {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE word_audio (audio TEXT)");
  for (let row = 0; row < rows; row++) db.prepare("INSERT INTO word_audio VALUES (?)").run(text);
  const file = db.serialize();
  db.close();
  return file;
}
const AUDIO = audioFile("new");
const OTHER_AUDIO = audioFile("NEW");
/** As it was before the course and the audio had a version. */
const BEFORE = { version: 23, strokes: { version: 3 }, extended: { version: 4 } };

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
  let answers: Record<string, () => { status: number; body: string | Buffer } | undefined>;
  const at = (...parts: string[]) => path.join(dir, ...parts);

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(tmpdir(), "publish-dict-"));
    for (const sub of ["scripts", "assets", "bin", "db", "published"]) fs.mkdirSync(at(sub));
    for (const file of ["scripts/publish-dict.mjs", "db/dict-version.ts"])
      fs.copyFileSync(path.resolve(__dirname, "..", file), at(file));
    fs.symlinkSync(path.resolve(__dirname, "../node_modules"), at("node_modules"));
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
        body: fs.existsSync(stored) ? fs.readFileSync(stored) : "",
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
    for (const place of ["assets", "published"])
      fs.writeFileSync(at(place, "dictionary-audio.db"), AUDIO);
    fs.rmSync(at("published", "dictionary-course.db"));
    fs.writeFileSync(at("published", MANIFEST), JSON.stringify(BEFORE));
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

  it("uploads what has a new version, compares each file at the app's address, and uploads the manifest last", async () => {
    let manifestThen: string | undefined;
    answers["dictionary-course.db"] = () => {
      manifestThen = fs.readFileSync(at("published", MANIFEST), "utf8");
      return undefined;
    };
    const { status, output, uploads } = await publish();
    expect(output).toContain("✅ Published");
    expect(status).toBe(0);
    expect(uploads).toEqual([RAISED, [MANIFEST]]);
    const looks = [MANIFEST, "dictionary-audio.db", ...RAISED, MANIFEST];
    expect(steps).toEqual(looks.map((file) => `get ${file}`));
    expect(manifestThen).toBe(JSON.stringify(BEFORE));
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
    expect(uploads).toEqual([RAISED]);
    expect(output).toContain("dictionary-extended.db is not what was uploaded");
    expect(output).toContain("The manifest was not uploaded");
    expect(fs.readFileSync(at("published", MANIFEST), "utf8")).toBe(JSON.stringify(BEFORE));
  });

  it("stops before the manifest if the upload fails, and goes on where it stopped", async () => {
    gh("exit 4");
    const failed = await publish();
    expect(failed).toMatchObject({ status: 1, uploads: [RAISED] });
    expect(failed.output).toContain("gh ended with 4");
    gh("exit 0");
    expect((await publish()).status).toBe(0);
    const again = await publish();
    expect(again.status).toBe(1);
    expect(again.output).toContain("Every file is published already.");
  });

  it("puts back what an upload that broke off has taken away", async () => {
    fs.rmSync(at("published", "dictionary-audio.db"));
    const { status, uploads } = await publish();
    expect({ status, uploads }).toEqual({ status: 0, uploads: [DATA, [MANIFEST]] });
    fs.rmSync(at("published", MANIFEST));
    fs.rmSync(at("uploads.log"));
    expect(await publish()).toMatchObject({ status: 0, uploads: [RAISED, [MANIFEST]] });
  });

  it("does not call it published while the address has the manifest from before", async () => {
    answers[MANIFEST] = () => ({ status: 200, body: JSON.stringify(BEFORE) });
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

  it("refuses a dictionary older than the app needs, as yarn build:db alone makes it", async () => {
    manifest({ version: DICT_BASE_VERSION - 1 });
    // Without a manifest there it is not the published version that stops it.
    fs.rmSync(at("published", MANIFEST));
    await refuses(
      `The dictionary is v${DICT_BASE_VERSION - 1}, and the app needs v${DICT_BASE_VERSION}.`,
    );
    manifest({ version: DICT_BASE_VERSION });
    expect((await publish()).status).toBe(0);
  });

  it.each([
    ["without audio", audioFile("", 0), "has no audio in it"],
    ["that is no database", Buffer.from("Not Found"), "cannot be read"],
  ])("refuses an audio file %s", async (_, file, message) => {
    fs.writeFileSync(at("assets", "dictionary-audio.db"), file);
    manifest({ audioVersion: 29 });
    await refuses(`dictionary-audio.db ${message}`, "Take the published one:");
    expect(steps).toEqual([]);
  });

  it("takes audio without a version for the first there was", async () => {
    manifest({ audioVersion: undefined });
    const source = fs.readFileSync(path.resolve(__dirname, "publish-dict.mjs"), "utf8");
    expect(source).toContain(`const FIRST_AUDIO_VERSION = ${FIRST_AUDIO_VERSION};`);
    expect(await publish()).toMatchObject({ status: 0, uploads: [RAISED, [MANIFEST]] });
  });

  it("refuses a file that changed and kept its version, or went back to one", async () => {
    fs.writeFileSync(at("assets", "dictionary-audio.db"), OTHER_AUDIO);
    await refuses(
      "dictionary-audio.db is not the published one, though both are v23",
      "Give it a version above v23",
    );
    manifest({ extended: { version: 3, sizeBytes: sizeOf("dictionary-extended.db") } });
    fs.writeFileSync(at("assets", "dictionary-audio.db"), AUDIO);
    await refuses("dictionary-extended.db is v3, and v4 is published");
  });

  it("refuses new audio with a number that apps have stored for the one before", async () => {
    // They stored the dictionary's version with it.
    fs.writeFileSync(at("published", MANIFEST), JSON.stringify({ ...BEFORE, version: 28 }));
    for (const file of ["dictionary.db", "dictionary-mini.db"])
      fs.copyFileSync(at("assets", file), at("published", file));
    fs.writeFileSync(at("assets", "dictionary-audio.db"), OTHER_AUDIO);
    await refuses("Give it a version above v28");
    manifest({ audioVersion: 24 });
    await refuses("dictionary-audio.db is v24, and some apps have it as v28.");
    manifest({ audioVersion: 29 });
    expect((await publish()).status).toBe(0);
  });

  it("refuses to begin if the address does not say what is published", async () => {
    answers[MANIFEST] = () => ({ status: 200, body: "<html>" });
    await refuses("is not a manifest");
    answers[MANIFEST] = () => ({ status: 503, body: "" });
    await refuses("answers with 503");
    settings(`EXPO_PUBLIC_DICT_MANIFEST_URL="http://127.0.0.1:1/${MANIFEST}"`);
    await refuses("does not answer");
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
