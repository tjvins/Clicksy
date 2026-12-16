import { defineConfig } from "vitest/config";

// The OAuth provider imports `cloudflare:workers`, which exists only in the Workers runtime; the provider is bundled
// inline so the alias reaches it
export const workersStub = {
  resolve: { alias: { "cloudflare:workers": new URL("./test/cloudflare-workers.ts", import.meta.url).pathname } },
  server: { deps: { inline: ["@cloudflare/workers-oauth-provider"] } },
};

export default defineConfig({
  resolve: workersStub.resolve,
  test: { include: ["test/**/*.test.ts"], setupFiles: ["test/setup.ts"], server: workersStub.server },
});
