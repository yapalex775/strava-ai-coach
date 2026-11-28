import { Hono } from "hono";

// Inbound HTTP adapter. It translates HTTP into use-case calls and knows
// nothing about where it runs: local-api.ts serves it with Node, lambda-api.ts
// wraps it for API Gateway. Dependencies (use cases) will be passed in here.
export function createApp(): Hono {
  const app = new Hono();

  app.get("/health", (c) => c.json({ status: "ok" }));

  return app;
}
