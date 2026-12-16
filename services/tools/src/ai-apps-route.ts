import type { GrantSummary } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import type { AppEnv } from "./env";
import { AppError } from "./errors";
import { writeLog } from "./log";
import { accountKey, listGrants } from "./revocation";

const APP_KINDS = ["claude", "chatgpt", "other"] as const;
type AppKind = (typeof APP_KINDS)[number];

// The redirect host is checked by the OAuth provider at every code exchange, unlike the self-asserted client name,
// so it decides the row. A grant without one (created before the provider recorded it) is listed as "other"
const APP_HOSTS: Record<string, AppKind> = { "claude.ai": "claude", "claude.com": "claude", "chatgpt.com": "chatgpt", "chat.openai.com": "chatgpt" };

function classifyApp(grant: GrantSummary): AppKind {
  if (!grant.redirectUri) return "other";
  const { protocol, hostname } = new URL(grant.redirectUri);
  return protocol === "https:" ? (APP_HOSTS[hostname] ?? "other") : "other";
}
function grantName(grant: GrantSummary): string {
  return String((grant.metadata as { clientName?: string } | undefined)?.clientName ?? "AI app");
}

export const aiAppsRoute = new Hono<AppEnv>();

/** The account's AI app connections, one entry per grant, newest first */
aiAppsRoute.get("/", async (c) => {
  const grants = await listGrants(c.env, await accountKey(c.get("studioId")));
  const apps = grants
    .map((grant) => ({ kind: classifyApp(grant), name: grantName(grant), connectedAt: grant.createdAt }))
    .sort((a, b) => b.connectedAt - a.connectedAt);
  return c.json({ apps });
});

/** Revokes every grant of one AI app; its access and refresh tokens stop working on the next call */
aiAppsRoute.delete("/:kind", async (c) => {
  const kind = c.req.param("kind");
  if (!(APP_KINDS as readonly string[]).includes(kind)) throw new AppError(400, "UNKNOWN_APP", `Unknown AI app "${kind.slice(0, 20)}", expected claude, chatgpt or other`);
  const userId = await accountKey(c.get("studioId"));
  const matching = (await listGrants(c.env, userId)).filter((grant) => classifyApp(grant) === kind);
  for (const grant of matching) await c.env.OAUTH_PROVIDER.revokeGrant(grant.id, userId);
  writeLog("info", "ai app disconnected", { correlationId: c.get("correlationId"), studioId: c.get("studioId"), kind, grantCount: matching.length });
  return c.json({ disconnected: matching.length });
});
