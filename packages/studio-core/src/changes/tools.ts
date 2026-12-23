import { z } from "zod";
import type { CalendarDate } from "../dates";
import { ENTITY_FIELDS, ENTITY_NAMES, getFieldSpecs, type EntityName, type FieldType } from "../entities";
import { normaliseHeader } from "../headers";
import { tabLabel, type MappingProfile, type OtherTab, type TabMapping } from "../mapping-profile";
import type { Cell } from "../sheet";
import type { ChangeFields } from "./fields";
import { buildPhosTeamTab, findPhosTeamTab, NEW_TEAM_SHEET_ID, PHOS_TEAM_TITLE } from "../team-sheet";
import { planCancel, planCreate, planCreateRow, planUpdate, planUpdateRow, type ChangePlan, type Refusal } from "./plan";

type Rows = Cell[][];

/** The tab a change reads and writes: values (UNFORMATTED_VALUE) and the same range with FORMULA rendering */
export type ChangeTabRead = { rows: Rows; formulas: Rows };
export type ChangeTabPlace = { spreadsheetId: string; tab: string; headerRow: number };
export type ReadChangeTab = (place: ChangeTabPlace) => Promise<ChangeTabRead>;

/** A plan with the tab it was made from, so apply can find the new row's place and check what it wrote */
export type PlannedChange = { plan: ChangePlan; place: ChangeTabPlace | null; read: ChangeTabRead | null };

type Target = { kind: "entity"; entity: EntityName; sheet?: string | undefined } | { kind: "row"; tab: string } | { kind: "phos_team" };

type ChangeToolDefinition<S extends z.ZodType> = {
  name: string;
  /** Written for the AI: what the owner asks for, never how to work out a value */
  description: string;
  input: S;
  target: (input: z.infer<S>) => Target;
  plan: (input: z.infer<S>, sheet: { mapping?: TabMapping; other?: OtherTab; name: string; read: ChangeTabRead }) => Promise<ChangePlan>;
};

export type ChangeTool = ChangeToolDefinition<z.ZodType>;

function defineChangeTool<S extends z.ZodType>(tool: ChangeToolDefinition<S>): ChangeTool {
  return tool as unknown as ChangeTool;
}

const WORDS = "exactly as the owner said it";
const sheetName = z.string().trim().min(1).max(200).optional().describe("Tab or spreadsheet name, only when the owner keeps several tabs of this kind");
const who = z.string().trim().min(1).max(200).describe("Which record: client name, phone or booking ref, exactly as the owner said it");
const onDate = z.iso.date().optional().describe("YYYY-MM-DD date of the record, only to tell several records of one client apart");
const values = z.record(z.string().min(1).max(200), z.string().max(500)).refine((entries) => Object.keys(entries).length <= 30, "at most 30 fields");

function describeType(type: FieldType): string {
  if (typeof type === "object") return `${type.status} status, in the owner's own word`;
  switch (type) {
    case "money":
      return `amount in rupees ${WORDS} (20000, 20,000 or 1.5 lakh); never worked out`;
    case "date":
      return "date as YYYY-MM-DD";
    case "time":
      return "time as HH:MM, 24-hour";
    case "phone":
      return `phone number ${WORDS}`;
    case "email":
      return "email address";
    case "text":
      return `text ${WORDS}`;
  }
}

/** One field per entity column, each a string: the planner checks and converts them, so the model never formats a value */
function fieldsSchema(entity: EntityName) {
  const shape = Object.fromEntries(
    Object.entries(getFieldSpecs(entity)).map(([field, spec]) => [field, z.string().trim().min(1).max(500).optional().describe(`${describeType(spec.type)}${spec.required ? "; needed for a new record" : ""}`)]),
  );
  return z.strictObject(shape);
}

function definedFields(fields: Record<string, string | undefined>): ChangeFields {
  return Object.fromEntries(Object.entries(fields).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

function sheetOf(sheet: { mapping?: TabMapping; name: string; read: ChangeTabRead }) {
  if (!sheet.mapping) throw new Error("a record change was planned without a mapped tab");
  return { mapping: sheet.mapping, name: sheet.name, ...sheet.read };
}

function rowSheetOf(sheet: { other?: OtherTab; name: string; read: ChangeTabRead }) {
  if (!sheet.other) throw new Error("a row change was planned without a read-as-written tab");
  return { tab: sheet.other, name: sheet.name, ...sheet.read };
}

const ADD_WORDS: Partial<Record<EntityName, { name: string; what: string }>> = {
  Booking: { name: "addBooking", what: "Propose a new booking" },
  Payment: { name: "addPayment", what: "Propose recording a payment received, such as \"Record ₹20,000 from Priya today\"" },
  Client: { name: "addClient", what: "Propose a new client" },
  Enquiry: { name: "addEnquiry", what: "Propose a new enquiry or lead" },
  Event: { name: "addEvent", what: "Propose a new shoot or function" },
  CrewAssignment: { name: "addCrewAssignment", what: "Propose assigning a crew member to a shoot" },
  Task: { name: "addTask", what: "Propose a new task or to-do" },
};

const PROPOSE_NOTE = "Nothing is saved: the owner reviews it on screen and taps Confirm.";

function addTool(entity: EntityName, words: { name: string; what: string }): ChangeTool {
  return defineChangeTool({
    name: words.name,
    description: `${words.what}. ${PROPOSE_NOTE}`,
    input: z.strictObject({ sheet: sheetName, fields: fieldsSchema(entity) }),
    target: (input) => ({ kind: "entity", entity, sheet: input.sheet }),
    plan: (input, sheet) => planCreate(sheetOf(sheet), definedFields(input.fields)),
  });
}

const entityName = z.enum(ENTITY_NAMES as [EntityName, ...EntityName[]]);
const STAGE_FIELDS = Object.entries(ENTITY_FIELDS.Project).filter(([, spec]) => typeof spec.type === "object").map(([field]) => field) as [string, ...string[]];

export const CHANGE_TOOLS: readonly ChangeTool[] = [
  ...Object.entries(ADD_WORDS).map(([entity, words]) => addTool(entity as EntityName, words)),
  // Always the phOS Team sheet, created on the first confirmed add, so a studio needs no team tab of its own (M22)
  defineChangeTool({
    name: "addTeamMember",
    description: `Propose adding a crew or team member, with their WhatsApp number, to the team list phOS keeps, such as "Add Sundar to my team, 98765 43210". ${PROPOSE_NOTE}`,
    input: z.strictObject({ fields: fieldsSchema("TeamMember") }),
    target: () => ({ kind: "phos_team" }),
    plan: (input, sheet) => planCreate(sheetOf(sheet), definedFields(input.fields)),
  }),
  defineChangeTool({
    name: "updateRecord",
    description: `Propose changing fields of one existing record (a client's phone, a booking's date or venue, an enquiry's status). Field names are the record kind's fields, values ${WORDS}. ${PROPOSE_NOTE}`,
    input: z.strictObject({ entity: entityName, who, date: onDate, sheet: sheetName, fields: values }),
    target: (input) => ({ kind: "entity", entity: input.entity, sheet: input.sheet }),
    plan: (input, sheet) => planUpdate(sheetOf(sheet), { who: input.who, ...(input.date ? { date: input.date as CalendarDate } : {}) }, input.fields),
  }),
  defineChangeTool({
    name: "updateStage",
    description: `Propose moving a job to a new stage status, such as "editing is done for Meera". ${PROPOSE_NOTE}`,
    input: z.strictObject({ who, date: onDate, sheet: sheetName, stage: z.enum(STAGE_FIELDS).describe("Which stage of the job"), status: z.string().trim().min(1).max(80).describe(`The stage's new status ${WORDS}`) }),
    target: (input) => ({ kind: "entity", entity: "Project", sheet: input.sheet }),
    plan: (input, sheet) => planUpdate(sheetOf(sheet), { who: input.who, ...(input.date ? { date: input.date as CalendarDate } : {}) }, { [input.stage]: input.status }),
  }),
  defineChangeTool({
    name: "cancelRecord",
    description: `Propose cancelling a booking, marking an enquiry lost, or marking a team member inactive (they left), in its own status column. A row is never removed. ${PROPOSE_NOTE}`,
    input: z.strictObject({ entity: entityName, who, date: onDate, sheet: sheetName }),
    target: (input) => ({ kind: "entity", entity: input.entity, sheet: input.sheet }),
    plan: (input, sheet) => planCancel(sheetOf(sheet), { who: input.who, ...(input.date ? { date: input.date as CalendarDate } : {}) }),
  }),
  defineChangeTool({
    name: "addRow",
    description: `Propose a new row in one of the owner's other tabs (read as written), with values by the tab's own column names. ${PROPOSE_NOTE}`,
    input: z.strictObject({ tab: z.string().trim().min(1).max(200), values }),
    target: (input) => ({ kind: "row", tab: input.tab }),
    plan: (input, sheet) => planCreateRow(rowSheetOf(sheet), input.values),
  }),
  defineChangeTool({
    name: "updateRow",
    description: `Propose changing cells of one row in one of the owner's other tabs: the row whose matchColumn reads matchValue. ${PROPOSE_NOTE}`,
    input: z.strictObject({ tab: z.string().trim().min(1).max(200), matchColumn: z.string().trim().min(1).max(200), matchValue: z.string().trim().min(1).max(200), values }),
    target: (input) => ({ kind: "row", tab: input.tab }),
    plan: (input, sheet) => planUpdateRow(rowSheetOf(sheet), { header: input.matchColumn, value: input.matchValue }, input.values),
  }),
];

export function findChangeTool(name: string): ChangeTool | undefined {
  return CHANGE_TOOLS.find((tool) => tool.name === name);
}

/** Change tools as Gemini sees them; never added to the read registry, MCP or Full Jarvis */
export const CHANGE_TOOL_DECLARATIONS = CHANGE_TOOLS.map((tool) => {
  const { $schema: _dialect, ...parameters } = z.toJSONSchema(tool.input, { io: "input", unrepresentable: "any" });
  return { name: tool.name, description: tool.description, parametersJsonSchema: parameters };
});

function matchesName(query: string, names: readonly string[]): boolean {
  const key = normaliseHeader(query);
  return names.some((name) => normaliseHeader(name) === key);
}

/** The one tab the change targets, or why not: none of that kind, or several and the owner must say which */
async function resolveTarget(profile: MappingProfile, target: Target): Promise<Refusal | { mapping?: TabMapping; other?: OtherTab; name: string }> {
  if (target.kind === "phos_team") return { mapping: findPhosTeamTab(profile) ?? (await buildPhosTeamTab(NEW_TEAM_SHEET_ID, "Team")), name: PHOS_TEAM_TITLE };
  if (target.kind === "row") {
    const others = profile.otherTabs ?? [];
    const other = others.find((tab) => matchesName(target.tab, [tab.tab, tabLabel(tab, others)]));
    if (!other) return { kind: "no_tab", message: `phOS reads no tab called '${target.tab}'. Its other tabs are ${others.map((tab) => tabLabel(tab, others)).join(", ") || "none"}` };
    return { other, name: tabLabel(other, others) };
  }
  const all = profile.sheets.filter((sheet) => sheet.entity === target.entity);
  // A team change with no tab named goes to the phOS Team list, the one phOS keeps and reads first (M22)
  const kept = target.entity === "TeamMember" && target.sheet === undefined ? all.filter((sheet) => sheet.keptByPhos === true) : [];
  const tabs = kept.length === 1 ? kept : all;
  const label = (tab: TabMapping) => tabLabel(tab, profile.sheets);
  const chosen = target.sheet === undefined ? tabs : tabs.filter((tab) => matchesName(target.sheet as string, [tab.tab, label(tab), tab.spreadsheetTitle ?? ""]));
  if (tabs.length === 0) return { kind: "no_tab", message: `No sheet set up in phOS holds ${target.entity} records` };
  if (chosen.length === 1) return { mapping: chosen[0] as TabMapping, name: label(chosen[0] as TabMapping) };
  const names = tabs.map(label);
  return { kind: "choose_tab", tabs: names, message: `Several tabs hold these records: ${names.join(", ")}. Say which one` };
}

/** Plans one change tool's input against a fresh read of its tab. Writes nothing */
export async function planChange(tool: ChangeTool, input: unknown, profile: MappingProfile, readTab: ReadChangeTab): Promise<PlannedChange> {
  const resolved = await resolveTarget(profile, tool.target(input));
  if ("kind" in resolved) return { plan: resolved, place: null, read: null };
  const source = resolved.mapping ?? resolved.other;
  if (!source) throw new Error("a resolved change tab has neither a mapping nor an other tab");
  const place = { spreadsheetId: source.spreadsheetId, tab: source.tab, headerRow: source.headerRow };
  const read = await readTab(place);
  return { plan: await tool.plan(input, { ...resolved, read }), place, read };
}
