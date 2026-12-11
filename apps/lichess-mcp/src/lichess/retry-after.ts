export function parseRetryAfter(value: string | null, now: Date): Date {
  if (value !== null) {
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return new Date(now.getTime() + Math.max(60_000, seconds * 1_000));
    }
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return new Date(Math.max(date.getTime(), now.getTime() + 60_000));
  }
  return new Date(now.getTime() + 60_000);
}
