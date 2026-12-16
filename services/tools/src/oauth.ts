import { AuthorizationError, authorizationErrorRedirect, OAuthError, type TokenExchangeCallbackOptions, type TokenExchangeCallbackResult } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import { errors, jwtVerify, type JWTVerifyGetKey } from "jose";
import { parseList, type AppEnv, type Env } from "./env";
import { REQUIRED_SCOPES } from "./google";
import { writeLog } from "./log";
import { accountKey, isSignedOut } from "./revocation";

const GOOGLE_AUTHORIZE = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
export const MCP_SCOPE = "clicksy:read";

/** What a grant carries, encrypted by the provider with a key derived from the AI app's own token */
export type GrantProps = {
  sub: string;
  clientId: string;
  clientName: string;
  /** Unix seconds; a grant from before the account's sign-out cutoff is refused */
  grantedAt: number;
  googleAccessToken: string;
  googleAccessTokenExpiresAt: number;
  googleRefreshToken: string;
};

type GoogleTokenReply = { access_token?: string; expires_in?: number; refresh_token?: string; id_token?: string; scope?: string };

/** The AI app's name as it registered it: self-asserted, so cut to plain text for the consent page and activity log */
export function cleanClientName(name: string | undefined): string {
  const plain = (name ?? "").replace(/[^\p{L}\p{N} ._-]/gu, "").trim().slice(0, 40);
  return plain || "AI app";
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function createPkcePair() {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  return { verifier, challenge };
}

// One small server-rendered page with no build step, so its few rules sit inline like the Mac's Picker page
function renderPage(title: string, body: string, headers?: Headers, status = 200): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>
<style>body{font:14px -apple-system,system-ui,sans-serif;margin:0;display:flex;justify-content:center;padding-top:12vh;color:#1f2328}main{width:360px;border:1px solid #d0d7de;border-radius:11px;padding:20px}h1{font-size:17px;margin:0 0 6px}p{color:#57606a;margin:0 0 12px}button{font:inherit;height:34px;padding:0 14px;border-radius:7px;border:1px solid #d0d7de;background:#fff;cursor:pointer}button.primary{background:#4F46E5;border-color:#4F46E5;color:#fff}form{display:flex;gap:8px}</style></head>
<body><main>${body}</main></body></html>`;
  const out = new Headers(headers);
  out.set("Content-Type", "text/html; charset=utf-8");
  // No form-action: browsers apply it to the redirect after the POST, which goes to Google or back to the AI app
  out.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  return new Response(html, { status, headers: out });
}

function redirectTo(location: string, headers?: Headers): Response {
  const out = new Headers(headers);
  out.set("Location", location);
  return new Response(null, { status: 302, headers: out });
}

async function postGoogleToken(fields: Record<string, string>): Promise<{ status: number; reply: GoogleTokenReply }> {
  const res = await fetch(GOOGLE_TOKEN, { method: "POST", body: new URLSearchParams(fields) });
  return { status: res.status, reply: (await res.json().catch(() => ({}))) as GoogleTokenReply };
}

function requireWebClient(env: Env) {
  if (!env.GOOGLE_WEB_CLIENT_ID || !env.GOOGLE_WEB_CLIENT_SECRET) {
    throw new Error("GOOGLE_WEB_CLIENT_ID and GOOGLE_WEB_CLIENT_SECRET must be set for AI app sign-in");
  }
  return { clientId: env.GOOGLE_WEB_CLIENT_ID, clientSecret: env.GOOGLE_WEB_CLIENT_SECRET };
}

/** Sign-in for Claude and ChatGPT: Clicksy's consent page, then Google, then back to the AI app with a Clicksy code */
export function buildOAuthRoutes(getGoogleKey: JWTVerifyGetKey) {
  const routes = new Hono<AppEnv>();

  // A reused, expired or replayed consent or sign-in step is the owner's browser, not a server fault
  routes.onError((err, c) => {
    if (!(err instanceof AuthorizationError)) throw err;
    writeLog("info", "ai app sign-in step refused", { correlationId: c.get("correlationId"), code: err.code });
    return renderPage("Start again", "<h1>This sign-in link has expired</h1><p>Start connecting Clicksy again from your AI app.</p>", undefined, 400);
  });

  routes.get("/authorize", async (c) => {
    const helpers = c.env.OAUTH_PROVIDER;
    const request = await helpers.parseAuthRequest(c.req.raw);
    const consent = await helpers.describeConsent(request);
    const { handle, headers } = await helpers.beginConsent(request);
    const name = escapeHtml(cleanClientName(consent.clientName));
    return renderPage(
      "Connect Clicksy",
      `<h1>Let ${name} use Clicksy?</h1>
<p>${name} will be able to read answers about your studio from the sheets you picked in Clicksy. It cannot change anything.</p>
<p>After you allow it, you sign in with Google. Access goes to ${escapeHtml(consent.redirectHost)}.${consent.redirectIsLoopback ? " That is an app on this computer." : ""}</p>
<form method="post" action="/authorize"><input type="hidden" name="handle" value="${escapeHtml(handle)}">
<button class="primary" name="action" value="allow">Allow and sign in with Google</button><button name="action" value="deny">Cancel</button></form>`,
      headers,
    );
  });

  routes.post("/authorize", async (c) => {
    const helpers = c.env.OAUTH_PROVIDER;
    const { clientId } = requireWebClient(c.env);
    const form = await c.req.formData();
    const handle = String(form.get("handle") ?? "");
    if (form.get("action") !== "allow") {
      const denied = await helpers.denyConsent(c.req.raw, handle);
      return redirectTo(denied.redirectTo, denied.headers);
    }
    const approved = await helpers.approveConsent(c.req.raw, handle, { scope: [MCP_SCOPE] });
    const { verifier, challenge } = await createPkcePair();
    const upstream = await helpers.beginUpstream(approved.request, { data: { verifier }, headers: approved.headers });
    const google = new URL(GOOGLE_AUTHORIZE);
    google.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: new URL("/callback", c.req.url).toString(),
      response_type: "code",
      scope: ["openid", "email", ...REQUIRED_SCOPES].join(" "),
      access_type: "offline",
      prompt: "consent",
      state: upstream.state,
      code_challenge: challenge,
      code_challenge_method: "S256",
    }).toString();
    return redirectTo(google.toString(), upstream.headers);
  });

  routes.get("/callback", async (c) => {
    const helpers = c.env.OAUTH_PROVIDER;
    const correlationId = c.get("correlationId");
    const resumed = await helpers.finishUpstream<{ verifier: string }>(c.req.raw);
    const code = c.req.query("code");
    // Cancelled or refused at Google: the AI app is told, so it stops waiting
    if (!code) return redirectTo(authorizationErrorRedirect(resumed.request, "access_denied", "Google sign-in was cancelled"), resumed.headers);
    const { clientId, clientSecret } = requireWebClient(c.env);
    const { status, reply } = await postGoogleToken({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: new URL("/callback", c.req.url).toString(),
      grant_type: "authorization_code",
      code_verifier: resumed.data.verifier,
    });
    if (status !== 200 || !reply.access_token || !reply.expires_in || !reply.refresh_token || !reply.id_token) {
      writeLog("warn", "google code exchange failed", { correlationId, status });
      return renderPage("Sign-in failed", "<h1>Google sign-in failed</h1><p>Start again from your AI app.</p>", resumed.headers, 400);
    }
    const granted = (reply.scope ?? "").split(" ");
    if (!REQUIRED_SCOPES.every((scope) => granted.includes(scope))) {
      return renderPage("Allow access", "<h1>Clicksy needs file access</h1><p>Allow Clicksy to see the files you picked and its settings, then start again from your AI app.</p>", resumed.headers, 400);
    }
    const sub = await verifyGoogleSub(reply.id_token, getGoogleKey, clientId);
    if (!sub) {
      writeLog("warn", "google id token from code exchange rejected", { correlationId });
      return renderPage("Sign-in failed", "<h1>Google sign-in failed</h1><p>Start again from your AI app.</p>", resumed.headers, 400);
    }
    if (parseList(c.env.DENYLISTED_ACCOUNTS).includes(sub)) {
      writeLog("warn", "denylisted account refused at AI app sign-in", { correlationId, studioId: sub });
      return renderPage("Account suspended", "<h1>This account is suspended</h1>", resumed.headers, 403);
    }
    const client = await helpers.lookupClient(resumed.request.clientId);
    const clientName = cleanClientName(client?.clientName);
    const props: GrantProps = {
      sub,
      clientId: resumed.request.clientId,
      clientName,
      grantedAt: Math.floor(Date.now() / 1000),
      googleAccessToken: reply.access_token,
      googleAccessTokenExpiresAt: Date.now() + reply.expires_in * 1000,
      googleRefreshToken: reply.refresh_token,
    };
    const completed = await helpers.completeAuthorization({
      request: resumed.request,
      userId: await accountKey(sub),
      metadata: { clientName },
      scope: [MCP_SCOPE],
      props,
      revokeExistingGrants: true,
    });
    writeLog("info", "ai app connected", { correlationId, studioId: sub, clientName });
    return redirectTo(completed.redirectTo, resumed.headers);
  });

  return routes;
}

async function verifyGoogleSub(idToken: string, getGoogleKey: JWTVerifyGetKey, clientId: string): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(idToken, getGoogleKey, {
      issuer: ["https://accounts.google.com", "accounts.google.com"],
      audience: clientId,
      algorithms: ["RS256"],
      requiredClaims: ["sub"],
    });
    return payload.sub ?? null;
  } catch (err) {
    // Straight from Google's token endpoint, so a bad token is unexpected but still the sign-in failing, not the service
    if (err instanceof errors.JOSEError && !(err instanceof errors.JWKSTimeout)) return null;
    throw err;
  }
}

/**
 * Keeps each Clicksy access token no longer-lived than the Google token inside it, and refreshes Google on each
 * refresh. Throwing invalid_grant makes the provider revoke the grant: used after "Sign out everywhere", for a
 * suspended account, and when Google no longer honours the refresh token
 */
export async function exchangeGoogleTokens(options: TokenExchangeCallbackOptions<Env>): Promise<TokenExchangeCallbackResult | undefined> {
  const props = options.props as GrantProps;
  const env = options.env;
  if (options.grantType === "authorization_code") {
    return { accessTokenTTL: Math.max(60, Math.floor((props.googleAccessTokenExpiresAt - Date.now()) / 1000) - 60) };
  }
  if (options.grantType !== "refresh_token") throw new OAuthError("unsupported_grant_type", { description: "Only code and refresh grants are allowed" });
  if (await isSignedOut(env, props.sub, props.grantedAt)) {
    throw new OAuthError("invalid_grant", { description: "The owner signed out everywhere. Connect Clicksy again" });
  }
  if (parseList(env.DENYLISTED_ACCOUNTS).includes(props.sub)) {
    throw new OAuthError("invalid_grant", { description: "This account is suspended" });
  }
  const { clientId, clientSecret } = requireWebClient(env);
  const { status, reply } = await postGoogleToken({ grant_type: "refresh_token", refresh_token: props.googleRefreshToken, client_id: clientId, client_secret: clientSecret });
  if (status === 400 || status === 401) {
    throw new OAuthError("invalid_grant", { description: "Google access ended. Connect Clicksy again" });
  }
  if (status !== 200 || !reply.access_token || !reply.expires_in) {
    throw new OAuthError("temporarily_unavailable", { description: "Google could not be reached. Try again", statusCode: 503 });
  }
  const newProps: GrantProps = {
    ...props,
    googleAccessToken: reply.access_token,
    googleAccessTokenExpiresAt: Date.now() + reply.expires_in * 1000,
    googleRefreshToken: reply.refresh_token ?? props.googleRefreshToken,
  };
  return { newProps, accessTokenTTL: Math.max(60, reply.expires_in - 60) };
}
