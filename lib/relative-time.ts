/**
 * Compact relative time, Cursor-style: "now", "5m", "2h", "3d", "2w", "1mo",
 * "2y". Falls back to a locale date for old timestamps.
 */
export function formatRelativeTime(thenMs: number, nowMs: number): string {
  const seconds = Math.max(0, Math.round((nowMs - thenMs) / 1000));
  if (seconds < 45) return "now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d`;
  const weeks = Math.round(days / 7);
  if (weeks < 5) return `${weeks}w`;
  const months = Math.round(days / 30.44);
  if (months < 12) return `${months === 0 ? 1 : months}mo`;
  const years = Math.round(days / 365.25);
  return `${years}y`;
}

/** Epoch ms of the start of `now`'s local day. */
export function startOfDay(ms: number): number {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}
