import { z } from "zod";
import { DATE_FORMATS } from "./dates";
import { ENTITY_NAMES, getFieldSpecs, type EntityName } from "./entities";

// The JSON stored in the owner's Drive app data folder (ARCHITECTURE section 3.3)
export const tabMappingSchema = z
  .object({
    spreadsheetId: z.string().min(1),
    tab: z.string().min(1),
    entity: z.enum(ENTITY_NAMES as [EntityName, ...EntityName[]]),
    headerRow: z.number().int().min(1),
    columns: z.record(z.string(), z.string().min(1)),
    dateFormat: z.enum(DATE_FORMATS),
    currency: z.literal("INR"),
    structureHash: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .superRefine((tab, ctx) => {
    const specs = getFieldSpecs(tab.entity);
    for (const field of Object.keys(tab.columns)) {
      if (!Object.hasOwn(specs, field)) ctx.addIssue({ code: "custom", path: ["columns", field], message: `${field} is not a ${tab.entity} field` });
    }
    for (const [field, spec] of Object.entries(specs)) {
      if (spec.required && !Object.hasOwn(tab.columns, field)) {
        ctx.addIssue({ code: "custom", path: ["columns"], message: `${tab.entity} needs a column for ${field}` });
      }
    }
  });

export const mappingProfileSchema = z.object({
  version: z.literal(1),
  sheets: z.array(tabMappingSchema),
  timezone: z.string().refine(isKnownTimeZone, "timezone must be an IANA zone such as Asia/Kolkata"),
});

export type TabMapping = z.infer<typeof tabMappingSchema>;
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
