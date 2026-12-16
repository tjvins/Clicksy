import { getFieldSpecs, type EntityName } from "./entities";
import type { TabMapping } from "./mapping-profile";
import { isBlank, type Cell } from "./sheet";

const HEADER_SCAN_ROWS = 10;

export function normaliseHeader(header: Cell): string {
  return String(header ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** 1-based row number of the first row that looks like headers: at least two text cells and no numbers */
export function detectHeaderRow(rows: readonly (readonly Cell[])[]): number | null {
  const index = rows.slice(0, HEADER_SCAN_ROWS).findIndex((row) => {
    const filled = row.filter((cell) => !isBlank(cell));
    return filled.length >= 2 && filled.every((cell) => typeof cell === "string" && !/^[\d₹,.\s/-]+$/.test(cell));
  });
  return index === -1 ? null : index + 1;
}

export type FieldSuggestion = { field: string; header: string; confidence: "high" | "medium" };

export type MappingSuggestion = {
  entity: EntityName;
  suggestions: FieldSuggestion[];
  missingRequired: string[];
};

// Each header is used for at most one field; exact synonym matches are claimed before partial ones
export function suggestMapping(entity: EntityName, headers: readonly Cell[]): MappingSuggestion {
  const specs = getFieldSpecs(entity);
  const candidates = headers.map((header) => ({ header: String(header ?? "").trim(), normalised: normaliseHeader(header) }));
  const scored = Object.entries(specs).flatMap(([field, spec]) =>
    candidates.flatMap(({ header, normalised }) => {
      const score = scoreHeader(normalised, field, spec.synonyms);
      return score > 0 ? [{ field, header, score }] : [];
    }),
  );
  scored.sort((a, b) => b.score - a.score);

  const usedHeaders = new Set<string>();
  const suggestions: FieldSuggestion[] = [];
  for (const { field, header, score } of scored) {
    if (usedHeaders.has(header) || suggestions.some((s) => s.field === field)) continue;
    usedHeaders.add(header);
    suggestions.push({ field, header, confidence: score >= 2 ? "high" : "medium" });
  }
  const missingRequired = Object.entries(specs)
    .filter(([field, spec]) => spec.required && !suggestions.some((s) => s.field === field))
    .map(([field]) => field);
  return { entity, suggestions, missingRequired };
}

function scoreHeader(normalised: string, field: string, synonyms: readonly string[]): number {
  if (normalised === "") return 0;
  if (normalised === field.toLowerCase() || synonyms.includes(normalised)) return 2 + longestMatch(normalised, synonyms) / 100;
  const partial = synonyms.filter((synonym) => synonym.length >= 4 && ` ${normalised} `.includes(` ${synonym} `));
  return partial.length > 0 ? 1 + longestMatch(normalised, partial) / 100 : 0;
}

function longestMatch(normalised: string, synonyms: readonly string[]): number {
  return Math.max(0, ...synonyms.filter((s) => normalised.includes(s)).map((s) => s.length));
}

const CREW_FIELDS = ["photographer", "videographer", "crewNames"];

/**
 * A mapping saved before bookings and shoots had crew fields lists none of them, so the owner's "Photographer" column
 * would never be read. Adds each crew field the mapping leaves out when one unmapped header names it exactly
 */
export function addUnmappedCrewColumns(tab: TabMapping, headers: readonly Cell[]): TabMapping {
  if (tab.entity !== "Booking" && tab.entity !== "Event") return tab;
  const mappedHeaders = new Set(Object.values(tab.columns).map(normaliseHeader));
  const normalised = headers.map(normaliseHeader);
  const unmapped = headers.filter((header) => {
    const name = normaliseHeader(header);
    return name !== "" && !mappedHeaders.has(name) && normalised.filter((other) => other === name).length === 1;
  });
  const added = suggestMapping(tab.entity, unmapped).suggestions.filter(
    (suggestion) => CREW_FIELDS.includes(suggestion.field) && suggestion.confidence === "high" && !Object.hasOwn(tab.columns, suggestion.field),
  );
  if (added.length === 0) return tab;
  return { ...tab, columns: { ...tab.columns, ...Object.fromEntries(added.map((suggestion) => [suggestion.field, suggestion.header])) } };
}
