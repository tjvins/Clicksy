import { Hono } from "hono";
import type { JWTVerifyGetKey } from "jose";
import { limitPerStudio, requireGoogleUser } from "./auth";
import { parseList, type AppEnv } from "./env";
import { buildErrorBody } from "./errors";
import { writeLog } from "./log";

export const CORRELATION_HEADER = "X-Correlation-Id";

export function buildApp(getGoogleKey: JWTVerifyGetKey) {
  const app = new Hono<AppEnv>();

  // Always minted server-side so a client cannot inject values into logs or collide with other requests
  app.use(async (c, next) => {
    const correlationId = crypto.randomUUID();
    const startedAt = Date.now();
    c.set("correlationId", correlationId);
    await next();
    c.header(CORRELATION_HEADER, correlationId);
    writeLog("info", "request", {
      correlationId,
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      durationMs: Date.now() - startedAt,
    });
  });

  app.get("/health", (c) => c.json({ status: "ok" }));

  app.get("/ready", (c) => {
    const failing = [
      ...(c.env.GEMINI_API_KEY ? [] : ["gemini_api_key"]),
      ...(parseList(c.env.GOOGLE_CLIENT_IDS).length > 0 ? [] : ["google_client_ids"]),
    ];
    if (failing.length > 0) return c.json({ status: "not_ready", failing }, 503);
    return c.json({ status: "ready" });
  });

  app.use("/v1/*", requireGoogleUser(getGoogleKey));
  app.use("/v1/ask", limitPerStudio("ASK_RATE_LIMITER"));
  app.use("/v1/live/token", limitPerStudio("LIVE_TOKEN_RATE_LIMITER"));

  app.notFound((c) => c.json(buildErrorBody("NOT_FOUND", "Route not found", c.get("correlationId")), 404));

  app.onError((err, c) => {
    const correlationId = c.get("correlationId");
    c.header(CORRELATION_HEADER, correlationId);
    writeLog("error", "unhandled error", { correlationId, error: err.message, stack: err.stack });
    return c.json(buildErrorBody("INTERNAL", "Something failed on our side. Quote this id if you report it.", correlationId), 500);
  });

  return app;
}
