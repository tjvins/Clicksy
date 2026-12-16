import { defineConfig } from "vitest/config";

// Live evaluation only: calls the real Gemini API, so it is never part of `pnpm test` or `pnpm check`
export default defineConfig({ test: { include: ["eval/live.eval.ts"], testTimeout: 60_000 } });
