import { errors, generateKeyPair, SignJWT } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp, CORRELATION_HEADER } from "../src/app";
import type { Env } from "../src/env";
import { app, buildEnv, CLIENT_ID, signIdToken, STUDIO_ID } from "./helpers";

const UUID = /^[0-9a-f-]{36}$/;

afterEach(() => {
  vi.restoreAllMocks();
});

app.post("/v1/live/token", (c) => c.json({ studioId: c.get("studioId") }));
app.post("/v1/live/token", (c) => c.json({ studioId: c.get("studioId") }));

async function call(path: string, token: string | null, env: Partial<Env> = {}, body?: unknown, target = app) {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await target.request(path, { method: "POST", headers, body: JSON.stringify(body ?? {}) }, buildEnv(env));
  const json = (await res.json()) as { studioId?: string; error?: { code: string; correlationId: string } };
  return { res, json };
}

function expectError(result: Awaited<ReturnType<typeof call>>, status: number, code: string) {
  expect(result.res.status).toBe(status);
  expect(result.json.error?.code).toBe(code);
  expect(result.json.error?.correlationId).toMatch(UUID);
  expect(result.json.error?.correlationId).toBe(result.res.headers.get(CORRELATION_HEADER));
}

describe("Google ID token verification", () => {
  it("accepts a valid token and uses its sub as the studio id", async () => {
    const { res, json } = await call("/v1/live/token", await signIdToken());
    expect(res.status).toBe(200);
    expect(json.studioId).toBe(STUDIO_ID);
  });

  it("accepts the bare accounts.google.com issuer", async () => {
    const { res } = await call("/v1/live/token", await signIdToken({ iss: "accounts.google.com" }));
    expect(res.status).toBe(200);
  });

  it("rejects a missing token with 401", async () => {
    expectError(await call("/v1/live/token", null), 401, "UNAUTHENTICATED");
  });

  it("rejects an expired token with 401", async () => {
    const expired = await signIdToken({ exp: Math.floor(Date.now() / 1000) - 120 });
    expectError(await call("/v1/live/token", expired), 401, "UNAUTHENTICATED");
  });

  it("rejects a token for another client id with 401", async () => {
    expectError(await call("/v1/live/token", await signIdToken({ aud: "other-app.apps.googleusercontent.com" })), 401, "UNAUTHENTICATED");
  });

  it("rejects a token from another issuer with 401", async () => {
    expectError(await call("/v1/live/token", await signIdToken({ iss: "https://evil.example.com" })), 401, "UNAUTHENTICATED");
  });

  it("rejects a token whose payload was tampered with 401", async () => {
    const [header, , signature] = (await signIdToken()).split(".");
    const forgedPayload = Buffer.from(JSON.stringify({ sub: "attacker", aud: "x", iss: "https://accounts.google.com" })).toString("base64url");
    expectError(await call("/v1/live/token", `${header}.${forgedPayload}.${signature}`), 401, "UNAUTHENTICATED");
  });

  it("rejects a token signed by a key Google does not publish with 401", async () => {
    const { privateKey } = await generateKeyPair("RS256");
    expectError(await call("/v1/live/token", await signIdToken({}, privateKey)), 401, "UNAUTHENTICATED");
  });

  it("accepts a lowercase bearer scheme", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const res = await app.request("/v1/live/token", { method: "POST", headers: { Authorization: `bearer ${await signIdToken()}` } }, buildEnv());
    expect(res.status).toBe(200);
  });

  it("rejects an HS256 token even when it carries valid claims", async () => {
    const forged = await new SignJWT({ sub: STUDIO_ID, aud: CLIENT_ID, iss: "https://accounts.google.com" })
      .setProtectedHeader({ alg: "HS256", kid: "google-test" })
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode("a-guessable-shared-secret-of-32-bytes"));
    expectError(await call("/v1/live/token", forged), 401, "UNAUTHENTICATED");
  });

  it("rejects an unsigned alg none token", async () => {
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const unsigned = `${encode({ alg: "none" })}.${encode({ sub: STUDIO_ID, aud: CLIENT_ID, iss: "https://accounts.google.com", exp: 9999999999 })}.`;
    expectError(await call("/v1/live/token", unsigned), 401, "UNAUTHENTICATED");
  });

  it("returns 500, not 401, when Google's key endpoint fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failingKeys = async () => {
      throw new errors.JOSEError("Expected 200 OK from the JSON Web Key Set HTTP response");
    };
    const outageApp = buildApp(failingKeys);
    outageApp.post("/v1/live/token", (c) => c.json({}));
    expectError(await call("/v1/live/token", await signIdToken(), {}, undefined, outageApp), 500, "INTERNAL");
  });

  it("returns 500 when Google's key endpoint times out", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const slowKeys = async () => {
      throw new errors.JWKSTimeout();
    };
    const outageApp = buildApp(slowKeys);
    outageApp.post("/v1/live/token", (c) => c.json({}));
    expectError(await call("/v1/live/token", await signIdToken(), {}, undefined, outageApp), 500, "INTERNAL");
  });

  it("ignores a studio id sent in the request body", async () => {
    const { json } = await call("/v1/live/token", await signIdToken(), {}, { studioId: "someone-else", sub: "someone-else" });
    expect(json.studioId).toBe(STUDIO_ID);
  });

  it("fails closed with 500 when no client ids are configured", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expectError(await call("/v1/live/token", await signIdToken(), { GOOGLE_CLIENT_IDS: "" }), 500, "INTERNAL");
  });
});

describe("denylist", () => {
  it("refuses a denylisted account with 403", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expectError(await call("/v1/live/token", await signIdToken(), { DENYLISTED_ACCOUNTS: `999, ${STUDIO_ID}` }), 403, "ACCOUNT_SUSPENDED");
  });

  it("lets other accounts through when the denylist is set", async () => {
    const { res } = await call("/v1/live/token", await signIdToken(), { DENYLISTED_ACCOUNTS: "999" });
    expect(res.status).toBe(200);
  });
});

describe("rate limits", () => {
  it("returns 429 when the ask limiter refuses, keyed by the studio id", async () => {
    const limit = vi.fn(async () => ({ success: false }));
    expectError(await call("/v1/ask", await signIdToken(), { ASK_RATE_LIMITER: { limit } }), 429, "RATE_LIMITED");
    expect(limit).toHaveBeenCalledWith({ key: STUDIO_ID });
  });

  it("returns 429 when the live token limiter refuses", async () => {
    const limit = async () => ({ success: false });
    expectError(await call("/v1/live/token", await signIdToken(), { LIVE_TOKEN_RATE_LIMITER: { limit } }), 429, "RATE_LIMITED");
  });

  it("does not count unauthenticated requests against a studio", async () => {
    const limit = vi.fn(async () => ({ success: true }));
    await call("/v1/ask", null, { ASK_RATE_LIMITER: { limit } });
    expect(limit).not.toHaveBeenCalled();
  });
});
