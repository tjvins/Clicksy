import { CHANGE_TOOLS, MCP_TOOLS } from "@phos/studio-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { presentForModel } from "@phos/studio-core";
import { ACCESS_TOKEN_HEADER } from "../src/auth";
import type { Env } from "../src/env";
import { ACCESS_TOKEN, createFakeGoogle, type FakeGoogle } from "./fake-google";
import { ledgerFor, readBillingSettings } from "../src/billing/meter";
import { app, buildEnv, signIdToken, STUDIO_ID, WEB_CLIENT_ID, worker } from "./helpers";

const ORIGIN = "https://tools.phos.test";
const CLAUDE_REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const CHATGPT_REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect";
const NOW = new Date("2026-03-01T04:30:00Z");
const VERIFIER = "phos-test-verifier-0123456789abcdefghijklmnopqrstuv";

let google: FakeGoogle;
let env: Env;
let googleTokenCalls: URLSearchParams[];
const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.spyOn(console, "log").mockImplementation(() => {});
  google = await createFakeGoogle();
  googleTokenCalls = [];
  env = buildEnv();
  // Requests through the full Worker get the provider's real helpers
  delete (env as Partial<Env>).OAUTH_PROVIDER;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "oauth2.googleapis.com" || url.pathname !== "/token") return google.fetch(input, init);
    const fields = new URLSearchParams(String(init?.body));
    googleTokenCalls.push(fields);
    if (fields.get("client_secret") !== "test-web-client-secret") return Response.json({ error: "invalid_client" }, { status: 401 });
    const idToken = await signIdToken({ aud: WEB_CLIENT_ID });
    const scope = "openid email https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.appdata https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/spreadsheets";
    return Response.json({ access_token: ACCESS_TOKEN, expires_in: 3599, refresh_token: "1//google-refresh", id_token: idToken, scope });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function send(path: string, init: RequestInit = {}) {
  return worker.fetch(new Request(`${ORIGIN}${path}`, init), env, ctx as never);
}

function cookiesFrom(res: Response, jar: Map<string, string>) {
  for (const line of res.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const [name, ...value] = (pair ?? "").split("=");
    if (name) jar.set(name.trim(), value.join("="));
  }
  return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
}

async function challengeFor(verifier: string) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return btoa(String.fromCharCode(...digest)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Claude's side up to Google: register, open consent, allow */
async function startSignIn(clientName = "Claude", redirect = CLAUDE_REDIRECT) {
  const registered = await send("/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: clientName, redirect_uris: [redirect], token_endpoint_auth_method: "none" }),
  });
  expect(registered.status).toBe(201);
  const { client_id: clientId } = (await registered.json()) as { client_id: string };
  const jar = new Map<string, string>();
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirect,
    state: "claude-state",
    scope: "clicksy:read",
    code_challenge: await challengeFor(VERIFIER),
    code_challenge_method: "S256",
    resource: `${ORIGIN}/mcp`,
  });
  const consent = await send(`/authorize?${query}`);
  expect(consent.status).toBe(200);
  const html = await consent.text();
  const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1] ?? "";
  const allowed = await send("/authorize", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookiesFrom(consent, jar) },
    body: new URLSearchParams({ handle, action: "allow" }),
  });
  expect(allowed.status).toBe(302);
  const toGoogle = new URL(allowed.headers.get("Location") ?? "");
  expect(toGoogle.hostname).toBe("accounts.google.com");
  return { clientId, html, handle, jar, consent, allowed, toGoogle };
}

/** The whole connection: sign-in, Google callback, code for phOS tokens */
async function connect(clientName = "Claude", redirect = CLAUDE_REDIRECT) {
  const { clientId, html, jar, allowed, toGoogle } = await startSignIn(clientName, redirect);
  const back = await send(`/callback?${new URLSearchParams({ code: "google-code", state: toGoogle.searchParams.get("state") ?? "" })}`, {
    headers: { Cookie: cookiesFrom(allowed, jar) },
  });
  expect(back.status).toBe(302);
  const toClaude = new URL(back.headers.get("Location") ?? "");
  expect(toClaude.searchParams.get("state")).toBe("claude-state");
  const tokens = await send("/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: toClaude.searchParams.get("code") ?? "",
      redirect_uri: redirect,
      client_id: clientId,
      code_verifier: VERIFIER,
      resource: `${ORIGIN}/mcp`,
    }),
  });
  expect(tokens.status).toBe(200);
  return { html, clientId, ...((await tokens.json()) as { access_token: string; refresh_token: string }) };
}

async function rpc(token: string, method: string, params: Record<string, unknown> = {}) {
  const res = await send("/mcp", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = res.status === 200 ? ((await res.json()) as { result?: Record<string, unknown>; error?: { message: string } }) : null;
  return { status: res.status, result: body?.result, headers: res.headers };
}

async function signOutEverywhereFromMac() {
  const idToken = await signIdToken({ iat: Math.floor(Date.now() / 1000) - 30 });
  const res = await send("/v1/account/sign-out-everywhere", { method: "POST", headers: { Authorization: `Bearer ${idToken}`, [ACCESS_TOKEN_HEADER]: ACCESS_TOKEN } });
  expect(res.status).toBe(200);
}

async function fromMac(method: string, path: string, claims: Record<string, unknown> = {}) {
  const idToken = await signIdToken({ iat: Math.floor(Date.now() / 1000) - 30, ...claims });
  return send(path, { method, headers: { Authorization: `Bearer ${idToken}`, [ACCESS_TOKEN_HEADER]: ACCESS_TOKEN } });
}

describe("MCP connector", () => {
  it("shows the AI app's name on the consent page and signs in through Google with PKCE and offline access", async () => {
    const { html } = await connect();
    expect(html).toContain("Let Claude use phOS?");
    expect(googleTokenCalls[0]?.get("grant_type")).toBe("authorization_code");
    expect(googleTokenCalls[0]?.get("code_verifier")).toBeTruthy();
  });

  it("keeps the Google tokens out of KV in readable form", async () => {
    await connect();
    const stored = [...(env.OAUTH_KV as unknown as { store: Map<string, string> }).store.values()].join("\n");
    expect(stored).not.toContain(ACCESS_TOKEN);
    expect(stored).not.toContain("1//google-refresh");
    expect(stored).not.toContain("112233445566778899000");
  });

  it("lists the 21 read-only tools and no write or Mac-only tool", async () => {
    const { access_token: token } = await connect();
    const { result } = await rpc(token, "tools/list");
    const tools = (result?.tools ?? []) as { name: string; annotations: { readOnlyHint: boolean } }[];
    expect(tools.map((tool) => tool.name).sort()).toEqual(MCP_TOOLS.map((tool) => tool.name).sort());
    expect(tools.every((tool) => tool.annotations.readOnlyHint)).toBe(true);
    expect(tools.some((tool) => /^(record|update|create|delete|mark)/i.test(tool.name))).toBe(false);
  });

  it("lists no change tool and refuses a change tool called by name, writing nothing", async () => {
    const { access_token: token } = await connect();
    const listed = ((await rpc(token, "tools/list")).result?.tools ?? []) as { name: string }[];
    expect(listed.some((tool) => CHANGE_TOOLS.some((change) => change.name === tool.name))).toBe(false);
    const { result } = await rpc(token, "tools/call", { name: "addPayment", arguments: { fields: { clientName: "Meera Iyer", amount: "20000" } } });
    expect(result?.isError).toBe(true);
    expect(String((result?.content as { text: string }[])[0]?.text)).toMatch(/^No such tool/);
    expect(google.writes).toEqual([]);
  });

  it("lists no WhatsApp sending and refuses it called by name", async () => {
    const { access_token: token } = await connect();
    const listed = ((await rpc(token, "tools/list")).result?.tools ?? []) as { name: string }[];
    expect(listed.some((tool) => /whatsapp/i.test(tool.name))).toBe(false);
    const { result } = await rpc(token, "tools/call", { name: "sendWhatsAppText", arguments: { number: "919876543210", text: "Hi" } });
    expect(result?.isError).toBe(true);
    expect(String((result?.content as { text: string }[])[0]?.text)).toMatch(/^No such tool/);
    const direct = await send("/v1/whatsapp/send", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-WhatsApp-Session": "3d21b54b-1640-4c3f-9a51-3f1f2c9d7a10", "X-WhatsApp-Key": "openwa-studio-key" }, body: JSON.stringify({ number: "919876543210", text: "Hi" }) });
    expect(direct.status).toBe(401);
  });

  it("tells the AI app how to use the figures when it connects", async () => {
    const { access_token: token } = await connect();
    const { result } = await rpc(token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude", version: "1" } });
    expect(String(result?.instructions)).toContain("Never add, subtract or total amounts yourself");
  });

  it("answers overdue payments with the same figures as the Mac app, fenced as data", async () => {
    const { access_token: token } = await connect();
    const { result } = await rpc(token, "tools/call", { name: "getOverduePayments", arguments: {} });
    const text = String((result?.content as { text: string }[])[0]?.text);
    const fenced = /^<sheet-data-([0-9a-f]{32})>\n([\s\S]*)\n<\/sheet-data-\1>$/.exec(text);
    expect(fenced).not.toBeNull();
    const mac = await send("/v1/tools/getOverduePayments", {
      method: "POST",
      headers: { Authorization: `Bearer ${await signIdToken()}`, [ACCESS_TOKEN_HEADER]: ACCESS_TOKEN },
    });
    const macBody = (await mac.json()) as { result: unknown };
    expect(JSON.parse(fenced?.[2] ?? "{}").result).toEqual(presentForModel(macBody.result));
  });

  it("keeps answering through the 3-day grace after a plan ends, then stops", async () => {
    await (await ledgerFor(env, STUDIO_ID)).creditYearly(await readBillingSettings(env));
    const askOverdue = async () => {
      const { access_token: token } = await connect();
      const { result } = await rpc(token, "tools/call", { name: "getOverduePayments", arguments: {} });
      return { isError: result?.isError === true, text: String((result?.content as { text: string }[])[0]?.text) };
    };
    vi.setSystemTime(new Date("2027-03-03T04:30:00Z"));
    expect((await askOverdue()).isError).toBe(false);
    vi.setSystemTime(new Date("2027-03-04T04:30:00Z"));
    const refused = await askOverdue();
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/^Your plan has ended\. Renew to keep using phOS \(PLAN_ENDED, id [0-9a-f-]{36}\)$/);
  });

  it("names the AI app in the activity log", async () => {
    const { access_token: token } = await connect("ChatGPT", CHATGPT_REDIRECT);
    await rpc(token, "tools/call", { name: "getPendingPayments", arguments: {} });
    await vi.waitFor(() => expect(google.appended.some((row) => row[1] === "ChatGPT" && row[2] === "getPendingPayments")).toBe(true));
  });

  it("refuses a call without a phOS token", async () => {
    const res = await send("/mcp", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(res.status).toBe(401);
  });

  it("refuses the grant with 401 after Sign out everywhere, and its refresh token too", async () => {
    const { access_token: token, refresh_token: refresh, clientId } = await connect();
    vi.setSystemTime(new Date(NOW.getTime() + 60_000));
    await signOutEverywhereFromMac();
    expect((await rpc(token, "tools/list")).status).toBe(401);
    const keys = [...(env.OAUTH_KV as unknown as { store: Map<string, string> }).store.keys()];
    expect(keys.filter((key) => key.startsWith("grant:"))).toEqual([]);
    const refreshed = await send("/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh, client_id: clientId }),
    });
    expect(refreshed.status).toBe(400);
  });

  it("lists Claude and ChatGPT as connected AI apps for the Mac's Integrations card", async () => {
    await connect("Claude");
    vi.setSystemTime(new Date(NOW.getTime() + 1_000));
    await connect("ChatGPT", CHATGPT_REDIRECT);
    const res = await fromMac("GET", "/v1/account/ai-apps");
    expect(res.status).toBe(200);
    const { apps } = (await res.json()) as { apps: { kind: string; name: string; connectedAt: number }[] };
    expect(apps.map((item) => [item.kind, item.name])).toEqual([["chatgpt", "ChatGPT"], ["claude", "Claude"]]);
  });

  it("disconnecting Claude makes Claude's next call fail with 401 while ChatGPT keeps working", async () => {
    const claude = await connect("Claude");
    const chatgpt = await connect("ChatGPT", CHATGPT_REDIRECT);
    const res = await fromMac("DELETE", "/v1/account/ai-apps/claude");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ disconnected: 1 });
    expect((await rpc(claude.access_token, "tools/list")).status).toBe(401);
    expect((await rpc(chatgpt.access_token, "tools/list")).status).toBe(200);
    const refreshed = await send("/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: claude.refresh_token, client_id: claude.clientId }),
    });
    expect(refreshed.status).toBe(400);
  });

  it("does not let one account disconnect another account's AI apps", async () => {
    const claude = await connect("Claude");
    const res = await fromMac("DELETE", "/v1/account/ai-apps/claude", { sub: "999" });
    expect(await res.json()).toEqual({ disconnected: 0 });
    expect((await rpc(claude.access_token, "tools/list")).status).toBe(200);
  });

  it("sorts a grant by its redirect host, not the name the app gave itself", async () => {
    const impostor = await connect("Claude", "https://evil.example/callback");
    const res = await fromMac("GET", "/v1/account/ai-apps");
    const { apps } = (await res.json()) as { apps: { kind: string }[] };
    expect(apps.map((item) => item.kind)).toEqual(["other"]);
    expect(await (await fromMac("DELETE", "/v1/account/ai-apps/claude")).json()).toEqual({ disconnected: 0 });
    expect((await rpc(impostor.access_token, "tools/list")).status).toBe(200);
  });

  it("rejects an unknown AI app kind with 400", async () => {
    expect((await fromMac("DELETE", "/v1/account/ai-apps/gemini")).status).toBe(400);
  });

  it("refuses a grant issued before the sign-out cutoff even if it was not deleted", async () => {
    const { access_token: token } = await connect();
    vi.setSystemTime(new Date(NOW.getTime() + 60_000));
    // Straight to the app with the stand-in helpers: only the cutoff is recorded, the grant stays in KV
    const idToken = await signIdToken({ iat: Math.floor(Date.now() / 1000) - 30 });
    await app.request("/v1/account/sign-out-everywhere", { method: "POST", headers: { Authorization: `Bearer ${idToken}`, [ACCESS_TOKEN_HEADER]: ACCESS_TOKEN } }, buildEnv({ OAUTH_KV: env.OAUTH_KV }), ctx as never);
    const { status, headers } = await rpc(token, "tools/list");
    expect(status).toBe(401);
    expect(headers.get("WWW-Authenticate")).toContain("signed out everywhere");
  });

  it("refuses a suspended account at /mcp and on refresh", async () => {
    const { access_token: token, refresh_token: refresh, clientId } = await connect();
    env = { ...env, DENYLISTED_ACCOUNTS: "112233445566778899000" };
    expect((await rpc(token, "tools/list")).status).toBe(403);
    const refreshed = await send("/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh, client_id: clientId }),
    });
    expect(refreshed.status).toBe(400);
  });

  it("tells the AI app when the owner cancels at Google", async () => {
    const { toGoogle, jar, allowed } = await startSignIn();
    const back = await send(`/callback?${new URLSearchParams({ error: "access_denied", state: toGoogle.searchParams.get("state") ?? "" })}`, {
      headers: { Cookie: cookiesFrom(allowed, jar) },
    });
    expect(back.status).toBe(302);
    const toClaude = new URL(back.headers.get("Location") ?? "");
    expect(`${toClaude.origin}${toClaude.pathname}`).toBe(CLAUDE_REDIRECT);
    expect(toClaude.searchParams.get("error")).toBe("access_denied");
  });

  it("shows a start-again page, not a server error, when a consent step is reused", async () => {
    const { handle, jar, consent } = await startSignIn();
    const again = await send("/authorize", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookiesFrom(consent, jar) },
      body: new URLSearchParams({ handle, action: "allow" }),
    });
    expect(again.status).toBe(400);
    expect(await again.text()).toContain("Start connecting phOS again");
  });

  it("refreshes the Google token when the AI app refreshes its own", async () => {
    const { refresh_token: refresh, clientId } = await connect();
    const refreshed = await send("/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh, client_id: clientId }),
    });
    expect(refreshed.status).toBe(200);
    expect(googleTokenCalls.at(-1)?.get("grant_type")).toBe("refresh_token");
    const { access_token: token } = (await refreshed.json()) as { access_token: string };
    expect((await rpc(token, "tools/list")).status).toBe(200);
  });
});
