const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const hm = (d: Date) =>
  `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

/** Relative labels the UI shows: "just now", "18 min ago", "Yesterday 14:22", "Sat 06:00", "Aug 24". */
export function ago(d: Date | null | undefined, now = new Date()): string {
  if (!d) return "—";
  const diff = now.getTime() - d.getTime();
  const min = Math.round(diff / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24 && d.getDate() === now.getDate()) return `${h}h ago`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return `Yesterday ${hm(d)}`;
  if (diff < 7 * 86_400_000) return `${days[d.getDay()]} ${hm(d)}`;
  if (diff < 30 * 86_400_000) return `${Math.floor(diff / 86_400_000)} days ago`;
  return `${months[d.getMonth()]} ${d.getDate()}`;
}

export function duration(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined) return null;
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h) return `${h}h ${String(m).padStart(2, "0")}m`;
  return `${m}m ${String(sec).padStart(2, "0")}s`;
}

/** Step durations: "4s", "1m 15s", "5m 02s". */
export function stepDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

export function clock(d: Date) {
  return `${hm(d)}:${String(d.getSeconds()).padStart(2, "0")}`;
}

export function dayLabel(d: Date) {
  return `${months[d.getMonth()]} ${d.getDate()}`;
}
