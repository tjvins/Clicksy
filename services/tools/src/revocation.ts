import type { GrantSummary } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import type { AppEnv, Env } from "./env";

/** A hash of the Google `sub`: the KV key part and the grants' user id, so KV never holds the account id itself */
export async function accountKey(studioId: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(studioId));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function signOutKey(studioId: string) {
  return `signout:${await accountKey(studioId)}`;
}

/** Unix seconds of the account's last "Sign out everywhere", or null when it never signed out */
export async function signedOutAt(env: Env, studioId: string): Promise<number | null> {
  const value = await env.OAUTH_KV.get(await signOutKey(studioId));
  return value === null ? null : Number(value);
}

/**
 * A credential issued before the last sign-out is refused. Google ID tokens stay valid for an hour after the grant is
 * revoked, so this is what makes the next request fail on every Mac and AI app. KV is eventually consistent: another
 * Cloudflare location can keep accepting old tokens for up to about 60 seconds (accepted, ARCHITECTURE section 6)
 */
export async function isSignedOut(env: Env, studioId: string, issuedAt: number) {
  const cutoff = await signedOutAt(env, studioId);
  return cutoff !== null && issuedAt < cutoff;
}

// Google's clock can run a few seconds behind Cloudflare's; the margin keeps a sign-in made right after the sign-out working
export const CLOCK_MARGIN_SECONDS = 5;

export async function recordSignOut(env: Env, studioId: string, now = Date.now()) {
  await env.OAUTH_KV.put(await signOutKey(studioId), String(Math.floor(now / 1000) - CLOCK_MARGIN_SECONDS));
}

export const signOutRoute = new Hono<AppEnv>();

/** Every AI app grant of the account, across all pages */
export async function listGrants(env: Env, userId: string): Promise<GrantSummary[]> {
  const grants: GrantSummary[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.OAUTH_PROVIDER.listUserGrants(userId, cursor ? { cursor } : {});
    grants.push(...page.items);
    cursor = page.cursor;
  } while (cursor);
  return grants;
}

/** Deletes every AI app grant of the account; the cutoff already refuses them, this removes the Google tokens they hold */
export async function revokeAllGrants(env: Env, studioId: string) {
  const userId = await accountKey(studioId);
  for (const grant of await listGrants(env, userId)) await env.OAUTH_PROVIDER.revokeGrant(grant.id, userId);
}

// The Mac revokes its own Google grant; the cutoff is recorded first so nothing issued before it works from here on
signOutRoute.post("/", async (c) => {
  await recordSignOut(c.env, c.get("studioId"));
  await revokeAllGrants(c.env, c.get("studioId"));
  return c.json({ signedOut: true });
});
