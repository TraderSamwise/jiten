import { useEffect, useRef, useState, useCallback } from "react";
import { alert } from "@/lib/confirm";
import { isNativeModuleAvailable } from "@/lib/native-guard";

// Cache the lazy-load result so we only attempt once.
// requireNativeModule() throws at module-evaluation time when the native
// binary doesn't include ExpoSpeechRecognition. We guard with
// isNativeModuleAvailable before ever touching the package.
let _moduleChecked = false;
let _module: any | null = null;
let _emitter: any | null = null;

function loadModule() {
  if (_moduleChecked) return;
  _moduleChecked = true;
  if (!isNativeModuleAvailable("ExpoSpeechRecognition")) return;
  try {
    const pkg = require("@jamsch/expo-speech-recognition");
    _module = pkg.ExpoSpeechRecognitionModule;
    _emitter = pkg.ExpoSpeechRecognitionModuleEmitter;
  } catch {
    _module = null;
    _emitter = null;
  }
}

function getModule() {
  loadModule();
  return _module;
}

function getEmitter() {
  loadModule();
  return _emitter;
}

/** Counts how often voice mode was chosen, which starts it again after it had given up. */
let timesChosen = 0;
const onChosen = new Set<() => void>();

/** Request microphone + speech recognition permissions. Returns true if granted. */
export async function requestVoicePermissions(): Promise<boolean> {
  const mod = getModule();
  if (!mod) return false;
  const result = await mod.requestPermissionsAsync();
  if (result.granted) {
    timesChosen++;
    onChosen.forEach((startAgain) => startAgain());
  }
  return result.granted;
}

/** Start listening for speech in the given locale. */
export function startVoiceListening(locale = "ja-JP"): void {
  getModule()?.start({
    lang: locale,
    interimResults: false,
    continuous: false,
    requiresOnDeviceRecognition: false,
  });
}

/** Stop listening. */
export function stopVoiceListening(): void {
  try {
    getModule()?.abort();
  } catch {
    // Ignore if not running
  }
}

/** Returns true if the native speech recognition module is available. */
export function isVoiceRecognitionAvailable(): boolean {
  return getModule() != null;
}

/** Long enough for a start, also with Bluetooth. An iPhone does those of several cards one by one. */
const START_TAKES_AT_MOST_MS = 5000;
/** What another try does not change. */
const REASONS: Record<string, string> = {
  "not-allowed":
    "Jiten may not use the microphone or speech recognition. Allow both in the settings of your phone.",
  "language-not-supported":
    "This phone has no speech recognition for Japanese. It may have to be downloaded in its settings.",
};
/** One of these comes whenever nobody speaks for a while. */
const SILENCE = new Set(["no-speech", "speech-timeout"]);
/** A tunnel or a change of network is over sooner. */
const GIVE_UP_AFTER_MS = 30_000;
const LONGEST_WAIT_MS = 5000;

/**
 * React hook for voice recognition in components.
 *
 * When `enabled` is true, starts listening and calls `onResult` with each
 * recognized transcript. Auto-restarts after each utterance ends.
 * Cleans up on unmount or when `enabled` flips to false.
 *
 * Where trying again is of no use it says why, once, and stays quiet until voice mode is
 * chosen again or the screen is opened anew: `enabled` turns true with every card.
 *
 * Safe to call even if the native module isn't installed — just returns
 * isListening: false and never fires.
 */
export function useVoiceRecognition(options: {
  enabled: boolean;
  onResult: (transcript: string) => void;
}): { isListening: boolean } {
  const { enabled, onResult } = options;
  const [isListening, setIsListening] = useState(false);
  /** How long it has waited between tries since a round went well. The answers in between do not count. */
  const failing = useRef<{ waitedMs: number; waitMs: number } | null>(null);
  const hasFailed = useRef(false);
  /** Starts that neither a "start" nor an error has answered yet. Until then an "end" is of a round before. */
  const startsUnderWay = useRef(0);
  /** What `timesChosen` was when it gave up. */
  const gaveUpAt = useRef<number | null>(null);
  const enabledRef = useRef(enabled);
  const onResultRef = useRef(onResult);
  useEffect(() => {
    enabledRef.current = enabled;
    onResultRef.current = onResult;
  });

  /** One for an error and the end that follows it, or each round would start two more. */
  const restart = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const startListening = useCallback(() => {
    if (!enabledRef.current || gaveUpAt.current === timesChosen) return;
    clearTimeout(restart.current);
    hasFailed.current = false;
    startsUnderWay.current++;
    startVoiceListening("ja-JP");
  }, []);
  const startAgainIn = useCallback(
    (ms: number) => {
      clearTimeout(restart.current);
      restart.current = setTimeout(startListening, ms);
    },
    [startListening],
  );
  /** Only if no start is answered: another one would end the round of the one under way. */
  const startAgainIfNoneComes = useCallback(
    () => startAgainIn(START_TAKES_AT_MOST_MS * Math.max(1, startsUnderWay.current)),
    [startAgainIn],
  );
  useEffect(() => () => clearTimeout(restart.current), []);

  useEffect(() => {
    const emitter = getEmitter();
    if (!emitter) return;

    const subs = [
      emitter.addListener("start", () => {
        clearTimeout(restart.current);
        hasFailed.current = false;
        startsUnderWay.current = Math.max(0, startsUnderWay.current - 1);
        if (enabledRef.current) setIsListening(true);
      }),
      emitter.addListener("result", (ev: { results?: { transcript?: string }[] }) => {
        startsUnderWay.current = 0;
        if (!enabledRef.current) return;
        failing.current = null;
        const transcript = ev.results?.[0]?.transcript;
        if (transcript) onResultRef.current(transcript);
      }),
      emitter.addListener("end", () => {
        setIsListening(false);
        // The one after an error has its time set by that.
        if (hasFailed.current) return;
        if (startsUnderWay.current > 0) {
          if (enabledRef.current) startAgainIfNoneComes();
          return;
        }
        failing.current = null;
        if (enabledRef.current) startAgainIn(300);
      }),
      emitter.addListener(
        "error",
        ({ error = "", message }: { error?: string; message?: string }) => {
          setIsListening(false);
          hasFailed.current = true;
          if (error !== "aborted") startsUnderWay.current = Math.max(0, startsUnderWay.current - 1);
          if (!enabledRef.current || gaveUpAt.current === timesChosen) return;
          // Of the card before, whose round was ended for this one, which is about to start.
          if (error === "aborted") return startAgainIfNoneComes();
          if (SILENCE.has(error)) {
            failing.current = null;
            startsUnderWay.current = 0;
            return startAgainIn(500);
          }
          const { waitedMs, waitMs } = (failing.current ??= { waitedMs: 0, waitMs: 500 });
          if (!REASONS[error] && waitedMs < GIVE_UP_AFTER_MS) {
            failing.current = {
              waitedMs: waitedMs + waitMs,
              waitMs: Math.min(2 * waitMs, LONGEST_WAIT_MS),
            };
            return startAgainIn(waitMs);
          }
          console.warn("[Voice] gave up:", error, message);
          gaveUpAt.current = timesChosen;
          failing.current = null;
          const reason =
            REASONS[error] ??
            "Speech recognition does not work right now. It may need a connection to the internet.";
          alert(
            "Voice mode has stopped",
            `${reason} To start it again, choose Voice in the study settings. Without it, tap the card to see the answer.`,
          );
        },
      ),
    ];

    return () => subs.forEach((s) => s.remove());
  }, [startAgainIn, startAgainIfNoneComes]);

  useEffect(() => {
    if (!getModule() || !enabled) return;
    startListening();
    const startAgain = () => {
      if (gaveUpAt.current !== null) startListening();
      gaveUpAt.current = null;
    };
    onChosen.add(startAgain);
    return () => {
      onChosen.delete(startAgain);
      // Once, and not before each start too: what it tells of that comes after the start.
      stopVoiceListening();
      setIsListening(false);
    };
  }, [enabled, startListening]);

  return { isListening };
}
