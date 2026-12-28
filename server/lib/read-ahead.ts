type Part = ReadableStreamReadResult<Uint8Array>;

/**
 * Reads `body` for up to `ms`, to learn its `size` if that is all of it, and gives it as a stream.
 * The stream breaks off where `body` did, or once it has more than `maxBytes`.
 */
export async function readAhead(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  ms: number,
): Promise<{ stream: ReadableStream<Uint8Array>; size: number | null }> {
  const reader = body.getReader();
  let size = 0;
  const read = async (): Promise<Part> => {
    const part = await reader.read();
    size += part.value?.byteLength ?? 0;
    if (size <= maxBytes) return part;
    const tooLarge = new Error(`More than ${maxBytes} bytes`);
    await reader.cancel(tooLarge);
    throw tooLarge;
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), Math.max(0, ms));
  });
  const parts: Promise<Part>[] = [];
  let latest: Part | null;
  do {
    const next = read();
    parts.push(next);
    // Whoever reads the stream comes to a failure at its place in it.
    latest = await Promise.race([next, late]).catch(() => null);
  } while (latest && !latest.done);
  clearTimeout(timer);

  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const part = await (parts.shift() ?? read());
        if (part.done) controller.close();
        else controller.enqueue(part.value);
      },
      cancel: (reason) => reader.cancel(reason),
    },
    // Nothing before it is asked for: if this fails while the Node adapter waits for the
    // visitor to take the last part, it ends the answer as if that were all of it.
    { highWaterMark: 0 },
  );
  return { stream, size: latest && size };
}
