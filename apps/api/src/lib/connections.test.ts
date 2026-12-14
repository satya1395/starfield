import { describe, expect, it } from "vitest";
import { pickSecrets, profileFromDetails } from "./connections";

describe("pickSecrets", () => {
  it("stores a pasted token without the whitespace the clipboard adds", () => {
    // A trailing newline reached DuckDB as part of the JWT and failed as bad base64url.
    expect(pickSecrets("DuckDB", { motherduckToken: "  eyJ.abc.sig\n" })).toEqual({
      motherduckToken: "eyJ.abc.sig",
    });
  });
  it("drops the quotes of the snippet a token was copied from", () => {
    // Staging 2026-09-12: `token='eyJ…'` pasted with its closing apostrophe; the signature
    // segment came out one character too long and DuckDB refused it as bad base64url.
    expect(pickSecrets("DuckDB", { motherduckToken: "eyJ.abc.sig'" }).motherduckToken).toBe(
      "eyJ.abc.sig",
    );
    expect(pickSecrets("DuckDB", { motherduckToken: '"eyJ.abc.sig"\n' }).motherduckToken).toBe(
      "eyJ.abc.sig",
    );
    expect(pickSecrets("Postgres", { password: "“pw”" }).password).toBe("pw");
  });
  it("keeps quotes that belong to the value", () => {
    const json = '{"type":"service_account"}';
    expect(pickSecrets("BigQuery", { serviceAccountJson: `${json}\n` }).serviceAccountJson).toBe(
      json,
    );
    // A password may legitimately end in a quote character only if it also starts with a
    // different one; a lone trailing quote is treated as paste debris.
    expect(pickSecrets("Postgres", { password: "a'b" }).password).toBe("a'b");
  });
  it("keeps the inner newlines of a PEM key", () => {
    const pem = "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n";
    expect(pickSecrets("Snowflake", { privateKey: pem }).privateKey).toBe(pem.trim());
  });
  it("drops blank and irrelevant keys", () => {
    expect(pickSecrets("DuckDB", { motherduckToken: "  ", password: "x" })).toEqual({});
  });
});

describe("profileFromDetails", () => {
  const target = { schema: "main", threads: 4 };
  it("cleans a token stored before pickSecrets cleaned (existing secrets keep working)", () => {
    for (const stored of ["tok\n", "tok'", "'tok'"]) {
      const p = profileFromDetails(
        { type: "DuckDB", database: "acme" },
        { motherduckToken: stored },
        target,
      );
      expect(p.path).toBe("md:acme?motherduck_token=tok");
    }
  });
  it("embeds the MotherDuck token in the path (canonical secret)", () => {
    const p = profileFromDetails(
      { type: "DuckDB", database: "acme" },
      { motherduckToken: "tok" },
      target,
    );
    expect(p.path).toBe("md:acme?motherduck_token=tok");
  });
  it("keeps the token when a hand-made secret also carries a bare path", () => {
    const p = profileFromDetails(
      { type: "DuckDB", database: "acme" },
      { path: "md:acme", motherduck_token: "tok" },
      target,
    );
    expect(p.path).toBe("md:acme?motherduck_token=tok");
  });
  it("lets native keys in a hand-made Postgres secret override row details", () => {
    const p = profileFromDetails(
      { type: "Postgres", host: "", port: 5432, database: "", user: "", ssl: true },
      { host: "db.neon.tech", user: "dbt", password: "pw", dbname: "analytics" },
      target,
    );
    expect(p).toMatchObject({
      host: "db.neon.tech",
      user: "dbt",
      dbname: "analytics",
      password: "pw",
    });
  });
});
