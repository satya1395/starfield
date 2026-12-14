import { describe, expect, it } from "vitest";
import { cronOf, dueAt, isValidCron, nextRunLabel } from "./cron";

describe("scheduler cron helpers", () => {
  it("maps triggers to cron expressions", () => {
    expect(cronOf("hourly", null)).toBe("0 * * * *");
    expect(cronOf("daily", null)).toBe("0 6 * * *");
    expect(cronOf("daily", "0 5 * * *")).toBe("0 5 * * *");
    expect(cronOf("pr", null)).toBeNull();
  });
  it("computes the next fire time in UTC", () => {
    const after = new Date("2026-09-05T05:59:00Z");
    expect(dueAt("0 6 * * *", after)?.toISOString()).toBe("2026-09-05T06:00:00.000Z");
    expect(dueAt("not a cron", after)).toBeNull();
    expect(isValidCron("*/5 * * * *")).toBe(true);
    expect(isValidCron("99 99 * * *")).toBe(false);
  });
  it("labels the next run like the UI expects", () => {
    const now = new Date("2026-09-05T14:38:00Z");
    expect(nextRunLabel(new Date("2026-09-05T15:00:00Z"), now)).toBe("in 22 min");
    expect(nextRunLabel(new Date("2026-09-06T06:00:00Z"), now)).toBe("Tomorrow 06:00");
    expect(nextRunLabel(new Date("2026-09-13T02:00:00Z"), now)).toBe("Sun 02:00");
  });
});
