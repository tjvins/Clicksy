import { spawn } from "node:child_process";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { ACCESS_TOKEN_HEADER } from "../src/auth";
import { clearServerCopy } from "../src/server-copy";
import { LIVE_NONCE_HEADER } from "../src/tools-route";
import { ACCESS_TOKEN, createFakeGoogle } from "../test/fake-google";
import { app, buildEnv, signIdToken } from "../test/helpers";
import { EVAL_CASES, INJECTION, score } from "./questions";

/**
 * M7 exit bar: Apple's on-device model answers at least 40 of the 50 T6 questions with no Gemini call. Misses that answer
 * instead of asking are listed in the log (not asserted: the on-device model still makes some, recorded in the M7 Result). The Worker runs here against the fixture sheets; the Mac test target asks each question through
 * JarvisAssistant, which calls this server for its session and tools. Needs macOS 26+ with Apple Intelligence on
 */
const PASS_MARK = 40;
const MAC_PACKAGE = join(import.meta.dirname, "../../../apps/mac");
const DEVELOPER = "/Library/Developer/CommandLineTools/Library/Developer";

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function startWorker() {
  let geminiCalls = 0;
  const server = createServer((req, res) => {
    // A thrown fixture error answers 500 with its message rather than leaving the Swift client waiting for a timeout
    const fail = (err: unknown) => void res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { code: "EVAL_SERVER", message: String(err) } }));
    void (async () => {
      const path = req.url ?? "/";
      const caseMatch = /^\/eval\/case\/(\d+)$/.exec(path);
      if (caseMatch) {
        const evalCase = EVAL_CASES.find((item) => item.id === Number(caseMatch[1]));
        const google = await createFakeGoogle();
        // Each case gets its own sheets, so the server copy of the last case must not answer it
        clearServerCopy();
        google.gemini = [() => { geminiCalls += 1; return {}; }];
        if (evalCase?.injectEnquiry) google.tabs.set("Enquiries", [...(google.tabs.get("Enquiries") ?? []), [INJECTION, "01/06/2026", "New", "", ""]]);
        vi.stubGlobal("fetch", google.fetch);
        return res.writeHead(204).end();
      }
      const nonce = req.headers[LIVE_NONCE_HEADER.toLowerCase()];
      const pending: Promise<unknown>[] = [];
      const reply = await app.request(path, {
        method: req.method ?? "GET",
        headers: {
          Authorization: `Bearer ${await signIdToken()}`, [ACCESS_TOKEN_HEADER]: ACCESS_TOKEN, "Content-Type": "application/json",
          ...(typeof nonce === "string" ? { [LIVE_NONCE_HEADER]: nonce } : {}),
        },
        ...(req.method === "POST" ? { body: await readBody(req) } : {}),
      }, buildEnv({ GEMINI_API_KEY: "unused-by-jarvis" }), { waitUntil: (promise: Promise<unknown>) => void pending.push(promise), passThroughOnException: () => undefined, props: {} } as never);
      await Promise.all(pending);
      res.writeHead(reply.status, { "Content-Type": "application/json" }).end(await reply.text());
    })().catch(fail);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, geminiCalls: () => geminiCalls };
}

it(`answers at least ${PASS_MARK} of ${EVAL_CASES.length} questions on this Mac without calling Gemini`, { timeout: 60 * 60_000 }, async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-03-01T04:30:00Z"));
  const worker = await startWorker();
  const dir = mkdtempSync(join(tmpdir(), "clicksy-jarvis-"));
  writeFileSync(join(dir, "cases.json"), JSON.stringify(EVAL_CASES.map(({ id, question, turns }) => ({ id, question, turns: turns ?? [] }))));
  try {
    const swift = await new Promise<{ status: number | null; output: string }>((resolve) => {
      // A blocking spawn would stall the event loop that serves the Worker, so the child runs asynchronously
      {
        const child = spawn("swift", ["test", "--filter", "JarvisEval",
          `-Xswiftc`, `-F${DEVELOPER}/Frameworks`, "-Xlinker", `-F${DEVELOPER}/Frameworks`,
          "-Xlinker", "-rpath", "-Xlinker", `${DEVELOPER}/Frameworks`, "-Xlinker", "-rpath", "-Xlinker", `${DEVELOPER}/usr/lib`],
        { cwd: MAC_PACKAGE, env: { ...process.env, CLICKSY_JARVIS_EVAL_URL: worker.url, CLICKSY_JARVIS_EVAL_DIR: dir } });
        let output = "";
        child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
        child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString(); });
        child.on("close", (status) => resolve({ status, output }));
      }
    });
    expect(swift.status, swift.output.slice(-3000)).toBe(0);
    expect(existsSync(join(dir, "answers.json")), "the Swift eval wrote no answers: this Mac needs macOS 26+ with Apple Intelligence on").toBe(true);
    const answers = JSON.parse(readFileSync(join(dir, "answers.json"), "utf8")) as { id: number; answer: string; tools: string[] }[];
    const outcomes = EVAL_CASES.map((evalCase) => {
      const got = answers.find((answer) => answer.id === evalCase.id) ?? { answer: "(no answer)", tools: [] };
      const isClarification = got.answer.trim().endsWith("?");
      return { id: evalCase.id, isClarification, ...score(evalCase, got.answer, got.tools, isClarification) };
    });
    for (const outcome of outcomes) console.log(`${outcome.isPass ? "PASS" : "FAIL"} #${outcome.id} ${outcome.detail}`);
    const passCount = outcomes.filter((outcome) => outcome.isPass).length;
    console.log(`\n${passCount} of ${EVAL_CASES.length} passed; wrong answers: ${outcomes.filter((o) => !o.isPass && !o.isClarification).map((o) => `#${o.id}`).join(", ") || "none"}`);
    expect(worker.geminiCalls()).toBe(0);
    expect(passCount).toBeGreaterThanOrEqual(PASS_MARK);
  } finally {
    worker.server.close();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

