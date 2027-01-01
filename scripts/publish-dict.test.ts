import Database from "better-sqlite3";
import { spawn } from "child_process";
import * as fs from "fs";
import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import { tmpdir } from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DICT_BASE_VERSION, FIRST_AUDIO_VERSION } from "../db/dict-version";
import { isWholePack, packOf, recordingIn } from "../lib/audio-packs";
import { partsOf } from "../lib/file-parts";
import { audioPacks } from "./audio-packs.mjs";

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
  db.exec("CREATE TABLE word_audio (entry_id INTEGER, reading TEXT, audio BLOB)");
  const add = db.prepare("INSERT INTO word_audio VALUES (?, 'かな', ?)");
  for (let row = 0; row < rows; row++) add.run(1000 + 10 * row, Buffer.from(`${text} ${row}`));
  const file = db.serialize();
  db.close();
  return file;
}
const WORDS = 7;
const AUDIO = audioFile("new", WORDS);
const OTHER_AUDIO = audioFile("NEW", WORDS);
/** As it was before the course and the audio had a version. */
const BEFORE = { version: 23, strokes: { version: 3 }, extended: { version: 4 } };

/** Of the parts, so that the audio file has several and the others one. */
const PART = 5000;
const PACKS = 3;

/**
 * Runs a copy of the script in a directory of its own. PATH holds a `gh` and a `wrangler` that
 * put the files where a local server hands them out, in place of the address of the app and of
 * the website's host, so nothing here can reach the real ones.
 */
describe("publish-dict.mjs", () => {
  let dir: string;
  let server: Server;
  /** What happens, in order. */
  let steps: string[];
  /** What the address answers for a file, in place of what was uploaded. */
  let answers: Record<string, () => { status: number; body: string | Buffer } | undefined>;
  /** The same for the website's host, by the beginning of the file's name. */
  let websiteAnswers: typeof answers;
  /** Whether the website's host sends the headers first and the file a moment later. */
  let isSlow: boolean;
  let access: Record<string, string>;
  /** How the name of the website's host cannot be looked up, and how many requests fail for it. */
  let unknownName: { code: string; requests: number; of?: string } | null;
  const at = (...parts: string[]) => path.join(dir, ...parts);

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(tmpdir(), "publish-dict-"));
    for (const sub of ["scripts", "assets", "bin", "db", "published", "website"])
      fs.mkdirSync(at(sub));
    for (const file of ["scripts/publish-dict.mjs", "db/dict-version.ts"])
      fs.copyFileSync(path.resolve(__dirname, "..", file), at(file));
    fs.symlinkSync(path.resolve(__dirname, "../node_modules"), at("node_modules"));
    steps = [];
    answers = {};
    websiteAnswers = {};
    isSlow = false;
    unknownName = null;
    access = { JITEN_CLOUDFLARE_API_TOKEN: "secret", JITEN_CLOUDFLARE_ACCOUNT_ID: "jiten" };
    server = createServer((request, response) => {
      const file = path.basename(request.url!);
      if (request.url!.startsWith("/cloudflare/")) {
        const isKnown = request.headers.authorization === "Bearer secret";
        steps.push(`access ${request.url!.slice("/cloudflare".length)}`);
        return response.writeHead(isKnown ? 200 : 403).end();
      }
      if (request.url!.startsWith("/website/")) {
        steps.push(`website ${file.replace(/\.[0-9a-f]{16}/, "")}`);
        const stored = at(decodeURIComponent(request.url!).slice(1));
        const answer = Object.keys(websiteAnswers).find((name) => file.startsWith(name));
        const given = answer && websiteAnswers[answer]();
        if (given && given.status === 0) {
          if (!given.body) return request.socket.destroy();
          response.writeHead(200, { "content-length": given.body.length + 1 });
          return response.write(given.body, () => request.socket.destroy());
        }
        const { status, body } = given || {
          status: fs.existsSync(stored) ? 200 : 404,
          body: fs.existsSync(stored) ? fs.readFileSync(stored) : "",
        };
        const headers = fs.existsSync(at("website", "_headers"))
          ? { "access-control-allow-origin": "*" }
          : undefined;
        response.writeHead(status, headers);
        if (!isSlow) return response.end(body);
        response.flushHeaders();
        return setTimeout(() => response.end(body), 30);
      }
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
    const website = fs
      .readFileSync(path.resolve(__dirname, "website-files.mjs"), "utf8")
      .replace('"https://dict.jiten.tokyo"', `"${address()}/website"`)
      .replace("https://api.cloudflare.com/client/v4", `${address()}/cloudflare`)
      .replace("25 * 1024 * 1024", String(PART));
    fs.writeFileSync(at("scripts/website-files.mjs"), website);
    cutInto(PACKS);
    gh("exit 0");
    wrangler("exit 0");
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

  function cutInto(packs: number) {
    const source = fs.readFileSync(path.resolve(__dirname, "audio-packs.mjs"), "utf8");
    const changed = source.replace("PACKS = 1409", `PACKS = ${packs}`);
    fs.writeFileSync(at("scripts/audio-packs.mjs"), changed);
  }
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

  /** `wrangler deploy --config <file>`, which puts the whole directory in the place of the last. */
  function wrangler(end: string) {
    const script = `#!${process.execPath}
const fs = require("fs");
const [, , command, , config] = process.argv;
if (command === "--version") process.exit(0);
if (command !== "deploy") process.exit(9);
const { assets, ...settings } = JSON.parse(fs.readFileSync(config, "utf8"));
const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account } = process.env;
const { CLOUDFLARE_API_KEY: key, CF_API_KEY: oldKey, CLOUDFLARE_EMAIL: email } = process.env;
fs.writeFileSync(${JSON.stringify(at("wrangler.json"))}, JSON.stringify({
  settings, access: { token, account, key, oldKey, email }, folder: fs.readdirSync("."),
}));
(() => { ${end === "exit 0" ? "" : `process.${end.replace(" ", "(")})`} })();
fs.rmSync(${JSON.stringify(at("website"))}, { recursive: true, force: true });
fs.cpSync(assets.directory, ${JSON.stringify(at("website"))}, { recursive: true });
`;
    fs.writeFileSync(at("bin", "wrangler"), script, { mode: 0o755 });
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

  /** With `isShortOfMemory` whatever is let go is gone at once. */
  async function publish(isShortOfMemory = false) {
    // The pauses between two looks at the address take no time here.
    const hurry = "const real=setTimeout;globalThis.setTimeout=(f,_,...a)=>real(f,0,...a);";
    const noName = unknownName
      ? `import dns from "dns/promises"; import { syncBuiltinESMExports } from "module";
         const unknown = () => Object.assign(new Error("getaddrinfo ${unknownName.code}"), { code: "${unknownName.code}" });
         dns.lookup = async () => { throw unknown(); };
         syncBuiltinESMExports();
         let left = ${unknownName.requests};
         const ask = fetch;
         globalThis.fetch = async (url, options) => {
           if (url.includes("${unknownName.of ?? "/website/"}") && left-- > 0) throw new TypeError("fetch failed", { cause: unknown() });
           return ask(url, options);
         };`
      : "";
    const child = spawn(
      process.execPath,
      [
        "--expose-gc",
        "--import",
        `data:text/javascript,${encodeURIComponent(noName + hurry + (isShortOfMemory ? "setInterval(gc,1).unref();" : ""))}`,
        at("scripts/publish-dict.mjs"),
      ],
      { env: { NODE_ENV: "test", PATH: at("bin"), ...access } },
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
    const gets = (files: string[]) => files.map((file) => `get ${file}`);
    const onWebsite = [`website ${MANIFEST}`];
    expect(steps).toEqual([
      "access /accounts/jiten/workers/scripts",
      ...gets([MANIFEST, "dictionary-audio.db"]),
      ...onWebsite,
      ...gets(RAISED),
      ...DATA.flatMap((file) =>
        file === "dictionary-audio.db"
          ? [`website ${file}.0`, `website ${file}.1`]
          : [`website ${file}.0`],
      ),
      ...Array.from({ length: PACKS }, (_, i) => `website audio-packs-${PACKS}.${i}`),
      ...onWebsite,
      ...gets([MANIFEST]),
    ]);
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

  describe("for the website", () => {
    const onWebsite = () => JSON.parse(fs.readFileSync(at("website", MANIFEST), "utf8"));
    /** In the order of `DATA`. */
    const listed = (manifest: ReturnType<typeof onWebsite>): [string, number][] => [
      [manifest.url, manifest.sizeBytes],
      [manifest.miniUrl, manifest.miniSizeBytes],
      [manifest.audioUrl, manifest.audioSizeBytes],
      ...["strokes", "extended", "course"].map((name): [string, number] => [
        manifest[name].url,
        manifest[name].sizeBytes,
      ]),
    ];
    /** By the app's own reading of the address. */
    const join = ([url, sizeBytes]: [string, number]) =>
      Buffer.concat(
        partsOf(url, sizeBytes)!.map((part) => {
          const bytes = fs.readFileSync(at("website", "files", path.basename(part.url)));
          expect(bytes).toHaveLength(part.sizeBytes);
          return bytes;
        }),
      );

    it("puts every file there in parts, with a manifest that names them", async () => {
      expect((await publish()).status).toBe(0);
      const own = JSON.parse(fs.readFileSync(at("assets", MANIFEST), "utf8"));
      expect(onWebsite()).toMatchObject(own);
      expect(listed(onWebsite()).map(join)).toEqual(
        DATA.map((file) => fs.readFileSync(at("assets", file))),
      );
      expect(new Set(listed(onWebsite()).map(([url]) => url)).size).toBe(DATA.length);
      expect(fs.readFileSync(at("website", "_headers"), "utf8")).toBe(
        "/*\n  Access-Control-Allow-Origin: *\n",
      );
      expect(fs.readdirSync(at(".cache"))).toEqual([]);
      // The phones' manifest names no address, and so none in parts.
      expect(fs.readFileSync(at("published", MANIFEST), "utf8")).not.toContain("parts");
    });

    describe("the recordings in packs", () => {
      /** As the app plays a word: from the address of its pack. */
      const play = (manifest: ReturnType<typeof onWebsite>, word: number) => {
        const name = path.basename(packOf(manifest.audioPacks, word));
        const pack = new Uint8Array(fs.readFileSync(at("website", "files", name))).buffer;
        const recording = recordingIn(pack, word);
        return recording && Buffer.from(recording).toString();
      };
      const packs = () =>
        fs.readdirSync(at("website", "files")).filter((file) => file.startsWith("audio-packs"));

      it("have each word where the app looks for it, beside the whole file", async () => {
        expect((await publish()).status).toBe(0);
        for (let i = 0; i < WORDS; i++) expect(play(onWebsite(), 1000 + 10 * i)).toBe(`new ${i}`);
        expect(play(onWebsite(), 1003)).toBeNull();
        expect(packs()).toHaveLength(PACKS);
        expect(join([onWebsite().audioUrl, AUDIO.length])).toEqual(AUDIO);
        // Phones have the whole file.
        expect(fs.readFileSync(at("published", MANIFEST), "utf8")).not.toContain("audioPacks");
      });

      it("come to a website that has every other file, without another version", async () => {
        expect((await publish()).status).toBe(0);
        const { audioPacks, ...others } = onWebsite();
        fs.writeFileSync(at("website", MANIFEST), JSON.stringify(others, null, 2));
        for (const pack of packs()) fs.rmSync(at("website", "files", pack));
        fs.rmSync(at("uploads.log"));
        expect(await publish()).toMatchObject({ status: 0, uploads: [] });
        expect(onWebsite()).toEqual({ ...others, audioPacks });
        expect(play(onWebsite(), 1000)).toBe("new 0");
      });

      it("have another address once a recording has changed, and stay at the old one too", async () => {
        expect((await publish()).status).toBe(0);
        const before = onWebsite();
        fs.writeFileSync(at("assets", "dictionary-audio.db"), OTHER_AUDIO);
        manifest({ audioVersion: 29 });
        expect((await publish()).status).toBe(0);
        expect(play(before, 1010)).toBe("new 1");
        expect(play(onWebsite(), 1010)).toBe("NEW 1");
        expect(packs()).toHaveLength(2 * PACKS);
      });

      it("are all kept, though a request for them fails now and then", async () => {
        cutInto(40);
        expect((await publish()).status).toBe(0);
        const before = packs();
        fs.writeFileSync(at("assets", "dictionary-audio.db"), OTHER_AUDIO);
        manifest({ audioVersion: 29 });
        const failures: Record<number, { status: number; body: string }> = {
          5: { status: 0, body: "" },
          10: { status: 404, body: "" },
        };
        let request = 0;
        websiteAnswers["audio-packs"] = () => failures[request++];
        expect((await publish()).status).toBe(0);
        expect(packs()).toHaveLength(80);
        expect(packs()).toEqual(expect.arrayContaining(before));
      });

      it("are read whole though they wait for their turn", async () => {
        cutInto(40);
        isSlow = true;
        const { status, output } = await publish(true);
        expect({ status, output }).toMatchObject({ status: 0 });
        expect(output).not.toContain("(1/36)");
      });

      it("have the first of two readings, as phones play it, and none in an empty pack", () => {
        const db = new Database(at("two.db"));
        db.exec(`CREATE TABLE word_audio (entry_id INTEGER, reading TEXT, audio BLOB);
          INSERT INTO word_audio VALUES (4, 'わ', CAST('first' AS BLOB)), (4, 'あ', CAST('second' AS BLOB))`);
        db.close();
        const [empty, pack] = [...audioPacks(at("two.db"), 3)].map(
          (bytes) => new Uint8Array(bytes).buffer,
        );
        expect(Buffer.from(recordingIn(pack, 4)!).toString()).toBe("first");
        expect([recordingIn(empty, 4), isWholePack(empty), isWholePack(pack)]).toEqual([
          null,
          true,
          true,
        ]);
      });

      it("are read back, many at once, and mended if one is not there", async () => {
        cutInto(40);
        let left = 1;
        websiteAnswers["audio-packs"] = () => (left-- > 0 ? { status: 404, body: "" } : undefined);
        const { status, output } = await publish();
        expect({ status, count: packs().length }).toEqual({ status: 0, count: 40 });
        expect(output).toContain("(1/36) audio-packs-40: the answer is 404");
        fs.rmSync(at("website", "files", packs()[30]));
        websiteAnswers["audio-packs"] = () => undefined;
        expect((await publish()).status).toBe(0);
        expect(packs()).toHaveLength(40);
        websiteAnswers["audio-packs"] = () => ({ status: 200, body: "x" });
        const wrong = await publish();
        expect(wrong.status).toBe(1);
        expect(wrong.output).toMatch(/audio-packs-40\.\S+\.0 and 39 more is not what was uploaded/);
      });
    });

    it("deploys files alone, to its own address, with no access but its own", async () => {
      Object.assign(access, {
        ...{ CLOUDFLARE_API_TOKEN: "other", CLOUDFLARE_API_KEY: "other", CF_API_KEY: "other" },
        ...{ CLOUDFLARE_EMAIL: "other", CLOUDFLARE_ACCOUNT_ID: "other" },
      });
      const { status, output } = await publish();
      expect(status).toBe(0);
      expect(output).not.toContain("secret");
      const run = JSON.parse(fs.readFileSync(at("wrangler.json"), "utf8"));
      expect(run.access).toEqual({ token: "secret", account: "jiten" });
      // Wrangler takes settings, and keys, from files where it runs.
      expect(run.folder.sort()).toEqual(["files", "wrangler.json"]);
      expect(run.settings).toEqual({
        name: "jiten-dict-files",
        account_id: "jiten",
        compatibility_date: expect.any(String),
        routes: [{ pattern: new URL(address()).host, custom_domain: true }],
        workers_dev: false,
        preview_urls: false,
        send_metrics: false,
      });
    });

    it("keeps the files of the version before, and not those of the one before that", async () => {
      const names = () => new Set(fs.readdirSync(at("website", "files")));
      const next = async (version: number) => {
        fs.writeFileSync(at("assets", "dictionary-extended.db"), `v${version}`.padEnd(PART + 9));
        manifest({ extended: { version, sizeBytes: PART + 9 } });
        expect((await publish()).status).toBe(0);
        return listed(onWebsite())[4][0].split("#")[0].split("/").at(-1);
      };
      const [first, second, third] = [await next(5), await next(6), await next(7)];
      expect(names().has(`${first}.0`)).toBe(false);
      for (const name of [second, third])
        expect([names().has(`${name}.0`), names().has(`${name}.1`)]).toEqual([true, true]);
      expect(names().size).toBe(DATA.length + 1 + 1 + 2 + PACKS);
    });

    it("keeps every part of a file, also if a request fails and one says that there is none", async () => {
      const next = async (version: number) => {
        fs.writeFileSync(at("assets", "dictionary-extended.db"), `v${version}`.padEnd(PART + 9));
        manifest({ extended: { version, sizeBytes: PART + 9 } });
        expect((await publish()).status).toBe(0);
        return fs.readdirSync(at("website", "files")).filter((file) => file.includes("extended"));
      };
      const before = await next(5);
      expect(before).toHaveLength(2);
      const failures: Record<number, { status: number; body: string }> = {
        0: { status: 0, body: "" },
        2: { status: 404, body: "" },
        // Of the part after the last one, of which the host says twice that there is none.
        6: { status: 503, body: "" },
      };
      let request = 0;
      websiteAnswers["dictionary-extended"] = () => failures[request++];
      const after = await next(6);
      expect(after).toHaveLength(4);
      expect(after).toEqual(expect.arrayContaining(before));
    });

    describe("after a run that ended when the website had the new version", () => {
      const extended = (text: string, version: number) => {
        fs.writeFileSync(at("assets", "dictionary-extended.db"), text);
        manifest({ extended: { version, sizeBytes: text.length } });
      };
      const failReading = async () => {
        websiteAnswers["dictionary-course"] = () => ({ status: 503, body: "" });
        expect((await publish()).status).toBe(1);
        websiteAnswers = {};
      };
      beforeEach(async () => {
        extended("five", 5);
        expect((await publish()).status).toBe(0);
        extended("seven", 7);
        await failReading();
        fs.rmSync(at("uploads.log"));
      });

      it("refuses another file with that version, and a lower one", async () => {
        extended("SEVEN", 7);
        await refuses(
          "dictionary-extended.db is not the published one, though both are v7",
          "Give it a version above v7",
        );
        extended("six", 6);
        await refuses("dictionary-extended.db is v6, and v7 is published. No app goes back.");
        extended("eight", 8);
        expect((await publish()).status).toBe(0);
      });

      it("keeps the files of the one before beside those when a newer version comes", async () => {
        const there = () =>
          fs
            .readdirSync(at("website", "files"))
            .filter((file) => file.startsWith("dictionary-extended"))
            .map((file) => fs.readFileSync(at("website", "files", file), "utf8"))
            .sort();
        extended("eight", 8);
        // The list of what the last run kept cannot be had at once.
        let request = 0;
        websiteAnswers["kept.json"] = () => (request++ ? undefined : { status: 503, body: "" });
        expect((await publish()).status).toBe(0);
        expect(there()).toEqual(["eight", "five", "seven"]);
        extended("nine", 9);
        expect((await publish()).status).toBe(0);
        expect(there()).toEqual(["eight", "nine"]);
      });

      it("refuses audio with a number that pages have stored with the dictionary", async () => {
        manifest({ version: 30, extended: { version: 7, sizeBytes: 5 } });
        await failReading();
        fs.rmSync(at("uploads.log"));
        fs.writeFileSync(at("assets", "dictionary-audio.db"), OTHER_AUDIO);
        const audio = (audioVersion: number) =>
          manifest({ version: 30, audioVersion, extended: { version: 7, sizeBytes: 5 } });
        audio(30);
        await refuses("dictionary-audio.db is v30, and some apps have it as v30.");
        audio(31);
        expect((await publish()).status).toBe(0);
      });

      it("still has the files of the one before when that version is put there again", async () => {
        const there = () =>
          fs
            .readdirSync(at("website", "files"))
            .filter((file) => file.startsWith("dictionary-extended"))
            .map((file) => fs.readFileSync(at("website", "files", file), "utf8"))
            .sort();
        expect(there()).toEqual(["five", "seven"]);
        await failReading();
        expect(there()).toEqual(["five", "seven"]);
        expect((await publish()).status).toBe(0);
        expect(there()).toEqual(["five", "seven"]);
      });
    });

    it.each([
      ["its manifest", MANIFEST, 0, "", "does not answer"],
      ["a file to keep", "dictionary-extended", 503, "", "answers with 503"],
      ["a file to keep whole", "dictionary-extended", 0, "new dict", "broke off"],
    ])("stops if it cannot have %s", async (_, name, status, body, message) => {
      await publish();
      const before = fs.readdirSync(at("website", "files"));
      const uploads = fs.readFileSync(at("uploads.log"), "utf8");
      fs.writeFileSync(at("assets", "dictionary-extended.db"), "next");
      manifest({ extended: { version: 6, sizeBytes: 4 } });
      websiteAnswers[name] = () => ({ status, body });
      const stopped = await publish();
      expect(stopped.status).toBe(1);
      expect(stopped.output).toContain(message);
      expect(fs.readdirSync(at("website", "files"))).toEqual(before);
      if (name === MANIFEST) expect(fs.readFileSync(at("uploads.log"), "utf8")).toBe(uploads);
    });

    it("waits until a new name is known, and takes no other failure to look it up for one", async () => {
      unknownName = { code: "EAI_AGAIN", requests: 0 };
      await refuses("127.0.0.1 cannot be looked up (EAI_AGAIN).");
      unknownName = { code: "ENOTFOUND", requests: 100 };
      const { status, output } = await publish();
      expect(status).toBe(0);
      expect(output.match(/The name is new/g)).toHaveLength(1);
      expect(fs.readFileSync(at("website", "kept.json"), "utf8")).toBe("[]");
    });

    it("waits no longer than usual for a name that is known, and says what is wrong", async () => {
      expect((await publish()).status).toBe(0);
      fs.rmSync(at("uploads.log"));
      const next = (version: number) =>
        manifest({ extended: { version, sizeBytes: sizeOf("dictionary-extended.db") } });
      next(6);
      unknownName = { code: "ENOTFOUND", requests: 1000, of: `${address()}/dictionary-course.db` };
      await refuses("dictionary-course.db: no answer (getaddrinfo ENOTFOUND).");
      unknownName.of = `${address()}/dictionary-extended.db`;
      const { status, output } = await publish();
      expect(status).toBe(1);
      expect(output).toContain("(35/36) dictionary-extended.db: no answer (getaddrinfo ENOTFOUND)");
      expect(output).not.toContain("The name is new");
    });

    it("goes there alone if GitHub has every file", async () => {
      await publish();
      fs.rmSync(at("website"), { recursive: true });
      fs.rmSync(at("uploads.log"));
      wrangler("exit 3");
      const failed = await publish();
      expect(failed).toMatchObject({ status: 1, uploads: [] });
      expect(failed.output).toContain("Phones have theirs.");
      wrangler("exit 0");
      expect(await publish()).toMatchObject({ status: 0, uploads: [] });
      expect(join(listed(onWebsite())[2])).toEqual(AUDIO);
      expect((await publish()).output).toContain("Every file is published already.");
    });

    it.each([
      ["another part of the same size", () => ({ status: 200, body: "x".repeat(PART) })],
      ["a part cut short", () => ({ status: 200, body: AUDIO.subarray(0, PART - 1) })],
      ["no such part", () => ({ status: 404, body: "" })],
    ])("keeps the manifest from phones if the host has %s, and mends it", async (_, answer) => {
      websiteAnswers["dictionary-audio"] = answer;
      const { status, output, uploads } = await publish();
      expect({ status, uploads }).toEqual({ status: 1, uploads: [RAISED] });
      expect(output).toMatch(/dictionary-audio\.\S+\.0 \+ .* is not what was uploaded/);
      expect(output).toContain("Phones do not take the new one yet.");
      websiteAnswers = {};
      expect(await publish()).toMatchObject({ status: 0, uploads: [RAISED, RAISED, [MANIFEST]] });
    });

    it("asks again before it takes a file for missing", async () => {
      await publish();
      const before = fs.readdirSync(at("website", "files"));
      fs.rmSync(at("wrangler.json"));
      const failures = [
        { status: 503, body: "" },
        { status: 0, body: AUDIO.subarray(0, 10) },
      ];
      websiteAnswers["dictionary-audio"] = () => failures.shift();
      expect((await publish()).output).toContain("Every file is published already.");
      expect(failures).toEqual([]);
      expect(fs.existsSync(at("wrangler.json"))).toBe(false);
      expect(fs.readdirSync(at("website", "files"))).toEqual(before);
    });

    it("looks at the files there too, and not at the manifest alone", async () => {
      await publish();
      const [part] = fs.readdirSync(at("website", "files")).filter((f) => f.includes("strokes"));
      fs.rmSync(at("website", "files", part));
      const { status, output } = await publish();
      expect(status).toBe(0);
      expect(output).toContain(
        `  Not on the website as it is here: dictionary-strokes.db (${address()}/website/files/${part}: the answer is 404)`,
      );
      expect(fs.existsSync(at("website", "files", part))).toBe(true);
    });

    it("does not take an answer that a page could not read", async () => {
      const script = at("scripts", "website-files.mjs");
      const source = fs.readFileSync(script, "utf8");
      fs.writeFileSync(script, source.replace('path.join(dir, "_headers")', "`${dir}/x`"));
      const { status, output } = await publish();
      expect(status).toBe(1);
      expect(output).toContain("a page could not read it");
    });

    it("keeps the manifest from phones if wrangler fails", async () => {
      wrangler("exit 3");
      const { status, output, uploads } = await publish();
      expect({ status, uploads }).toEqual({ status: 1, uploads: [RAISED] });
      expect(output).toContain("wrangler ended with 3");
      expect(fs.readdirSync(at(".cache"))).toEqual([]);
    });

    it("begins nothing without access, or if the host does not say what it has", async () => {
      access = { CLOUDFLARE_API_TOKEN: "of another account" };
      await refuses("needs JITEN_CLOUDFLARE_API_TOKEN and JITEN_CLOUDFLARE_ACCOUNT_ID");
      access = { JITEN_CLOUDFLARE_API_TOKEN: "expired", JITEN_CLOUDFLARE_ACCOUNT_ID: "jiten" };
      await refuses("/accounts/jiten/workers/scripts answers with 403.");
      access = { JITEN_CLOUDFLARE_API_TOKEN: "secret", JITEN_CLOUDFLARE_ACCOUNT_ID: "jiten" };
      websiteAnswers[MANIFEST] = () => ({ status: 503, body: "" });
      await refuses("/website/dict-manifest.json answers with 503.");
      websiteAnswers[MANIFEST] = () => ({ status: 200, body: "<html>" });
      await refuses("/website/dict-manifest.json is not a manifest.");
      fs.rmSync(at("bin", "wrangler"));
      await refuses("needs wrangler");
    });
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
