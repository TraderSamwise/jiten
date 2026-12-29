export async function saveAndShareFile(
  filename: string,
  pieces: Iterable<string>,
  mimeType: string,
): Promise<void> {
  // The browser keeps blobs outside the page, so that this holds one piece at a time.
  const stored: Blob[] = [];
  for (const piece of pieces) stored.push(new Blob([piece]));
  const blob = new Blob(stored, { type: mimeType });
  // Fails if the browser had no room for a part of it, which the download would not tell us.
  await blob.slice(-1).arrayBuffer();

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
