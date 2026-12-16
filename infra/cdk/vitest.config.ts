import { defineConfig } from "vitest/config";

export default defineConfig({
  // A full synth takes several seconds on a cold CI runner; well past vitest's 5 s default.
  test: { include: ["test/**/*.test.ts"], testTimeout: 60_000 },
});
