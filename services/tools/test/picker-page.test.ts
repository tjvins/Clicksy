import { describe, expect, it } from "vitest";
import { app, buildEnv } from "./helpers";

describe("picker page", () => {
  it("serves the page without sign-in, never cached, with a nonce-only script policy", async () => {
    const res = await app.request("/picker", undefined, buildEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const policy = res.headers.get("Content-Security-Policy") ?? "";
    const nonce = /'nonce-([0-9a-f]{32})'/.exec(policy)?.[1];
    expect(nonce).toBeDefined();
    expect(policy).toContain("frame-ancestors 'none'");
    const html = await res.text();
    expect(html.match(/<script nonce="([0-9a-f]+)">/)?.[1]).toBe(nonce);
  });

  it("uses a fresh nonce per response", async () => {
    const policies = await Promise.all([1, 2].map(async () => (await app.request("/picker", undefined, buildEnv())).headers.get("Content-Security-Policy")));
    expect(policies[0]).not.toBe(policies[1]);
  });

  it("only hands picks back to the Mac app's Google redirect scheme", async () => {
    const html = await (await app.request("/picker", undefined, buildEnv())).text();
    expect(html).toContain("^com\\.googleusercontent\\.apps\\.[a-z0-9-]+$");
    expect(html).not.toMatch(/location\.search/);
  });
});
