import { serve } from "@hono/node-server";
import { createApp } from "./app";
import { env } from "./env";

const app = createApp();

const server = serve({ fetch: app.fetch, port: env.API_PORT }, (info) => {
  console.log(`starfield-api listening on http://localhost:${info.port} (docs at /api/docs)`);
});

// Release the port at once on restart (tsx watch, ECS stop) instead of draining keep-alive sockets.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close();
    process.exit(0);
  });
}
