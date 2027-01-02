/**
 * Crashes of native code, which iOS tells the app of at a later start (`modules/crash-reports`).
 * A report has numbers, versions and the stack. What is not one of these is not passed on.
 */
import { optionalNativeModule } from "./native-guard";
import { APP_VERSION } from "./version";

interface NativeModule {
  /** Of this start, for a crash in it. Unless `isWanted`, the next start does not listen. */
  noteStart: (running: string, isWanted: boolean) => void;
  /** What is kept, each as JSON, by a name. */
  readAsync: () => Promise<Record<string, string>>;
  forget: (name: string) => void;
}

/** An update can end it here, should it ever do harm. */
const IS_WANTED = true;

const MAX_FRAMES = 100;
/** Each binary of a stack is put at an address of its own, as only the place within it is known. */
const ROOM = 2 ** 32;

const EXCEPTIONS: Record<number, string> = {
  1: "EXC_BAD_ACCESS",
  2: "EXC_BAD_INSTRUCTION",
  3: "EXC_ARITHMETIC",
  5: "EXC_SOFTWARE",
  6: "EXC_BREAKPOINT",
  10: "EXC_CRASH",
  11: "EXC_RESOURCE",
  12: "EXC_GUARD",
};
const SIGNALS: Record<number, string> = {
  4: "SIGILL",
  5: "SIGTRAP",
  6: "SIGABRT",
  8: "SIGFPE",
  9: "SIGKILL",
  10: "SIGBUS",
  11: "SIGSEGV",
};

/** Sentry's words for a place in a binary, and for the binary. */
interface NativeFrame {
  instruction_addr: string;
  package?: string;
}
interface Image {
  type: "macho";
  debug_id: string;
  code_file?: string;
  image_addr: string;
}
export interface NativeCrash {
  release: string;
  /** The update, if it is known. */
  dist?: string;
  os: { name: "iOS"; version: string; build?: string };
  value: { type: string; value: string; stacktrace: { frames: NativeFrame[] } };
  images: Image[];
}

const isWhole = (value: unknown): value is number => Number.isSafeInteger(value);
const fits = (value: unknown, pattern: RegExp) =>
  typeof value === "string" && pattern.test(value) ? value : undefined;
const hex = (value: number) => `0x${value.toString(16)}`;

/** An object of Apple's JSON, with the thread that it is in. */
interface Part {
  thread?: Part;
  [key: string]: unknown;
}

/**
 * All objects in the order in which they begin. Not with `JSON.parse()`: each call lies within the
 * one that it made, and Hermes gives up after 512 levels, where a recursion is not yet half told.
 */
function partsOf(json: string): Part[] {
  const parts: Part[] = [];
  const open: Part[] = [];
  const TOKENS =
    /"(\w+)"\s*:\s*(?:"((?:[^"\\]|\\.)*)"|(-?\d+)|(true|false))|"(?:[^"\\]|\\.)*"|[{}]/g;
  for (const [token, key, text, number, truth] of json.matchAll(TOKENS)) {
    const part = open.at(-1);
    if (token === "{") {
      // The whole is the first, and the threads are right in it.
      const next: Part = { thread: open[1] };
      parts.push(next);
      open.push(next);
    } else if (token === "}") open.pop();
    else if (key && key !== "thread" && part)
      part[key] = text ?? (number ? Number(number) : truth === "true");
  }
  return parts;
}

/** Apple begins with the call that crashed, and Sentry ends with it. */
function stackOf(json: unknown) {
  const parts = typeof json === "string" ? partsOf(json) : [];
  const calls = parts.filter((part) => "offsetIntoBinaryTextSegment" in part);
  const thread = parts.find((part) => part.threadAttributed === true) ?? calls[0]?.thread;
  const images = new Map<string, Image>();
  const frames: NativeFrame[] = [];
  for (const call of calls) {
    if (call.thread !== thread) continue;
    if (frames.length === MAX_FRAMES) break;
    const offset = call.offsetIntoBinaryTextSegment;
    // Apple leaves the name of the app's own out at times.
    const name = fits(call.binaryName, /^[\w.+-]{1,80}$/);
    const id = fits(call.binaryUUID, /^[0-9A-Fa-f-]{32,36}$/);
    if (!isWhole(offset) || offset < 0 || offset >= ROOM || !(id ?? name)) continue;
    const key = id ?? name!;
    const image = images.get(key) ?? {
      type: "macho",
      debug_id: id ?? "",
      ...(name ? { code_file: name } : {}),
      image_addr: hex((images.size + 1) * ROOM),
    };
    images.set(key, image);
    frames.push({
      instruction_addr: hex(Number(image.image_addr) + offset),
      ...(name ? { package: name } : {}),
    });
  }
  return {
    frames: frames.reverse(),
    images: [...images.values()].filter((image) => image.debug_id),
  };
}

/** Null for what cannot be read. */
export function readCrash(json: string): NativeCrash | null {
  let report: Record<string, unknown>;
  try {
    report = JSON.parse(json);
  } catch {
    return null;
  }
  if (!report || typeof report !== "object") return null;
  const { exception, signal, ranBefore } = report;
  const build = fits(report.build, /^\d{1,9}$/);
  const app = fits(report.app, /^\d{1,4}(\.\d{1,4}){0,3}$/);
  if (!build || !app) return null;

  const { frames, images } = stackOf(report.stacks);
  // "iPhone OS 27.1 (24B82)", and with a quick security fix "27.1 (a) (24B771)".
  const system = /(\d{1,3}(?:\.\d{1,3}){0,2})(?: \([a-z]\))?(?: \((\w{3,12})\))?$/.exec(
    typeof report.system === "string" ? report.system : "",
  );
  const [ranBuild, update] = fits(ranBefore, /^\d{1,9}\.\d{1,9}$/)?.split(".") ?? [];
  const named = (value: unknown, names: Record<number, string>) =>
    isWhole(value) ? (names[value] ?? String(value)) : undefined;
  const reason = fits(report.reason, /^(0x[0-9a-f]{1,16}|\d{1,10})$/i)?.toLowerCase();
  const code = fits(report.code, /^-?\d{1,20}$/);
  const signalName = named(signal, SIGNALS);
  const parts = [
    named(exception, EXCEPTIONS),
    code && `code ${code}`,
    reason && `reason ${reason}`,
  ].filter(Boolean);
  return {
    release: `jiten@${app}+${build}`,
    // Of another build it says nothing of this one.
    ...(ranBuild === build ? { dist: update } : {}),
    os: { name: "iOS", version: system?.[1] ?? "", ...(system?.[2] ? { build: system[2] } : {}) },
    value: {
      type: signalName ?? "Crash",
      value: parts.join(", ") || "(not known)",
      stacktrace: { frames },
    },
    images,
  };
}

/** Each with a way to forget it once it is sent. None in a build without the module, as 27 and before. */
export async function readCrashes(): Promise<{ crash: NativeCrash; forget: () => void }[]> {
  const native = optionalNativeModule<NativeModule>("CrashReports");
  if (!native) return [];
  native.noteStart(`${APP_VERSION.buildNumber}.${APP_VERSION.otaVersion}`, IS_WANTED);
  const reports = Object.entries(await native.readAsync());
  return reports.flatMap(([name, report]) => {
    const forget = () => native.forget(name);
    try {
      const crash = readCrash(report);
      if (crash) return [{ crash, forget }];
    } catch {
      // Hermes gives up on some damaged texts.
    }
    forget();
    return [];
  });
}
