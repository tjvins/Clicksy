import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCESS_TOKEN_HEADER } from "../src/auth";
import { ACCESS_TOKEN, createFakeGoogle } from "./fake-google";
import { app, buildEnv, createMemoryKV, signIdToken, STUDIO_ID } from "./helpers";

const NOW = new Date("2026-03-01T04:30:00Z");
const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubGlobal("fetch", (await createFakeGoogle()).fetch);
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function call(path: string, idToken: string, env: ReturnType<typeof buildEnv>) {
  const headers = { Authorization: `Bearer ${idToken}`, [ACCESS_TOKEN_HEADER]: ACCESS_TOKEN };
  const res = await app.request(path, { method: "POST", headers }, env, ctx as never);
  return { status: res.status, body: (await res.json()) as { error?: { code: string } } };
}

describe("POST /v1/account/sign-out-everywhere", () => {
  it("refuses the same ID token on the next request with 401 SIGNED_OUT", async () => {
    const env = buildEnv();
    const token = await signIdToken({ iat: Math.floor(NOW.getTime() / 1000) - 60 });
    expect((await call("/v1/account/sign-out-everywhere", token, env)).status).toBe(200);
    const next = await call("/v1/jarvis/session", token, env);
    expect(next.status).toBe(401);
    expect(next.body.error?.code).toBe("SIGNED_OUT");
  });

  it("accepts a sign-in made in the same second, even with Google's clock 3 seconds behind", async () => {
    const env = buildEnv();
    await call("/v1/account/sign-out-everywhere", await signIdToken(), env);
    const fresh = await signIdToken({ iat: Math.floor(NOW.getTime() / 1000) - 3 });
    expect((await call("/v1/jarvis/session", fresh, env)).status).toBe(200);
  });

  it("stores only a hash of the Google account id in KV", async () => {
    const kv = createMemoryKV();
    await call("/v1/account/sign-out-everywhere", await signIdToken(), buildEnv({ OAUTH_KV: kv }));
    const keys = [...kv.store.keys()];
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^signout:[0-9a-f]{64}$/);
    expect(keys[0]).not.toContain(STUDIO_ID);
  });

  it("does not affect another account", async () => {
    const env = buildEnv();
    await call("/v1/account/sign-out-everywhere", await signIdToken({ sub: "999" }), env);
    expect((await call("/v1/jarvis/session", await signIdToken(), env)).status).toBe(200);
  });
});
