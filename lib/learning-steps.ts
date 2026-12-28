/**
 * Learning steps as stored (JSON), typed or read from a file, or null if they are
 * not a list like 1m, 10m, 1h, 1d. The scheduler throws on anything else.
 */
export function validSteps(raw: unknown): string[] | null {
  let steps = raw;
  if (typeof raw === "string") {
    try {
      steps = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(steps) || steps.length === 0) return null;
  return steps.every((s) => typeof s === "string" && /^\d{1,6}[mhd]$/.test(s) && parseInt(s) > 0)
    ? steps
    : null;
}
