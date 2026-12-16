import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [tanstackRouter({ target: "react", autoCodeSplitting: true }), react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: process.env.API_ORIGIN ?? "http://localhost:8787",
        changeOrigin: false,
        // A stopped API otherwise surfaces as a bare 500; say what is wrong instead.
        configure: (proxy) => {
          proxy.on("error", (err, _req, res) => {
            if (!("writeHead" in res) || res.headersSent) return;
            res.writeHead(503, { "content-type": "application/json" });
            res.end(
              JSON.stringify({
                message: `API is not running on ${process.env.API_ORIGIN ?? "http://localhost:8787"} (${err.message}). Start it with: pnpm --filter @starfield/api dev`,
              }),
            );
          });
        },
      },
    },
  },
  build: {
    sourcemap: true,
    rollupOptions: {
      output: {
        // Shared scraps (single icons, tiny helpers) were landing in their own sub-kilobyte
        // files, each a round trip on a cold edge: 34 requests for the Projects page. Fold
        // anything small back into its importer.
        experimentalMinChunkSize: 20_000,
        // The icons a dozen routes share cannot be folded into any one importer, so give them
        // one chunk of their own: fetched once, then cached for a year like every other asset.
        manualChunks: { icons: ["lucide-react"] },
      },
    },
  },
});
