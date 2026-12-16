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
  it("estimates selector size", () => {
    expect(commandHint("dbt build --select +orders", 0, [])?.text).toBe(
      "+orders resolves to ~23 models",
    );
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
});
