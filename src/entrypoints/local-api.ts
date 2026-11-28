import { serve } from "@hono/node-server";
import { createApp } from "../adapters/inbound/http/app";
import { loadEnv } from "../config/env";

// Composition root for local development: wires adapters into the app and
// serves it as a normal Node HTTP server (pnpm dev).
const env = loadEnv();
const app = createApp();

serve({ fetch: app.fetch, port: env.PORT }, (info) => {
  console.log(`API listening on http://localhost:${info.port}`);
});
