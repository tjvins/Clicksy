import { getFieldSpecs, type EntityName } from "./entities";
import type { TabMapping } from "./mapping-profile";
import type { FieldValue, NormalisedRecord, NormalisedTab } from "./normalise";

export type QualityIssue =
  | { kind: "rejected_row"; row: number; reasons: string[]; columns: string[] }
  | { kind: "possible_duplicate"; fields: string[]; rows: number[] }
  | { kind: "same_name"; name: string; rows: number[] }
  | { kind: "missing_values"; field: string; rows: number[] }
  | { kind: "unreadable_value"; row: number; field: string; reason: string };

export type TabQuality = { spreadsheetId: string; tab: string; acceptedCount: number; issues: QualityIssue[] };

// Rows that agree on all these fields are probably the same record entered twice
const DUPLICATE_KEYS: Record<EntityName, string[]> = {
  Client: ["phone"],
  Booking: ["bookingRef"],
  Event: ["clientName", "date", "start"],
  TeamMember: ["phone"],
  CrewAssignment: ["eventDate", "crewName", "clientName"],
  Payment: ["clientName", "date", "amount"],
  PaymentMilestone: ["clientName", "name"],
  Project: ["clientName", "bookingRef"],
  Enquiry: ["phone"],
  Task: ["title", "dueDate"],
};

export function buildTabQuality(tab: TabMapping, normalised: NormalisedTab): TabQuality {
  const records = normalised.records;
  const issues: QualityIssue[] = [
    ...normalised.rejected.map((rejected): QualityIssue => ({ kind: "rejected_row", ...rejected })),
    ...findDuplicates(records, DUPLICATE_KEYS[tab.entity]),
    ...(tab.entity === "Client" ? findSameNameClients(records) : []),
    ...findMissingValues(records, tab),
    ...normalised.cleared.map((cleared): QualityIssue => ({ kind: "unreadable_value", ...cleared })),
  ];
  return { spreadsheetId: tab.spreadsheetId, tab: tab.tab, acceptedCount: records.length, issues };
}

function findDuplicates(records: NormalisedRecord[], fields: string[]): QualityIssue[] {
  const groups = groupRows(records, (record) => {
    const key = fields.map((field) => record.values[field] ?? null);
    return key.some((value) => value === null) ? null : JSON.stringify(key);
  });
  return [...groups.values()].filter((rows) => rows.length > 1).map((rows) => ({ kind: "possible_duplicate", fields, rows }));
}

// Two clients with one name and different or unknown phones make "how much does Priya owe?" ambiguous
function findSameNameClients(records: NormalisedRecord[]): QualityIssue[] {
  const byName = new Map<string, { name: string; rows: number[]; phones: Set<FieldValue> }>();
  for (const record of records) {
    const name = String(record.values.name);
    const key = name.toLowerCase().replace(/\s+/g, " ");
    const group = byName.get(key) ?? { name, rows: [], phones: new Set() };
    group.rows.push(record.row);
    group.phones.add(record.values.phone ?? null);
    byName.set(key, group);
  }
  return [...byName.values()]
    .filter((group) => group.rows.length > 1 && (group.phones.size > 1 || group.phones.has(null)))
    .map((group) => ({ kind: "same_name", name: group.name, rows: group.rows }));
}

function findMissingValues(records: NormalisedRecord[], tab: TabMapping): QualityIssue[] {
  const specs = getFieldSpecs(tab.entity);
  return Object.keys(tab.columns)
    .filter((field) => !specs[field]?.required)
    .map((field) => ({ field, rows: records.filter((record) => record.values[field] === null).map((record) => record.row) }))
    .filter(({ rows }) => rows.length > 0)
    .map(({ field, rows }) => ({ kind: "missing_values", field, rows }));
}

function groupRows(records: NormalisedRecord[], keyOf: (record: NormalisedRecord) => string | null): Map<string, number[]> {
  const groups = new Map<string, number[]>();
  for (const record of records) {
    const key = keyOf(record);
    if (key === null) continue;
    groups.set(key, [...(groups.get(key) ?? []), record.row]);
  }
  return groups;
}
