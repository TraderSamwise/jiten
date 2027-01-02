/**
 * For long work on the one thread that also answers taps: to be awaited in its loops, it lets those
 * in between every 16 ms. What a dictionary answers at once, as on the web, gives them no turn.
 */
export function givingWay(longest = 16): () => Promise<void> | undefined {
  let since = Date.now();
  return () => {
    if (Date.now() - since < longest) return undefined;
    return new Promise((resolve) => {
      setTimeout(() => {
        since = Date.now();
        resolve();
      }, 0);
    });
  };
}
