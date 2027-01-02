/**
 * Crashes of native code, which iOS tells the app of at a later start (`modules/crash-reports`).
 * A report has numbers, versions and the stack. What is not one of these is not passed on.
 */
import { optionalNativeModule } from "./native-guard";
import { APP_VERSION } from "./version";

interface NativeModule {
  /** Of this start, for a crash in it. Unless `isWanted`, the next start does not listen. */
  noteStart: (running: string, isWanted: boolean) => void;
  /** What was kept since the last time, each as JSON. */
  takeAsync: () => Promise<string[]>;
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

interface Binary {
  binaryName?: unknown;
  binaryUUID?: unknown;
  offsetIntoBinaryTextSegment?: unknown;
  subFrames?: unknown;
}
const isWhole = (value: unknown): value is number => Number.isSafeInteger(value);
const fits = (value: unknown, pattern: RegExp) =>
  typeof value === "string" && pattern.test(value) ? value : undefined;
const hex = (value: number) => `0x${value.toString(16)}`;
const first = (list: unknown) => (Array.isArray(list) ? list[0] : undefined);

/** From the outermost call to the one that crashed, as Apple and Sentry both have it. */
function stackOf(stacks: unknown) {
  const { callStacks } = (stacks ?? {}) as { callStacks?: unknown };
  const threads = (Array.isArray(callStacks) ? callStacks : []) as {
    threadAttributed?: unknown;
    callStackRootFrames?: unknown;
  }[];
  const crashed = threads.find((thread) => thread?.threadAttributed === true) ?? threads[0];
  const images = new Map<string, Image>();
  const frames: NativeFrame[] = [];
  let next = first(crashed?.callStackRootFrames) as Binary | undefined;
  for (; next && typeof next === "object"; next = first(next.subFrames) as Binary | undefined) {
    const offset = next.offsetIntoBinaryTextSegment;
    // Apple leaves the name of the app's own out at times.
    const name = fits(next.binaryName, /^[\w.+-]{1,80}$/);
    const id = fits(next.binaryUUID, /^[0-9A-Fa-f-]{32,36}$/);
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
    // The end of a recursion without end says the most.
    frames: frames.slice(-MAX_FRAMES),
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
  const { exception, code, signal, ranBefore } = report;
  const build = fits(report.build, /^\d{1,9}$/);
  const app = fits(report.app, /^\d{1,4}(\.\d{1,4}){0,3}$/);
  if (!build || !app) return null;

  const { frames, images } = stackOf(report.stacks);
  const system = /(\d{1,3}(?:\.\d{1,3}){0,2})(?: \((\w{1,12})\))?$/.exec(
    typeof report.system === "string" ? report.system : "",
  );
  const [ranBuild, update] = fits(ranBefore, /^\d{1,9}\.\d{1,9}$/)?.split(".") ?? [];
  const named = (value: unknown, names: Record<number, string>) =>
    isWhole(value) ? (names[value] ?? String(value)) : undefined;
  const reason = fits(report.reason, /^(0x[0-9a-f]{1,16}|\d{1,10})$/i)?.toLowerCase();
  const signalName = named(signal, SIGNALS);
  const parts = [
    named(exception, EXCEPTIONS),
    isWhole(code) && `code ${code}`,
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

/** Those since the last time. None in a build without the module, as 27 and before. */
export async function takeCrashes(): Promise<NativeCrash[]> {
  const native = optionalNativeModule<NativeModule>("CrashReports");
  if (!native) return [];
  native.noteStart(`${APP_VERSION.buildNumber}.${APP_VERSION.otaVersion}`, IS_WANTED);
  const reports = await native.takeAsync();
  return reports.map(readCrash).filter((crash) => crash !== null);
}
