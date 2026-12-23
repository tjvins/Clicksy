import { z } from "zod";
import { DATE_FORMATS } from "./dates";
import { ENTITY_NAMES, getFieldSpecs, type EntityName } from "./entities";
import { STATUS_SETS } from "./statuses";

/** Each extra tab is read on every general question, so their number is bounded */
export const MAX_OTHER_TABS = 20;

// The JSON stored in the owner's Drive app data folder (ARCHITECTURE section 3.3)
export const tabMappingSchema = z
  .object({
    spreadsheetId: z.string().min(1),
    // The spreadsheet's name for labels; tab names are often just "Sheet1". Optional: mappings saved before S1 have none
    spreadsheetTitle: z.string().min(1).max(200).optional(),
    tab: z.string().min(1),
    entity: z.enum(ENTITY_NAMES as [EntityName, ...EntityName[]]),
    headerRow: z.number().int().min(1),
    columns: z.record(z.string(), z.string().min(1)),
    dateFormat: z.enum(DATE_FORMATS),
    currency: z.literal("INR"),
    structureHash: z.string().regex(/^[0-9a-f]{64}$/),
    // The owner's own status words, confirmed in the mapping review: field -> normalised word -> canonical meaning
    statusWords: z.record(z.string(), z.record(z.string().max(80), z.string())).optional(),
    // The "phOS Team" sheet phOS created and keeps itself (M22); never one of the owner's own tabs
    keptByPhos: z.literal(true).optional(),
  })
  .superRefine((tab, ctx) => {
    const specs = getFieldSpecs(tab.entity);
    for (const field of Object.keys(tab.columns)) {
      if (!Object.hasOwn(specs, field)) ctx.addIssue({ code: "custom", path: ["columns", field], message: `${field} is not a ${tab.entity} field` });
    }
    for (const [field, words] of Object.entries(tab.statusWords ?? {})) {
      const type = Object.hasOwn(specs, field) ? specs[field]?.type : undefined;
      if (typeof type !== "object") {
        ctx.addIssue({ code: "custom", path: ["statusWords", field], message: `${field} is not a ${tab.entity} status field` });
        continue;
      }
      const meanings = Object.keys(STATUS_SETS[type.status]);
      for (const [word, meaning] of Object.entries(words)) {
        if (!meanings.includes(meaning)) ctx.addIssue({ code: "custom", path: ["statusWords", field, word], message: `${meaning} is not a ${type.status} status` });
      }
    }
    for (const [field, spec] of Object.entries(specs)) {
      if (spec.required && !Object.hasOwn(tab.columns, field)) {
        ctx.addIssue({ code: "custom", path: ["columns"], message: `${tab.entity} needs a column for ${field}` });
      }
    }
  });

/**
 * A tab of a picked spreadsheet that holds none of phOS's fixed record kinds. It is still read, as written, for
 * general questions (`queryRows`); optional because mappings saved before M12 have none
 */
export const otherTabSchema = z.object({
  spreadsheetId: z.string().min(1),
  spreadsheetTitle: z.string().min(1).max(200).optional(),
  tab: z.string().min(1),
  headerRow: z.number().int().min(1),
  dateFormat: z.enum(DATE_FORMATS),
});

export const MAX_DOCUMENTS = 20;
export const DOCUMENT_KINDS = ["google_doc", "word", "pdf", "text"] as const;

/** A document in the owner's studio folder, read on demand for questions (M18); optional because older setups have none */
export const documentRefSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{10,128}$/),
  // 200 characters, which is up to 400 UTF-16 units when a name holds emoji
  name: z.string().min(1).max(400),
  kind: z.enum(DOCUMENT_KINDS),
});

export const mappingProfileSchema = z.object({
  version: z.literal(1),
  sheets: z.array(tabMappingSchema),
  otherTabs: z.array(otherTabSchema).max(MAX_OTHER_TABS).optional(),
  documents: z.array(documentRefSchema).max(MAX_DOCUMENTS).optional(),
  timezone: z.string().refine(isKnownTimeZone, "timezone must be an IANA zone such as Asia/Kolkata"),
});

export type TabMapping = z.infer<typeof tabMappingSchema>;
export type OtherTab = z.infer<typeof otherTabSchema>;
export type DocumentRef = z.infer<typeof documentRefSchema>;
type TabPlace = Pick<TabMapping, "spreadsheetId" | "spreadsheetTitle" | "tab">;

/** What the owner sees for a tab: the spreadsheet's name, plus the tab only when that spreadsheet has several mapped tabs */
export function tabLabel(tab: TabPlace, all: readonly TabPlace[]): string {
  if (!tab.spreadsheetTitle) return tab.tab;
  const hasSiblings = all.some((other) => other !== tab && other.spreadsheetId === tab.spreadsheetId && other.tab !== tab.tab);
  return hasSiblings ? `${tab.spreadsheetTitle} › ${tab.tab}` : tab.spreadsheetTitle;
}
export type MappingProfile = z.infer<typeof mappingProfileSchema>;

function isKnownTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    // RangeError is how Intl reports an unknown zone; the schema turns it into a validation failure
    return false;
  }
}
