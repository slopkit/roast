export function backoffDelay(
  attempt: number,
  options: { baseMs?: number; maxMs?: number; random?: () => number } = {},
): number {
  const base = options.baseMs ?? 500;
  const max = options.maxMs ?? 30_000;
  const random = options.random ?? Math.random;
  const capped = Math.min(max, base * 2 ** Math.max(0, attempt));
  return Math.round(capped / 2 + random() * (capped / 2));
}
