import { defineConfig } from "vitest/config";
import { workersStub } from "../vitest.config";

// Live evaluations only (real Gemini, or the on-device model on this Mac), so never part of `pnpm test` or `pnpm check`.
// EVAL picks one: unset runs live.eval.ts (Gemini), `jarvis` runs jarvis.eval.ts
const which = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.EVAL === "jarvis" ? "jarvis" : "live";
export default defineConfig({
  resolve: workersStub.resolve,
  test: { include: [`eval/${which}.eval.ts`], setupFiles: ["test/setup.ts"], testTimeout: 60_000, server: workersStub.server },
});
