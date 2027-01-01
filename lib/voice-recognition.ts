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

/** Request microphone + speech recognition permissions. Returns true if granted. */
export async function requestVoicePermissions(): Promise<boolean> {
  const mod = getModule();
  if (!mod) return false;
  const result = await mod.requestPermissionsAsync();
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

/** What another try does not change. */
const REASONS: Record<string, string> = {
  "not-allowed": "Jiten may not use the microphone. Allow it in the settings of your phone.",
  "service-not-allowed": "Speech recognition is switched off on this phone.",
  "language-not-supported": "This phone does not recognize spoken Japanese.",
};
/** Of these one comes whenever nobody speaks for a while. */
const SILENCE = new Set(["no-speech", "speech-timeout", "aborted"]);
const MAX_FAILURES = 5;

/**
 * React hook for voice recognition in components.
 *
 * When `enabled` is true, starts listening and calls `onResult` with each
 * recognized transcript. Auto-restarts after each utterance ends.
 * Cleans up on unmount or when `enabled` flips to false.
 *
 * Where trying again is of no use it says why, once, and stays quiet until the screen is
 * opened again: `enabled` turns true with every card.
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
  const failures = useRef(0);
  const hasGivenUp = useRef(false);
  const enabledRef = useRef(enabled);
  const onResultRef = useRef(onResult);
  useEffect(() => {
    enabledRef.current = enabled;
    onResultRef.current = onResult;
  });

  const startListening = useCallback(() => {
    if (!enabledRef.current || hasGivenUp.current) return;
    startVoiceListening("ja-JP");
  }, []);
  /** One for an error and the end that follows it, or each round would start two more. */
  const restart = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const startAgainIn = useCallback(
    (ms: number) => {
      clearTimeout(restart.current);
      restart.current = setTimeout(startListening, ms);
    },
    [startListening],
  );
  useEffect(() => () => clearTimeout(restart.current), []);

  useEffect(() => {
    const emitter = getEmitter();
    if (!emitter) return;

    const subs = [
      emitter.addListener("start", () => {
        if (enabledRef.current) setIsListening(true);
      }),
      emitter.addListener("result", (ev: { results?: { transcript?: string }[] }) => {
        if (!enabledRef.current) return;
        failures.current = 0;
        const transcript = ev.results?.[0]?.transcript;
        if (transcript) onResultRef.current(transcript);
      }),
      emitter.addListener("end", () => {
        setIsListening(false);
        if (enabledRef.current) startAgainIn(300);
      }),
      emitter.addListener(
        "error",
        ({ error = "", message }: { error?: string; message?: string }) => {
          setIsListening(false);
          if (!enabledRef.current || hasGivenUp.current) return;
          if (SILENCE.has(error)) failures.current = 0;
          else if (REASONS[error] || ++failures.current >= MAX_FAILURES) {
            console.warn("[Voice] gave up:", error, message);
            hasGivenUp.current = true;
            const reason =
              REASONS[error] ??
              "Speech recognition does not work right now. It may need a connection to the internet.";
            alert("Voice mode has stopped", `${reason} To go on, tap the card to see the answer.`);
            return;
          }
          startAgainIn(500);
        },
      ),
    ];

    return () => subs.forEach((s) => s.remove());
  }, [startAgainIn]);

  useEffect(() => {
    if (!getModule()) return;
    if (enabled) {
      startListening();
    } else {
      stopVoiceListening();
      setIsListening(false);
    }
    return () => {
      stopVoiceListening();
      setIsListening(false);
    };
  }, [enabled, startListening]);

  return { isListening };
}
