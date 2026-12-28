/**
 * Play an MP3 in place of the one before. False if this device cannot, or if it is no longer
 * wanted by the time it could begin. Throws if it cannot be played.
 */
export function playSound(audio: BlobPart, isWanted: () => boolean): Promise<boolean>;
