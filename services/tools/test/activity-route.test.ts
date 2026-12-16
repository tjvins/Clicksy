import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOCAL_APP } from "../src/activity-route";
import { ACCESS_TOKEN_HEADER } from "../src/auth";
import { ACCESS_TOKEN, createFakeGoogle, type FakeGoogle } from "./fake-google";
import { app, buildEnv, signIdToken } from "./helpers";

let google: FakeGoogle;

beforeEach(async () => {
  google = await createFakeGoogle();
  vi.stubGlobal("fetch", google.fetch);
});

afterEach(() => vi.unstubAllGlobals());

const ROW = { time: "2026-03-01T04:30:00.000Z", tool: "getPendingPayments", result: "ok", correlationId: "6f1c1c2e-8d4b-4f53-9a51-3f1f2c9d7a10" };

async function send(body: unknown, headers: Record<string, string> = { [ACCESS_TOKEN_HEADER]: ACCESS_TOKEN }) {
  const init = { method: "POST", headers: { Authorization: `Bearer ${await signIdToken()}`, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) };
  const res = await app.request("/v1/activity", init, buildEnv(), { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as never);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe("POST /v1/activity", () => {
  it("appends queued rows in the order sent, marked as answered on the Mac", async () => {
    const second = { ...ROW, time: "2026-03-01T04:31:00.000Z", tool: "getOverduePayments", correlationId: "0b8e5d1a-2c4f-4e7a-8f3b-5d6c7e8f9a01" };
    const { status, body } = await send({ rows: [ROW, second] });
    expect(status).toBe(200);
    expect(body).toEqual({ appended: 2 });
    expect(google.appended).toEqual([
      ["Time", "App", "Tool", "Result", "Correlation id", "Change"],
      [ROW.time, LOCAL_APP, "getPendingPayments", "ok", ROW.correlationId],
      [second.time, LOCAL_APP, "getOverduePayments", "ok", second.correlationId],
    ]);
  });

  it("refuses more than 100 rows in one call", async () => {
    const { status } = await send({ rows: Array.from({ length: 101 }, () => ROW) });
    expect(status).toBe(400);
    expect(google.appended).toEqual([]);
  });

  it.each([
    ["an unknown tool name", { tool: "=HYPERLINK(\"x\")" }],
    ["a result that is not a status word", { result: "=IMPORTXML(A1)" }],
    ["a correlation id that is not a UUID", { correlationId: "abc" }],
    ["an extra field", { app: "Claude" }],
  ])("refuses %s", async (_label, change) => {
    const { status } = await send({ rows: [{ ...ROW, ...change }] });
    expect(status).toBe(400);
    expect(google.appended).toEqual([]);
  });

  it("needs the Google access token like every tool call", async () => {
    const { status } = await send({ rows: [ROW] }, {});
    expect(status).toBe(401);
  });
});
