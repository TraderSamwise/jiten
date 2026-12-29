/** When to try again, for the end of a sentence. `seconds` can be anything a site has sent. */
export function tryAgainIn(seconds: number): string {
  if (!(seconds > 0 && seconds < 86_400)) return "Try again in a few minutes.";
  const [count, unit] = seconds < 60 ? [seconds, "second"] : [seconds / 60, "minute"];
  const whole = Math.ceil(count);
  return `Try again in ${whole} ${unit}${whole === 1 ? "" : "s"}.`;
}
