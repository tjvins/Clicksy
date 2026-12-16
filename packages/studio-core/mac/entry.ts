import "./prelude";
import {
  answerWithTool,
  buildJarvisSession,
  buildStudioData,
  describeIssues,
  fenceSheetData,
  findTool,
  mappingProfileSchema,
  presentForModel,
  tabRange,
  tabsBySpreadsheet,
  TabTooLargeError,
  todayInTimeZone,
  ENTITY_NAMES,
  type Cell,
  type MappingProfile,
} from "../src/index";

/**
 * The Mac's local studio copy runs every tool through this file in JavaScriptCore: the same studio-core code the
 * Worker runs, so no calculation is written twice. Every call takes and returns JSON text
 */
type Reply = { ok: true; value: unknown } | { ok: false; code: string; message: string };
/** One spreadsheet of the copy: its mapped tabs and Google's batchGet reply for them, untouched so no cell is re-typed */
type CopySpreadsheet = { spreadsheetId: string; tabs: string[]; batchGet: { valueRanges?: { values?: Cell[][] }[] } };

let copy: { profile: MappingProfile; rows: Map<string, Cell[][]> } | null = null;

const NONCE = /^[0-9a-f]{32}$/;

function fail(code: string, message: string): string {
  return JSON.stringify({ ok: false, code, message } satisfies Reply);
}

function succeed(value: unknown): string {
  return JSON.stringify({ ok: true, value } satisfies Reply);
}

function parseProfile(value: unknown): MappingProfile | null {
  const parsed = mappingProfileSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** The mapping file's text: checked, and turned into one batched read per spreadsheet */
function readPlan(text: string): string {
  let raw: unknown = null;
  try {
    raw = JSON.parse(text);
  } catch {
    // Same owner-facing problem as a schema mismatch
  }
  const profile = parseProfile(raw);
  if (!profile) return fail("MAPPING_INVALID", "Your sheet setup could not be read. Review it again in Settings");
  const reads = [...tabsBySpreadsheet(profile, ENTITY_NAMES)].map(([spreadsheetId, tabs]) => ({
    spreadsheetId,
    tabs: tabs.map((tab) => tab.tab),
    ranges: tabs.map((tab) => tabRange(tab.tab)),
  }));
  return succeed({ timezone: profile.timezone, reads });
}

function loadCopy(text: string): string {
  const input = JSON.parse(text) as { profile: unknown; spreadsheets: CopySpreadsheet[] };
  const profile = parseProfile(input.profile);
  if (!profile) return fail("MAPPING_INVALID", "Your sheet setup could not be read. Review it again in Settings");
  const rows = new Map<string, Cell[][]>();
  for (const { spreadsheetId, tabs, batchGet } of input.spreadsheets) {
    // As the Worker reads a batchGet: a range Google returned no values for is an empty tab
    tabs.forEach((tab, index) => rows.set(`${spreadsheetId}|${tab}`, batchGet.valueRanges?.[index]?.values ?? []));
  }
  copy = { profile, rows };
  return succeed({ tabs: rows.size });
}

async function runTool(text: string): Promise<string> {
  const request = JSON.parse(text) as { name: string; input: unknown; now: string; nonce: string };
  if (!copy) return fail("NO_COPY", "There is no studio copy on this Mac yet");
  if (!NONCE.test(request.nonce)) return fail("INVALID_INPUT", "Session id is not valid");
  const tool = findTool(request.name);
  if (!tool) return fail("TOOL_NOT_FOUND", "No such tool");
  const input = tool.input.safeParse(request.input);
  if (!input.success) return fail("INVALID_INPUT", describeIssues(input.error));
  const { profile, rows } = copy;
  try {
    const data = await buildStudioData(profile, tool.entities, (tab) => rows.get(`${tab.spreadsheetId}|${tab.tab}`) ?? []);
    const answer = answerWithTool(tool, data, input.data, { today: todayInTimeZone(profile.timezone, new Date(request.now)) });
    return succeed({ ...answer, modelResult: fenceSheetData(request.nonce, presentForModel(answer.result)) });
  } catch (err) {
    if (err instanceof TabTooLargeError) return fail(err.code, err.message);
    throw err;
  }
}

function jarvisSession(text: string): string {
  const request = JSON.parse(text) as { now: string; nonce: string };
  if (!copy) return fail("NO_COPY", "There is no studio copy on this Mac yet");
  if (!NONCE.test(request.nonce)) return fail("INVALID_INPUT", "Session id is not valid");
  const { timezone } = copy.profile;
  return succeed(buildJarvisSession(request.nonce, todayInTimeZone(timezone, new Date(request.now)), timezone));
}

(globalThis as Record<string, unknown>).ClicksyCore = { readPlan, loadCopy, runTool, jarvisSession };
