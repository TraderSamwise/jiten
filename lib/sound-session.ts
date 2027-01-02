/**
 * The audio session of an iPhone, which says whether a sound is heard with the silent switch on, and what becomes
 * of the music of another app. See "Sound on an iPhone" in docs/ARCHITECTURE.md.
 */
import { Platform } from "react-native";

/** What `setAudioModeAsync()` of expo-audio takes. Music goes on beside either. */
interface Mode {
  playsInSilentMode: boolean;
  interruptionMode: "mixWithOthers";
}
const HEARD: Mode = { playsInSilentMode: true, interruptionMode: "mixWithOthers" };
const QUIET: Mode = { playsInSilentMode: false, interruptionMode: "mixWithOthers" };

let voiceModes = 0;
/** The speech package leaves its session behind: one for the microphone, in which the silent switch does nothing. */
let isLeftByVoiceMode = false;
let latest = 0;

/** Leaves the session to the microphone, whether it listens or not, until the returned function is called. */
export function leaveSessionToVoiceMode(): () => void {
  voiceModes++;
  isLeftByVoiceMode = true;
  return () => void voiceModes--;
}

/** For the next sound. One that somebody asked for is heard with the silent switch on, and one by itself is not. */
export async function readySession(
  isAskedFor: boolean,
  setMode: (mode: Mode) => Promise<void>,
  isMicrophoneFree: () => Promise<boolean>,
): Promise<void> {
  if (Platform.OS !== "ios") return;
  const sound = ++latest;
  const isOver = () => sound !== latest || voiceModes > 0;
  if (isOver()) return;
  if (isLeftByVoiceMode) {
    // Listening ends a moment after voice mode. Until then a sound plays as it does in voice mode.
    if (!(await isMicrophoneFree()) || isOver()) return;
    isLeftByVoiceMode = false;
    // Only this one also takes back how the microphone had its sound processed.
    await setMode(QUIET).catch((err) => {
      isLeftByVoiceMode = true;
      throw err;
    });
    if (isOver()) return;
  }
  await setMode(isAskedFor ? HEARD : QUIET);
}
