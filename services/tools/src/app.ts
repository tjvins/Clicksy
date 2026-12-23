import { Hono } from "hono";
import type { JWTVerifyGetKey } from "jose";
import { limitPerStudio, requireGoogleAccess, requireGoogleUser } from "./auth";
import { parseList, type AppEnv } from "./env";
import { activityRoute } from "./activity-route";
import { aiAppsRoute } from "./ai-apps-route";
import { askRoute } from "./ask-route";
import { billingRoute } from "./billing/billing-route";
import { requirePlan } from "./billing/meter";
import { changesRoute } from "./changes-route";
import { documentsRoute } from "./documents-route";
import { AppError, buildErrorBody } from "./errors";
import { writeLog } from "./log";
import { jarvisRoute } from "./jarvis-route";
import { liveRoute } from "./live-route";
import { mappingRoute } from "./mapping-route";
import { pickerRoute } from "./picker-page";
import { buildOAuthRoutes } from "./oauth";
import { signOutRoute } from "./revocation";
import { toolsRoute } from "./tools-route";
import { whatsappRoute } from "./whatsapp-route";

export const CORRELATION_HEADER = "X-Correlation-Id";

export function buildApp(getGoogleKey: JWTVerifyGetKey) {
  const app = new Hono<AppEnv>();

  // Always minted server-side so a client cannot inject values into logs or collide with other requests
  app.use(async (c, next) => {
    const correlationId = crypto.randomUUID();
    const startedAt = Date.now();
    c.set("correlationId", correlationId);
    await next();
    // A 101 carries the Live relay's socket; rebuilding the response to add a header could lose it
    if (c.res.status !== 101) c.header(CORRELATION_HEADER, correlationId);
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
      ...(c.env.GOOGLE_WEB_CLIENT_ID && c.env.GOOGLE_WEB_CLIENT_SECRET ? [] : ["google_web_client"]),
    ];
    if (failing.length > 0) return c.json({ status: "not_ready", failing }, 503);
    return c.json({ status: "ready" });
  });

  app.route("/picker", pickerRoute);

  app.use("/v1/*", requireGoogleUser(getGoogleKey));
  app.use("/v1/ask", limitPerStudio("ASK_RATE_LIMITER"));
  app.use("/v1/live/*", limitPerStudio("LIVE_TOKEN_RATE_LIMITER"));
  app.use("/v1/tools/*", limitPerStudio("TOOLS_RATE_LIMITER"));
  app.use("/v1/activity", limitPerStudio("TOOLS_RATE_LIMITER"));
  app.use("/v1/changes/*", limitPerStudio("TOOLS_RATE_LIMITER"));
  // Setup asks Gemini to recognise the sheets, so it shares the AI limit with /v1/ask
  app.use("/v1/mapping/*", limitPerStudio("ASK_RATE_LIMITER"));
  app.use("/v1/documents/*", limitPerStudio("ASK_RATE_LIMITER"));
  app.use("/v1/jarvis/session", limitPerStudio("TOOLS_RATE_LIMITER"));
  app.use("/v1/whatsapp/send", limitPerStudio("WHATSAPP_RATE_LIMITER"));
  app.use("/v1/whatsapp/*", limitPerStudio("TOOLS_RATE_LIMITER"));
  app.use("/v1/account/sign-out-everywhere", limitPerStudio("TOOLS_RATE_LIMITER"));
  app.use("/v1/account/ai-apps/*", limitPerStudio("TOOLS_RATE_LIMITER"));
  app.use("/v1/ask", requireGoogleAccess());
  app.use("/v1/live/*", requireGoogleAccess());
  app.use("/v1/tools/*", requireGoogleAccess());
  app.use("/v1/activity", requireGoogleAccess());
  app.use("/v1/changes/*", requireGoogleAccess());
  app.use("/v1/mapping/*", requireGoogleAccess());
  app.use("/v1/documents/*", requireGoogleAccess());
  app.use("/v1/jarvis/session", requireGoogleAccess());
  app.use("/v1/whatsapp/*", requireGoogleAccess());
  // AI answers (/v1/ask, /v1/documents, Live) are held and charged in their routes; every other studio route is
  // refused after the grace, and free uses are counted
  app.use("/v1/tools/*", requirePlan((c) => (c.req.path.endsWith("/getDailyBriefing") ? "briefing" : "tools")));
  app.use("/v1/mapping/*", requirePlan(() => "setup"));
  app.use("/v1/jarvis/session", requirePlan(() => "jarvis"));
  app.use("/v1/activity", requirePlan(() => null));
  app.use("/v1/changes/*", requirePlan(() => null));
  app.use("/v1/whatsapp/*", requirePlan(() => null));
  app.use("/v1/billing/*", limitPerStudio("TOOLS_RATE_LIMITER"));
  app.route("/v1/ask", askRoute);
  app.route("/v1/live", liveRoute);
  app.route("/v1/tools", toolsRoute);
  app.route("/v1/activity", activityRoute);
  app.route("/v1/changes", changesRoute);
  app.route("/v1/mapping", mappingRoute);
  app.route("/v1/documents", documentsRoute);
  app.route("/v1/jarvis/session", jarvisRoute);
  app.route("/v1/whatsapp", whatsappRoute);
  app.route("/v1/account/sign-out-everywhere", signOutRoute);
  app.route("/v1/account/ai-apps", aiAppsRoute);
  app.route("/v1/billing", billingRoute);

  app.route("/", buildOAuthRoutes(getGoogleKey));

  app.notFound((c) => c.json(buildErrorBody("NOT_FOUND", "Route not found", c.get("correlationId")), 404));

  app.onError((err, c) => {
    const correlationId = c.get("correlationId");
    c.header(CORRELATION_HEADER, correlationId);
    if (err instanceof AppError) return c.json(buildErrorBody(err.code, err.message, correlationId), err.status);
    writeLog("error", "unhandled error", { correlationId, error: err.message, stack: err.stack });
    return c.json(buildErrorBody("INTERNAL", "Something failed on our side. Quote this id if you report it.", correlationId), 500);
  });

  return app;
}
