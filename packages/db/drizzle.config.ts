import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "drizzle-kit";

// Local convenience: read DATABASE_URL from the repo-root .env (gitignored) when not set.
if (!process.env.DATABASE_URL) {
  try {
    const m = /^DATABASE_URL=(.*)$/m.exec(
      readFileSync(resolve(process.cwd(), "../../.env"), "utf8"),
    );
    if (m?.[1]) process.env.DATABASE_URL = m[1].trim();
  } catch {}
}

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./drizzle",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "postgres://starfield:starfield@localhost:5433/starfield",
  },
  strict: true,
  verbose: true,
});
