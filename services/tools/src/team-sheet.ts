import { buildPhosTeamTab, mappingProfileSchema, PHOS_TEAM_HEADERS, PHOS_TEAM_TITLE, withPhosTeamTab, type MappingProfile, type TabMapping } from "@phos/studio-core";
import { AppError } from "./errors";
import { batchReadRanges, cellRange, createTaggedSpreadsheet, downloadFile, findAppDataFile, findTaggedSpreadsheet, readSpreadsheetInfo, replaceFileContent, writeCells } from "./google";
import { MAPPING_FILE } from "./studio-data";

const TEAM_ROLE = "team";

/**
 * The phOS Team sheet for the first confirmed addTeamMember (M22): the one phOS created before (a lost mapping entry is
 * found again by its tag), else a new one in the owner's Drive with its header row, then added to the mapping file so
 * the Worker and the Mac's local copy both read it. Runs only on apply, after the owner tapped Confirm
 */
export async function preparePhosTeamSheet(token: string, profile: MappingProfile): Promise<{ profile: MappingProfile; tab: TabMapping }> {
  const spreadsheetId = (await findTaggedSpreadsheet(token, TEAM_ROLE)) ?? (await createTaggedSpreadsheet(token, PHOS_TEAM_TITLE, TEAM_ROLE));
  const [tabName] = (await readSpreadsheetInfo(token, spreadsheetId)).tabs;
  if (!tabName) throw new AppError(502, "TEAM_SHEET_UNREADABLE", "phOS could not open its Team sheet in your Google Drive. Nothing was saved");
  await writeHeaderIfEmpty(token, spreadsheetId, tabName);
  const tab = await buildPhosTeamTab(spreadsheetId, tabName);
  const updated = withPhosTeamTab(profile, tab);
  await saveMapping(token, updated);
  return { profile: updated, tab };
}

async function writeHeaderIfEmpty(token: string, spreadsheetId: string, tab: string): Promise<void> {
  const [[header = []] = []] = await batchReadRanges(token, spreadsheetId, [cellRange(tab, "A1:D1")]);
  if (header.some((cell) => cell !== null && cell !== "")) return;
  const columns = ["A", "B", "C", "D"];
  await writeCells(token, spreadsheetId, PHOS_TEAM_HEADERS.map((value, index) => ({ range: cellRange(tab, `${columns[index]}1`), value })));
}

/** The mapping is re-read just before writing so a setup the owner confirmed meanwhile is kept, only the Team tab added */
async function saveMapping(token: string, profile: MappingProfile): Promise<void> {
  const file = await findAppDataFile(token, MAPPING_FILE);
  if (!file) throw new AppError(409, "MAPPING_MISSING", "Finish setup: confirm which sheets phOS reads");
  const current = mappingProfileSchema.safeParse(parseJson(await downloadFile(token, file.id)));
  const team = profile.sheets.find((sheet) => sheet.keptByPhos === true);
  if (!current.success || !team) throw new AppError(409, "MAPPING_INVALID", "Your sheet setup could not be read. Review it again in Settings");
  await replaceFileContent(token, file.id, JSON.stringify(withPhosTeamTab(current.data, team)));
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // A corrupt file is refused by the schema like any other unreadable setup
    return null;
  }
}
