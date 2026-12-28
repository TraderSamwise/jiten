/** Fails if `work` takes longer than `ms`, once `onLimit` was told. */
export function withLimit<T>(work: Promise<T>, ms: number, onLimit?: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("Network request timed out"));
      onLimit?.();
    }, ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}
