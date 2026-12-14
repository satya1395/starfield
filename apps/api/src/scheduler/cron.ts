import { Cron } from "croner";

/** Maps the job trigger vocabulary to a cron expression (UTC). */
export function cronOf(trigger: string, cron: string | null): string | null {
  switch (trigger) {
    case "hourly":
      return "0 * * * *";
    case "daily":
      return cron ?? "0 6 * * *";
    case "weekly":
      return cron ?? "0 2 * * 0";
    case "cron":
      return cron;
    default:
      return null;
  }
}

export function isValidCron(expr: string): boolean {
  try {
    new Cron(expr, { timezone: "UTC" });
    return true;
  } catch {
    return false;
  }
}

/** Next fire time strictly after `after`, or null when the expression is invalid. */
export function dueAt(expr: string, after: Date): Date | null {
  try {
    return new Cron(expr, { timezone: "UTC" }).nextRun(after);
  } catch {
    return null;
  }
}

const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const hm = (d: Date) =>
  `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;

/** "in 22 min", "Tomorrow 06:00", "Sun 02:00" — the labels the Jobs screen shows. */
export function nextRunLabel(next: Date, now = new Date()): string {
  const diff = next.getTime() - now.getTime();
  if (diff < 60 * 60_000) return `in ${Math.max(1, Math.round(diff / 60_000))} min`;
  if (diff < 6 * 3_600_000)
    return `in ${Math.floor(diff / 3_600_000)} h ${Math.round((diff % 3_600_000) / 60_000)} m`;
  const tomorrow = new Date(now);
  tomorrow.setUTCDate(now.getUTCDate() + 1);
  if (next.toDateString() === now.toDateString()) return `Today ${hm(next)}`;
  if (next.toDateString() === tomorrow.toDateString()) return `Tomorrow ${hm(next)}`;
  return `${days[next.getUTCDay()]} ${hm(next)}`;
}
