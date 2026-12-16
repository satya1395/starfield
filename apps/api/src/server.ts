import { serve } from "@hono/node-server";
import { createApp } from "./app";
import { startRunSimulator } from "./dev/simulator";
import { env, isProd, schedulerInProcess } from "./env";
import { startScheduler } from "./scheduler";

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

if (!isProd && env.RUN_SIMULATOR === "true") startRunSimulator();
if (schedulerInProcess) startScheduler();
