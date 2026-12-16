import { ENTITY_FIELDS, type EntityName } from "../entities";
import type { TabMapping } from "../mapping-profile";
import type { NormalisedTab } from "../normalise";
import { buildTabQuality, type TabQuality } from "../quality";
import { viewRecords, type BookingRecord, type CrewRecord, type EnquiryRecord, type EventRecord, type MilestoneRecord, type PaymentRecord, type ProjectRecord } from "../rules/records";

export type ClientRecord = { name: string; phone: string | null; email: string | null; externalRef: string | null };
export type TaskRecord = { title: string; dueDate: string | null; status: "open" | "done" | null; clientName: string | null };

export type TabRef = { spreadsheetId: string; tab: string; entity: EntityName };
export type RemapNeeded = TabRef & { missingHeaders: string[]; duplicateHeaders: string[] };

/** Every record Clicksy derived from the mapped tabs it read for one request, plus what it could not read */
export type StudioData = {
  clients: ClientRecord[];
  bookings: BookingRecord[];
  events: EventRecord[];
  crew: CrewRecord[];
  payments: PaymentRecord[];
  milestones: MilestoneRecord[];
  projects: ProjectRecord[];
  enquiries: EnquiryRecord[];
  tasks: TaskRecord[];
  sources: TabRef[];
  quality: TabQuality[];
  remap: RemapNeeded[];
};

const COLLECTION_OF = {
  Client: "clients",
  Booking: "bookings",
  Event: "events",
  CrewAssignment: "crew",
  Payment: "payments",
  PaymentMilestone: "milestones",
  Project: "projects",
  Enquiry: "enquiries",
  Task: "tasks",
} as const satisfies Record<EntityName, keyof StudioData>;

export function createStudioData(): StudioData {
  return { clients: [], bookings: [], events: [], crew: [], payments: [], milestones: [], projects: [], enquiries: [], tasks: [], sources: [], quality: [], remap: [] };
}

/** Adds one normalised tab's records to the matching collection and its data-quality issues to the report */
export function addNormalisedTab(data: StudioData, tab: TabMapping, normalised: NormalisedTab): void {
  const fields = Object.keys(ENTITY_FIELDS[tab.entity]);
  const collection = data[COLLECTION_OF[tab.entity]] as unknown[];
  collection.push(...viewRecords<Record<string, unknown>>(normalised.records, fields));
  data.sources.push({ spreadsheetId: tab.spreadsheetId, tab: tab.tab, entity: tab.entity });
  data.quality.push(buildTabQuality(tab, normalised));
}

export function addRemapNeeded(data: StudioData, tab: TabMapping, missingHeaders: string[], duplicateHeaders: string[]): void {
  data.remap.push({ spreadsheetId: tab.spreadsheetId, tab: tab.tab, entity: tab.entity, missingHeaders, duplicateHeaders });
}
