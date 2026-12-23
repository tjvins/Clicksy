import { ENTITY_FIELDS, type EntityName } from "../entities";
import type { TabMapping } from "../mapping-profile";
import type { NormalisedTab } from "../normalise";
import { buildTabQuality, type TabQuality } from "../quality";
import type { RawTab } from "../sheet-map";
import { viewRecords, type BookingRecord, type CrewRecord, type EnquiryRecord, type EventRecord, type MilestoneRecord, type PaymentRecord, type ProjectRecord } from "../rules/records";

export type ClientRecord = { name: string; phone: string | null; email: string | null; externalRef: string | null };
/** `isKeptByPhos`: from the "phOS Team" sheet, which wins over the owner's own team tab for the same person */
export type TeamMemberRecord = { name: string; phone: string | null; role: string | null; status: "active" | "inactive" | null; isKeptByPhos: boolean };
export type TaskRecord = { title: string; dueDate: string | null; status: "open" | "done" | null; clientName: string | null };

/** `name` is the owner-facing label from `tabLabel` */
export type TabRef = { spreadsheetId: string; tab: string; name: string; entity: EntityName };
export type RemapNeeded = TabRef & { missingHeaders: string[]; duplicateHeaders: string[] };

/** Every record phOS derived from the mapped tabs it read for one request, plus what it could not read */
export type StudioData = {
  clients: ClientRecord[];
  bookings: BookingRecord[];
  events: EventRecord[];
  crew: CrewRecord[];
  team: TeamMemberRecord[];
  payments: PaymentRecord[];
  milestones: MilestoneRecord[];
  projects: ProjectRecord[];
  enquiries: EnquiryRecord[];
  tasks: TaskRecord[];
  sources: TabRef[];
  quality: (TabQuality & { name: string })[];
  remap: RemapNeeded[];
  /** Every read tab with all its columns as written; filled only for tools that read every tab (M12) */
  tabs: RawTab[];
};

const COLLECTION_OF = {
  Client: "clients",
  Booking: "bookings",
  Event: "events",
  TeamMember: "team",
  CrewAssignment: "crew",
  Payment: "payments",
  PaymentMilestone: "milestones",
  Project: "projects",
  Enquiry: "enquiries",
  Task: "tasks",
} as const satisfies Record<EntityName, keyof StudioData>;

/** Any record that can put a shoot on a date: bookings, event rows, or jobs with a shoot date */
export function hasSchedule(data: StudioData): boolean {
  return data.bookings.length > 0 || data.events.length > 0 || data.projects.some((job) => job.shootDate !== null);
}

export function createStudioData(): StudioData {
  return { clients: [], bookings: [], events: [], crew: [], team: [], payments: [], milestones: [], projects: [], enquiries: [], tasks: [], sources: [], quality: [], remap: [], tabs: [] };
}

/** Adds one normalised tab's records to the matching collection and its data-quality issues to the report */
export function addNormalisedTab(data: StudioData, tab: TabMapping, name: string, normalised: NormalisedTab): void {
  const fields = Object.keys(ENTITY_FIELDS[tab.entity]);
  const collection = data[COLLECTION_OF[tab.entity]] as unknown[];
  const records = viewRecords<Record<string, unknown>>(normalised.records, fields);
  collection.push(...(tab.entity === "TeamMember" ? records.map((record) => ({ ...record, isKeptByPhos: tab.keptByPhos === true })) : records));
  data.sources.push({ spreadsheetId: tab.spreadsheetId, tab: tab.tab, name, entity: tab.entity });
  data.quality.push({ ...buildTabQuality(tab, normalised), name });
}

export function addRemapNeeded(data: StudioData, tab: TabMapping, name: string, missingHeaders: string[], duplicateHeaders: string[]): void {
  data.remap.push({ spreadsheetId: tab.spreadsheetId, tab: tab.tab, name, entity: tab.entity, missingHeaders, duplicateHeaders });
}
