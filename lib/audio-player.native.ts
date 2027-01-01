import { isNativeModuleAvailable } from "@/lib/native-guard";

interface Sound {
  player: {
    play: () => void;
    remove: () => void;
    release: () => void;
    currentStatus: { isLoaded: boolean };
  };
  uri: string;
}

/** A file on the phone is there much sooner. */
const LOAD_LIMIT_MS = 2000;

let current: Sound | null = null;
let files = 0;

export async function playSound(audio: ArrayBuffer, isWanted: () => boolean): Promise<boolean> {
  // Not linked in every build.
  if (!isNativeModuleAvailable("ExpoAudio")) return false;
  const { createAudioPlayer } = require("expo-audio");
  const FileSystem = require("expo-file-system/legacy");
  const removeFile = (uri: string) =>
    FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});

  const uri = `${FileSystem.cacheDirectory}audio-${Date.now()}-${files++}.mp3`;
  try {
    await FileSystem.writeAsStringAsync(uri, toBase64(audio), {
      encoding: FileSystem.EncodingType.Base64,
    });
    if (!isWanted()) {
      removeFile(uri);
      return false;
    }
    if (current) {
      const { player, uri: played } = current;
      current = null;
      player.remove();
      // Without this it plays on until the garbage collector finds it.
      player.release();
      removeFile(played);
    }
    const sound: Sound = { player: createAudioPlayer(uri), uri };
    current = sound;
    sound.player.play();
    // The player has no word for a file that it cannot read: it just never loads.
    for (let waited = 0; waited < LOAD_LIMIT_MS; waited += 50) {
      if (current !== sound || sound.player.currentStatus.isLoaded) return true;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return current !== sound;
  } catch (err) {
    if (current?.uri !== uri) removeFile(uri);
    throw err;
  }
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}
