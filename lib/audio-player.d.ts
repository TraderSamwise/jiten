/**
 * Play an MP3 in place of the one before. False if this device cannot, or if it is no longer
 * wanted by the time it could begin. Throws if it cannot be played. On an iPhone one that somebody
 * asked for is also heard with the silent switch on.
 */
export function playSound(
  audio: BlobPart,
  isWanted: () => boolean,
  isAskedFor: boolean,
): Promise<boolean>;
