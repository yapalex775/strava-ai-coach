import { handle } from "hono/aws-lambda";
import { createApp } from "../adapters/inbound/http/app";
import { loadEnv } from "../config/env";

// Composition root for AWS: the same Hono app, wrapped so it accepts
// API Gateway HTTP API events. Code at module level runs once per cold start,
// so clients and DB pools created here are reused by warm invocations.
loadEnv();
const app = createApp();

export const handler = handle(app);
