import { describe, expect, it } from "vitest";
import { rankCommand } from "./command-palette";

const v = (label: string, meta = "") => `${label}\u0000${meta}`;

describe("rankCommand", () => {
  it("ranks label prefix above word start above substring above meta", () => {
    expect(rankCommand(v("fct_orders", "model"), "fct")).toBe(1);
    expect(rankCommand(v("int_fct_orders"), "fct")).toBe(0.8);
    expect(rankCommand(v("stgfctx"), "fct")).toBe(0.6);
    expect(rankCommand(v("Staging", "snowflake-dev"), "snow")).toBe(0.4);
  });
  it("does not match subsequences", () => {
    expect(rankCommand(v("View Production", "snowflake-prod · ANALYTICS"), "fct")).toBe(0);
  });
  it("matches keywords and empty queries", () => {
    expect(rankCommand(v("Staging"), "switch", ["switch", "scope"])).toBe(0.4);
    expect(rankCommand(v("Anything"), "")).toBe(1);
  });
});
