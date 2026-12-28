/**
 * One element for every sound. Safari lets an element play without a click of its own only if it
 * was loaded in one before. By the time a word is read from the database its click is over.
 */
const element = new Audio();
document.addEventListener("click", () => element.load(), { capture: true, once: true });

let currentUrl: string | null = null;

/** Not with expo-audio, which drops the errors of `play()`: they would bring up the error screen. */
export async function playSound(audio: BlobPart): Promise<boolean> {
  if (currentUrl) URL.revokeObjectURL(currentUrl);
  currentUrl = URL.createObjectURL(new Blob([audio], { type: "audio/mpeg" }));
  // Ends the one before, whose `play()` fails if it had not begun yet.
  element.src = currentUrl;
  await element.play();
  return true;
}
