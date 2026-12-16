import { describe, expect, it } from "vitest";
import { applyQuickOverrides, commandHint, parseQuickOverrides } from "./commandLint";

describe("commandHint", () => {
  it("flags non-dbt and unknown commands", () => {
    expect(commandHint("python run.py", 0, ["python run.py"])?.tone).toBe("err");
    expect(commandHint("dbt fly", 0, ["dbt fly"])?.text).toContain("Unknown dbt command");
  });
  it("warns when tests run before any build step", () => {
    expect(commandHint("dbt test", 0, ["dbt test", "dbt run"])?.tone).toBe("warn");
    expect(commandHint("dbt test", 1, ["dbt run", "dbt test"])).toBeNull();
  });
  it("claims no model count for a selector, which only dbt can resolve", () => {
    expect(commandHint("dbt build --select +orders", 0, [])).toBeNull();
  });
});

describe("quick overrides", () => {
  it("rewrites only the first run/build step", () => {
    const out = applyQuickOverrides(
      ["dbt deps", "dbt build --exclude tag:nightly", "dbt test"],
      "+orders",
      "",
      true,
    );
    expect(out).toEqual(["dbt deps", "dbt build --select +orders --full-refresh", "dbt test"]);
    expect(parseQuickOverrides(out)).toEqual({ select: "+orders", exclude: "", fullRefresh: true });
  });

  it("reads and replaces every selector after a flag, and leaves other flags alone", () => {
    const job = ["dbt build --select +orders tag:nightly --threads 4 --exclude stg_a stg_b"];
    expect(parseQuickOverrides(job)).toEqual({
      select: "+orders tag:nightly",
      exclude: "stg_a stg_b",
      fullRefresh: false,
    });
    expect(applyQuickOverrides(job, "customers", "stg_a stg_b", false)).toEqual([
      "dbt build --threads 4 --select customers --exclude stg_a stg_b",
    ]);
    expect(applyQuickOverrides(job, "", "", false)).toEqual(["dbt build --threads 4"]);
  });

  it("keeps a quoted selector whole and understands the other spellings", () => {
    const quoted = [`dbt run -s "+orders tag:nightly" --vars '{"day": "2026-01-01"}'`];
    expect(parseQuickOverrides(quoted).select).toBe(`"+orders tag:nightly"`);
    expect(applyQuickOverrides(quoted, "", "", true)).toEqual([
      `dbt run --vars '{"day": "2026-01-01"}' --full-refresh`,
    ]);
    expect(parseQuickOverrides(["dbt run --select=orders -f"])).toEqual({
      select: "orders",
      exclude: "",
      fullRefresh: true,
    });
  });

  it("survives being typed one character at a time", () => {
    const typed = "+orders tag:a --x";
    let commands = ["dbt build --select old_a old_b --threads 4"];
    for (let i = 1; i <= typed.length; i++)
      commands = applyQuickOverrides(commands, typed.slice(0, i), "", false);
    expect(commands).toEqual(["dbt build --threads 4 --select +orders tag:a"]);
  });
});
