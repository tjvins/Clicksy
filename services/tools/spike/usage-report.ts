/**
 * S3 cost report: reads the Worker's log lines (from `wrangler tail --format json`, saved to a file) and prints Gemini's
 * tokens per question and per Live minute, and their cost in rupees at the prices given. Prices are arguments, never
 * constants here: they are Google's, and they change.
 *
 *   node spike/usage-report.ts tail.jsonl --input-usd 1.5 --cached-usd 0.15 --output-usd 9 --live-in-usd 3 --live-out-usd 12 \
 *     --live-text-in-usd 0.5 --live-text-out-usd 2 --inr 90
 *   (prices in US dollars per million tokens; Live text covers its prompt, sheet map and tool results)
 */
import { readFileSync } from "node:fs";

type UsageLine = { message: string; kind?: string; geminiCalls?: number; geminiPrompt?: number; geminiCached?: number; geminiOutput?: number; geminiThoughts?: number; micSeconds?: number; usageByModality?: Record<string, number> };

function readPrices(args: string[]) {
  const read = (flag: string) => {
    const value = Number(args[args.indexOf(flag) + 1]);
    if (!args.includes(flag) || !Number.isFinite(value) || value < 0) throw new Error(`Give ${flag} <number>`);
    return value;
  };
  return { input: read("--input-usd"), cached: read("--cached-usd"), output: read("--output-usd"), liveIn: read("--live-in-usd"), liveOut: read("--live-out-usd"), liveTextIn: read("--live-text-in-usd"), liveTextOut: read("--live-text-out-usd"), inr: read("--inr") };
}

/** `wrangler tail --format json` writes each event as pretty-printed JSON, one after another, so events are split by depth */
function splitEvents(text: string): string[] {
  const events: string[] = [];
  let depth = 0;
  let start = -1;
  let isInString = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (isInString) {
      if (char === "\\") i += 1;
      else if (char === '"') isInString = false;
    } else if (char === '"') isInString = true;
    else if (char === "{") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) events.push(text.slice(start, i + 1));
    }
  }
  return events;
}

/** Each event holds the console lines the Worker logged; only the usage lines are kept */
function readUsageLines(path: string): UsageLine[] {
  return splitEvents(readFileSync(path, "utf8")).flatMap((raw) => {
    const event = JSON.parse(raw) as { logs?: { message?: unknown[] }[] };
    return (event.logs ?? []).flatMap((log) => (log.message ?? []).flatMap((message) => {
      if (typeof message !== "string" || !message.startsWith("{")) return [];
      const parsed = JSON.parse(message) as UsageLine;
      return parsed.message === "gemini usage" || parsed.message === "live session metered" ? [parsed] : [];
    }));
  });
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

function report(path: string, prices: ReturnType<typeof readPrices>): void {
  const lines = readUsageLines(path);
  const rupees = (usd: number) => Math.round(usd * prices.inr * 100) / 100;
  for (const kind of ["ask", "drop", "setup"]) {
    const rows = lines.filter((line) => line.message === "gemini usage" && line.kind === kind);
    if (rows.length === 0) continue;
    const costs = rows.map((row) => {
      const cached = row.geminiCached ?? 0;
      const fresh = (row.geminiPrompt ?? 0) - cached;
      return rupees((fresh * prices.input + cached * prices.cached + ((row.geminiOutput ?? 0) + (row.geminiThoughts ?? 0)) * prices.output) / 1_000_000);
    });
    const prompts = rows.map((row) => row.geminiPrompt ?? 0);
    console.log(`${kind}: ${rows.length} | prompt tokens median ${median(prompts)} | cached share ${Math.round((100 * rows.reduce((sum, row) => sum + (row.geminiCached ?? 0), 0)) / Math.max(1, prompts.reduce((a, b) => a + b, 0)))}% | cost median ₹${median(costs)}, max ₹${Math.max(...costs)}, mean ₹${Math.round((100 * costs.reduce((a, b) => a + b, 0)) / costs.length) / 100}`);
  }
  const sessions = lines.filter((line) => line.message === "live session metered");
  if (sessions.length === 0) return;
  const minutes = sessions.reduce((sum, session) => sum + (session.micSeconds ?? 0), 0) / 60;
  const total = (key: string) => sessions.reduce((sum, session) => sum + (session.usageByModality?.[key] ?? 0), 0);
  const [audioIn, audioOut, textIn, textOut] = [total("inAudio"), total("outAudio"), total("inText"), total("outText")];
  const cost = rupees((audioIn * prices.liveIn + audioOut * prices.liveOut + textIn * prices.liveTextIn + textOut * prices.liveTextOut) / 1_000_000);
  console.log(`live: ${sessions.length} sessions | ${Math.round(minutes * 10) / 10} metered minutes | audio tokens in ${audioIn}, out ${audioOut} | text tokens in ${textIn}, out ${textOut} | ₹${cost} in all, ₹${minutes > 0 ? Math.round((100 * cost) / minutes) / 100 : 0} per metered minute`);
}

const [path, ...flags] = process.argv.slice(2);
try {
  if (!path) throw new Error("Give the saved tail file first");
  report(path, readPrices(flags));
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
