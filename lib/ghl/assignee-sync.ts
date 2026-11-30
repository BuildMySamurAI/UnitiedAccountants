import { getOpportunity, updateOpportunityCustomFields, type GhlCustomFieldWrite } from "./client";
import { OPPORTUNITY_FIELDS } from "./constants";
import { customFieldValue } from "./fields";
import { ASSIGNABLE_SERVICES } from "@/lib/service-assignment";

type CurrentCustomFields = { id: string; value?: string; fieldValue?: string; field_value?: string }[];

// Every "who's assigned" name/email custom-field pair on an opportunity: the
// company-level Assigned Team Member plus the 4 per-service assignees.
const ASSIGNEE_PAIRS: { name: string; email: string }[] = [
  { name: OPPORTUNITY_FIELDS.assignedTeamMember, email: OPPORTUNITY_FIELDS.assignedTeamMemberEmail },
  ...ASSIGNABLE_SERVICES.map((s) => ({ name: OPPORTUNITY_FIELDS[s.nameField], email: OPPORTUNITY_FIELDS[s.emailField] })),
];

function asText(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

// Drops an assignee name/email pair from `writes` only when BOTH values already
// match what GHL holds (missing in GHL counts as ""; email compared
// case-insensitively). Writes that aren't part of a complete assignee pair are
// always kept.
export function filterUnchangedAssigneeWrites(
  writes: GhlCustomFieldWrite[],
  current: CurrentCustomFields
): GhlCustomFieldWrite[] {
  const drop = new Set<string>();
  for (const pair of ASSIGNEE_PAIRS) {
    const nameWrite = writes.find((w) => w.id === pair.name);
    const emailWrite = writes.find((w) => w.id === pair.email);
    if (!nameWrite || !emailWrite) continue;
    if (typeof nameWrite.field_value !== "string" || typeof emailWrite.field_value !== "string") continue;

    const nameSame = asText(nameWrite.field_value) === asText(customFieldValue(current, pair.name));
    const emailSame =
      asText(emailWrite.field_value).toLowerCase() === asText(customFieldValue(current, pair.email)).toLowerCase();
    if (nameSame && emailSame) {
      drop.add(pair.name);
      drop.add(pair.email);
    }
  }
  return writes.filter((w) => !drop.has(w.id));
}

// Writes assignee fields to GHL, skipping pairs that wouldn't change anything -
// a redundant PUT can still fire GHL "field changed" workflows. Pass `current`
// when the caller already has the opportunity's customFields; otherwise they're
// read here. If that read fails, every write is sent as before.
export async function writeAssigneeFieldsIfChanged(
  opportunityId: string,
  writes: GhlCustomFieldWrite[],
  current?: CurrentCustomFields
): Promise<{ written: number; skipped: number }> {
  let fields: CurrentCustomFields | undefined = current;
  if (!fields) {
    try {
      const opportunity = await getOpportunity(opportunityId);
      fields = Array.isArray(opportunity?.customFields) ? opportunity.customFields : undefined;
    } catch {
      fields = undefined;
    }
  }

  const toWrite = fields ? filterUnchangedAssigneeWrites(writes, fields) : writes;
  if (toWrite.length > 0) {
    await updateOpportunityCustomFields(opportunityId, toWrite);
  }
  return { written: toWrite.length, skipped: writes.length - toWrite.length };
}
