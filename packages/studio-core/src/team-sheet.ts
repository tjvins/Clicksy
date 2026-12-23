import type { MappingProfile, TabMapping } from "./mapping-profile";
import { hashHeaderRow } from "./structure";

/*
 * The "phOS Team" sheet (M22): the crew list phOS keeps in the owner's Google Drive for studios that keep no team tab.
 * phOS creates it on the first confirmed addTeamMember and adds it to the mapping, so every reader picks it up like any
 * other team tab
 */

export const PHOS_TEAM_TITLE = "phOS Team";
export const PHOS_TEAM_HEADERS = ["Name", "Phone", "Role", "Status"] as const;
/** Stands in for the spreadsheet id while the sheet does not exist yet; apply creates the sheet and swaps the real id in */
export const NEW_TEAM_SHEET_ID = "new-phos-team";

export async function buildPhosTeamTab(spreadsheetId: string, tab: string): Promise<TabMapping> {
  return {
    spreadsheetId,
    spreadsheetTitle: PHOS_TEAM_TITLE,
    tab,
    entity: "TeamMember",
    headerRow: 1,
    columns: { name: "Name", phone: "Phone", role: "Role", status: "Status" },
    dateFormat: "DD/MM/YYYY",
    currency: "INR",
    structureHash: await hashHeaderRow([...PHOS_TEAM_HEADERS]),
    keptByPhos: true,
  };
}

export function findPhosTeamTab(profile: MappingProfile): TabMapping | null {
  return profile.sheets.find((sheet) => sheet.keptByPhos === true) ?? null;
}

/**
 * The profile with the phOS Team tab in it, replacing an earlier one, and the same spreadsheet set up again as an owner
 * tab (the owner moved it into the studio folder), so it is never read twice
 */
export function withPhosTeamTab(profile: MappingProfile, tab: TabMapping): MappingProfile {
  return { ...profile, sheets: [...profile.sheets.filter((sheet) => sheet.keptByPhos !== true && sheet.spreadsheetId !== tab.spreadsheetId), tab] };
}
