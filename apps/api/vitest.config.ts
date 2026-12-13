import { defineConfig } from "vitest/config";

// One file at a time: each file opens its own Neon pool, and parallel pools starve the
// runner-protocol test under load.
export default defineConfig({
  // `isolate` is vitest's default, stated here because tests depend on it: env.ts parses
  // process.env once per module registry, and a file that overrides env (callback, channels,
  // internal) must also call vi.resetModules() before its dynamic imports, since a registry can
  // outlive the previous file in the same worker.
  test: {
    fileParallelism: false,
    isolate: true,
    testTimeout: 60_000,
    setupFiles: ["src/test-setup.ts"],
  },
});
