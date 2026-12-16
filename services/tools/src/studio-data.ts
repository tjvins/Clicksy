import {
  addNormalisedTab,
  addUnmappedCrewColumns,
  addRemapNeeded,
  checkStructure,
  createStudioData,
  mappingProfileSchema,
  normaliseTab,
  tabLabel,
  type EntityName,
  type MappingProfile,
  type StudioData,
  type TabMapping,
} from "@clicksy/studio-core";
import { AppError } from "./errors";
import { batchReadRanges, MAX_TAB_ROWS, readAppDataFile, tabRows } from "./google";

/** Saved by the Mac app's mapping review (M2) in the owner's Drive app data folder */
export const MAPPING_FILE = "clicksy-mapping.json";

export async function readMappingProfile(token: string): Promise<MappingProfile> {
  const text = await readAppDataFile(token, MAPPING_FILE);
  if (text === null) throw new AppError(409, "MAPPING_MISSING", "Finish setup: confirm which sheets Clicksy reads");
  const parsed = mappingProfileSchema.safeParse(parseJson(text));
  if (!parsed.success) throw new AppError(409, "MAPPING_INVALID", "Your sheet setup could not be read. Review it again in Settings");
  return parsed.data;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // A corrupt file is the same owner-facing problem as a schema mismatch: the schema rejects null
    return null;
  }
}

/** Reads only the tabs mapped to the given entities, one batched call per spreadsheet, all spreadsheets in parallel */
export async function loadStudioData(token: string, profile: MappingProfile, entities: readonly EntityName[]): Promise<StudioData> {
  const tabs = profile.sheets.filter((tab) => entities.includes(tab.entity));
  const bySpreadsheet = new Map<string, TabMapping[]>();
  for (const tab of tabs) bySpreadsheet.set(tab.spreadsheetId, [...(bySpreadsheet.get(tab.spreadsheetId) ?? []), tab]);
  const reads = await Promise.all(
    [...bySpreadsheet].map(async ([spreadsheetId, sheetTabs]) => {
      const values = await batchReadRanges(token, spreadsheetId, sheetTabs.map((tab) => tabRows(tab.tab, MAX_TAB_ROWS + 1)));
      return sheetTabs.map((tab, index) => ({ tab, rows: values[index] ?? [] }));
    }),
  );
  const data = createStudioData();
  for (const { tab, rows } of reads.flat()) await addTab(data, tab, tabLabel(tab, profile.sheets), rows);
  return data;
}

async function addTab(data: StudioData, tab: TabMapping, name: string, rows: Parameters<typeof normaliseTab>[0]): Promise<void> {
  // A cut-off read would under-count money, so an oversized tab stops the answer instead
  if (rows.length > MAX_TAB_ROWS) throw new AppError(422, "TAB_TOO_LARGE", `${name} has more than 10,000 rows. Move older rows to an archive tab`);
  const structure = await checkStructure(tab, rows[tab.headerRow - 1] ?? []);
  if (structure.status === "needs_remap") {
    addRemapNeeded(data, tab, name, structure.missingHeaders, structure.duplicateHeaders);
    return;
  }
  addNormalisedTab(data, tab, name, normaliseTab(rows, addUnmappedCrewColumns(tab, rows[tab.headerRow - 1] ?? [])));
}
