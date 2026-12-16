import { afterEach, describe, expect, it, vi } from "vitest";
import { CORRELATION_HEADER } from "../src/app";
import type { Env } from "../src/env";
import { app, buildEnv } from "./helpers";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function request(path: string, env: Partial<Env> = {}, init?: RequestInit) {
  return app.request(path, init, buildEnv(env));
}

afterEach(() => vi.restoreAllMocks());

describe("health and readiness", () => {
  it("health returns 200 with a correlation id header", async () => {
    const res = await request("/health");
    expect(res.status).toBe(200);
    expect(res.headers.get(CORRELATION_HEADER)).toMatch(UUID);
  });

  it("ready returns 503 naming the gemini key when it is unset", async () => {
    const res = await request("/ready");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "not_ready", failing: ["gemini_api_key"] });
  });

  it("ready names the client ids when none are configured", async () => {
    const res = await request("/ready", { GEMINI_API_KEY: "test-key", GOOGLE_CLIENT_IDS: " " });
    expect(await res.json()).toEqual({ status: "not_ready", failing: ["google_client_ids"] });
  });

  it("ready names the Google web client when AI app sign-in is not set up", async () => {
    const res = await request("/ready", { GEMINI_API_KEY: "test-key", GOOGLE_WEB_CLIENT_SECRET: "" });
    expect(await res.json()).toEqual({ status: "not_ready", failing: ["google_web_client"] });
  });

  it("ready returns 200 when the gemini key is set", async () => {
    const res = await request("/ready", { GEMINI_API_KEY: "test-key" });
    expect(await res.json()).toEqual({ status: "ready" });
    expect(res.status).toBe(200);
  });
});

describe("correlation id", () => {
  it("ignores a client-supplied correlation id", async () => {
    const res = await request("/health", {}, { headers: { [CORRELATION_HEADER]: "client-chosen-id" } });
    expect(res.headers.get(CORRELATION_HEADER)).toMatch(UUID);
  });
});

describe("error shape", () => {
  it("unknown route returns the 404 error shape with the header's correlation id", async () => {
    const res = await request("/nope");
    const body = (await res.json()) as { error: { code: string; correlationId: string } };
    expect(res.status).toBe(404);
    expect(body.error.code).toBe("NOT_FOUND");
    expect(body.error.correlationId).toBe(res.headers.get(CORRELATION_HEADER));
  });

});

describe("unhandled errors", () => {
  app.get("/__test/throw", () => {
    throw new Error("internal detail with ya29.secretvalue");
  });

  it("returns a generic 500 with no internal message or stack", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await request("/__test/throw");
    const text = await res.text();
    expect(res.status).toBe(500);
    expect(text).not.toContain("internal detail");
    expect(JSON.parse(text).error.correlationId).toBe(res.headers.get(CORRELATION_HEADER));
  });

  it("logs the error with correlation id and redacts tokens in the message", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    await request("/__test/throw");
    const entry = JSON.parse(String(log.mock.calls[0]?.[0]));
    expect(entry.correlationId).toMatch(UUID);
    expect(entry.error).not.toContain("ya29.secretvalue");
  });
});

describe("request logging", () => {
  it("logs one JSON line per request with correlation id and status", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const res = await request("/health");
    const entry = JSON.parse(String(log.mock.calls[0]?.[0]));
    expect(entry).toMatchObject({ message: "request", status: 200, path: "/health" });
    expect(entry.correlationId).toBe(res.headers.get(CORRELATION_HEADER));
  });
});
