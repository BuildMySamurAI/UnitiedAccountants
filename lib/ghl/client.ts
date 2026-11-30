import {
  GHL_LOCATION_ID,
  PIPELINE_NEW_CORP_ONBOARDING,
  STAGE_CLIENT_ONBOARDING,
} from "./constants";

const GHL_BASE_URL = "https://services.leadconnectorhq.com";
const GHL_VERSION = "2021-07-28";

// Carries the HTTP status alongside the error so callers can distinguish
// "not found" (often fine to treat as already-done, e.g. for deletes) from a
// real failure, without parsing the message string.
export class GhlApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

// Conversation history pagination (see getConversationMessages) means a
// single contact page now fires several GHL calls in a row instead of one -
// confirmed live during testing that this makes a transient 429 burst more
// likely. Without a retry, a 429 on any one page would silently drop the
// rest of the thread, which is the same "history disappeared" symptom this
// pagination fix exists to solve, just from a different cause.
async function ghlFetch(path: string, init?: RequestInit, attempt = 0): Promise<any> {
  const res = await fetch(`${GHL_BASE_URL}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${process.env.GHL_PRIVATE_TOKEN}`,
      Version: GHL_VERSION,
      "Content-Type": "application/json",
      Accept: "application/json",
      ...(init?.headers || {}),
    },
  });
  if (res.status === 429 && attempt < 3) {
    const retryAfterHeader = Number(res.headers.get("retry-after"));
    const delayMs = Number.isFinite(retryAfterHeader) && retryAfterHeader > 0 ? retryAfterHeader * 1000 : 500 * (attempt + 1);
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return ghlFetch(path, init, attempt + 1);
  }
  if (!res.ok) {
    const body = await res.text();
    throw new GhlApiError(`GHL API ${path} failed: ${res.status} ${body}`, res.status);
  }
  // DELETE endpoints can return an empty body (204, or 200 with no content) -
  // res.json() would throw on that, so fall back to {} instead of failing a
  // successful delete.
  const text = await res.text();
  return text ? JSON.parse(text) : {};
}

// field_value is an array for MULTIPLE_OPTIONS (checkbox) fields, a plain
// string for everything else.
export type GhlCustomFieldWrite = { id: string; field_value: string | string[] };

export async function upsertContact(input: {
  firstName: string;
  lastName: string;
  email: string;
  phone?: string;
}) {
  return ghlFetch("/contacts/upsert", {
    method: "POST",
    body: JSON.stringify({
      locationId: GHL_LOCATION_ID,
      firstName: input.firstName,
      lastName: input.lastName,
      email: input.email,
      phone: input.phone || undefined,
    }),
  });
}

// Looks up an existing contact by email (case-insensitive, confirmed live).
// Read-only; returns null when there's no match.
export async function findContactByEmail(email: string): Promise<{ id: string; email?: string; firstName?: string; lastName?: string } | null> {
  const q = new URLSearchParams({ locationId: GHL_LOCATION_ID, email });
  const data = await ghlFetch(`/contacts/search/duplicate?${q.toString()}`);
  return data.contact ?? null;
}

export async function getContact(contactId: string) {
  const data = await ghlFetch(`/contacts/${contactId}`);
  return data.contact;
}

export async function updateContactCustomFields(
  contactId: string,
  fields: GhlCustomFieldWrite[]
) {
  return ghlFetch(`/contacts/${contactId}`, {
    method: "PUT",
    body: JSON.stringify({ customFields: fields }),
  });
}

// Mirrors an edit to a contact's own name/email/phone (made from the portal)
// back onto the GHL contact record - keeps the CRM in sync the same way
// updateOpportunityCustomFields does for company fields.
export async function updateContactFields(
  contactId: string,
  fields: { firstName?: string; lastName?: string; email?: string; phone?: string }
) {
  return ghlFetch(`/contacts/${contactId}`, {
    method: "PUT",
    body: JSON.stringify(fields),
  });
}

export async function createOpportunity(input: {
  contactId: string;
  name: string;
  customFields: GhlCustomFieldWrite[];
}) {
  const data = await ghlFetch("/opportunities/", {
    method: "POST",
    body: JSON.stringify({
      pipelineId: PIPELINE_NEW_CORP_ONBOARDING,
      pipelineStageId: STAGE_CLIENT_ONBOARDING,
      locationId: GHL_LOCATION_ID,
      contactId: input.contactId,
      name: input.name,
      status: "open",
      customFields: input.customFields,
    }),
  });
  return data.opportunity;
}

export async function getOpportunity(opportunityId: string) {
  const data = await ghlFetch(`/opportunities/${opportunityId}`);
  return data.opportunity;
}

// Custom field as /opportunities/search returns it (see normalizeSearchCustomFields).
export type GhlSearchCustomField = {
  id: string;
  fieldValueString?: string;
  fieldValueNumber?: number;
  fieldValueDate?: number; // epoch ms
};

// customFields is already present on the raw search rows at runtime; it is
// typed here (optional) so callers that need it can read it.
export type GhlOpportunitySummary = { id: string; name: string; pipelineStageId: string; customFields?: GhlSearchCustomField[] };

// Maps the search endpoint's custom fields into the {id, fieldValue} shape that
// getOpportunity() returns and customFieldValue() reads. DATE fields come back
// as epoch-ms here but as "YYYY-MM-DD" from the single GET, so convert to that.
export function normalizeSearchCustomFields(fields: GhlSearchCustomField[] | undefined): { id: string; fieldValue?: string }[] {
  return (fields ?? []).map((f) => {
    let fieldValue: string | undefined;
    if (typeof f.fieldValueString === "string") fieldValue = f.fieldValueString;
    else if (typeof f.fieldValueDate === "number") fieldValue = new Date(f.fieldValueDate).toISOString().slice(0, 10);
    else if (typeof f.fieldValueNumber === "number") fieldValue = String(f.fieldValueNumber);
    return { id: f.id, fieldValue };
  });
}

// Paginates through every opportunity in a pipeline (GHL's search endpoint
// caps out at 100/page) using its startAfter/startAfterId cursor. Deliberately
// returns id/name/pipelineStageId only - the search endpoint's customFields
// come back in a different shape (fieldValueString/fieldValueDate with
// epoch-ms dates, etc.) than getOpportunity()'s {id, fieldValue}, which the
// rest of the app relies on. Callers needing field values should fetch each
// opportunity individually via getOpportunity() to stay on that one
// consistent parsing path. Note: pipeline_stage_id is not a working filter
// on this endpoint (silently returns zero results even for a confirmed
// match) - filter by pipelineStageId client-side instead.
export async function getAllOpportunitiesInPipeline(pipelineId: string): Promise<GhlOpportunitySummary[]> {
  const results: GhlOpportunitySummary[] = [];
  let startAfter: number | undefined;
  let startAfterId: string | undefined;

  for (;;) {
    const params = new URLSearchParams({
      location_id: GHL_LOCATION_ID,
      pipeline_id: pipelineId,
      limit: "100",
    });
    if (startAfter && startAfterId) {
      params.set("startAfter", String(startAfter));
      params.set("startAfterId", startAfterId);
    }

    const data = await ghlFetch(`/opportunities/search?${params.toString()}`);
    results.push(...(data.opportunities ?? []));

    if (!data.opportunities?.length || results.length >= (data.meta?.total ?? 0)) break;
    startAfter = data.meta?.startAfter;
    startAfterId = data.meta?.startAfterId;
    if (!startAfter || !startAfterId) break;
  }

  return results;
}

// Every opportunity in the New Corporation Onboarding pipeline that belongs
// to one contact. Unlike pipeline_stage_id, the contact_id filter on the
// search endpoint does work (confirmed live); rows are still re-checked
// against contactId defensively. A contact never has anywhere near 100
// opportunities, so one page is enough.
export async function findOpportunitiesByContact(contactId: string): Promise<GhlOpportunitySummary[]> {
  const params = new URLSearchParams({
    location_id: GHL_LOCATION_ID,
    pipeline_id: PIPELINE_NEW_CORP_ONBOARDING,
    contact_id: contactId,
    limit: "100",
  });
  const data = await ghlFetch(`/opportunities/search?${params.toString()}`);
  return ((data.opportunities ?? []) as (GhlOpportunitySummary & { contactId?: string })[]).filter(
    (o) => o.contactId === contactId
  );
}

export async function updateOpportunityCustomFields(
  opportunityId: string,
  fields: GhlCustomFieldWrite[]
) {
  return ghlFetch(`/opportunities/${opportunityId}`, {
    method: "PUT",
    body: JSON.stringify({ customFields: fields }),
  });
}

export type GhlFileEntry = {
  url: string;
  meta: { mimetype: string; name: string; size: number };
  deleted: boolean;
};

// GHL's media library upload - separate from ghlFetch because this is
// multipart/form-data, not JSON (fetch sets the boundary itself for FormData).
export async function uploadMedia(file: Blob, fileName: string): Promise<{ url: string; fileId: string }> {
  const form = new FormData();
  form.append("file", file, fileName);
  form.append("locationId", GHL_LOCATION_ID);

  const res = await fetch(`${GHL_BASE_URL}/medias/upload-file`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.GHL_PRIVATE_TOKEN}`,
      Version: GHL_VERSION,
    },
    body: form,
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`GHL media upload failed: ${res.status} ${body}`);
  }
  return res.json();
}

// FILE_UPLOAD custom fields hold an array of {url, meta, deleted} entries -
// writing a fresh array replaces it, so we read the current value and append.
export async function appendOpportunityFileField(
  opportunityId: string,
  fieldId: string,
  newEntry: GhlFileEntry
) {
  const opportunity = await getOpportunity(opportunityId);
  const existing = opportunity.customFields?.find((f: { id: string }) => f.id === fieldId);
  const existingValue: GhlFileEntry[] = Array.isArray(existing?.fieldValue)
    ? existing.fieldValue
    : existing?.fieldValue
    ? [existing.fieldValue]
    : [];

  return ghlFetch(`/opportunities/${opportunityId}`, {
    method: "PUT",
    body: JSON.stringify({
      customFields: [{ id: fieldId, field_value: [...existingValue, newEntry] }],
    }),
  });
}

// Single-file FILE_UPLOAD fields (EIN Confirmation Letter, RT/Sales Tax
// Submission Confirmation) - a fresh upload replaces the existing one,
// unlike the multi-file client document fields which append.
export async function setOpportunityFileField(
  opportunityId: string,
  fieldId: string,
  entry: GhlFileEntry
) {
  return ghlFetch(`/opportunities/${opportunityId}`, {
    method: "PUT",
    body: JSON.stringify({
      customFields: [{ id: fieldId, field_value: [entry] }],
    }),
  });
}

export type GhlConversation = {
  id: string;
  contactId: string;
  contactName?: string;
  fullName?: string;
  email?: string;
  lastMessageBody?: string;
  lastMessageDate?: number;
  lastMessageType?: string;
  lastMessageDirection?: "inbound" | "outbound";
  unreadCount?: number;
  phone?: string;
  // [lastMessageDate] - the cursor GHL expects as startAfterDate for the next page.
  sort?: number[];
};

// Conversations belong to the GHL contact (person), not to an opportunity -
// a client with multiple companies has one shared thread across all of them,
// there is no per-opportunity scoping available from this API.
export async function searchConversations(params?: { contactId?: string; limit?: number }): Promise<GhlConversation[]> {
  const q = new URLSearchParams({
    locationId: GHL_LOCATION_ID,
    limit: String(params?.limit ?? 100),
  });
  if (params?.contactId) q.set("contactId", params.contactId);
  const data = await ghlFetch(`/conversations/search?${q.toString()}`);
  return data.conversations ?? [];
}

// A single search call returns at most 100 conversations (this location has
// more than that), so an unscoped list - the owner Inbox - has to walk pages
// via startAfterDate = the `sort` value of the last row. maxPages bounds the
// number of GHL calls per page view so a big inbox can't fan into a 429 storm.
export async function searchAllConversations(maxPages = 5): Promise<{ conversations: GhlConversation[]; truncated: boolean }> {
  const all: GhlConversation[] = [];
  let cursor: number | undefined;
  let truncated = false;
  for (let page = 0; page < maxPages; page++) {
    const q = new URLSearchParams({ locationId: GHL_LOCATION_ID, limit: "100", sort: "desc" });
    if (cursor !== undefined) q.set("startAfterDate", String(cursor));
    const data = await ghlFetch(`/conversations/search?${q.toString()}`);
    const batch: GhlConversation[] = data.conversations ?? [];
    all.push(...batch);
    const next = batch[batch.length - 1]?.sort?.[0];
    if (batch.length < 100 || next === undefined) return { conversations: all, truncated };
    cursor = next;
    if (page === maxPages - 1) truncated = true;
  }
  return { conversations: all, truncated };
}

export async function getConversation(conversationId: string): Promise<GhlConversation | null> {
  try {
    const data = await ghlFetch(`/conversations/${conversationId}`);
    return data.id ? data : data.conversation ?? null;
  } catch (err) {
    if (err instanceof GhlApiError && (err.status === 404 || err.status === 400)) return null;
    throw err;
  }
}

// Clears the conversation's unread badge in GHL itself (Update Conversation,
// scope conversations.write) - GHL is the only place read state lives.
export async function markConversationRead(conversationId: string) {
  return ghlFetch(`/conversations/${conversationId}`, {
    method: "PUT",
    body: JSON.stringify({ locationId: GHL_LOCATION_ID, unreadCount: 0 }),
  });
}

export type GhlMessage = {
  id: string;
  direction: "inbound" | "outbound";
  body: string;
  contactId: string;
  dateAdded: string;
  messageType: string;
};

// GHL only ever returns one page (~20 messages) per call and signals more
// history via `nextPage`/`lastMessageId` - a single unparameterized fetch
// silently truncates any thread longer than that, which is what made
// conversation history look like it was "being cleared" once a thread grew
// past the first page. Walk every page so the full history always loads.
export async function getConversationMessages(conversationId: string): Promise<GhlMessage[]> {
  const all: GhlMessage[] = [];
  let lastMessageId: string | undefined;
  // limit=100 (GHL's max) instead of the ~20 default cuts the round trips
  // for a long thread roughly 5x, which matters since this now has to walk
  // every page instead of stopping at the first one.
  for (let page = 0; page < 20; page++) {
    const q = new URLSearchParams({ limit: "100" });
    if (lastMessageId) q.set("lastMessageId", lastMessageId);
    const data = await ghlFetch(`/conversations/${conversationId}/messages?${q.toString()}`);
    const msgs: GhlMessage[] = data.messages?.messages ?? [];
    all.push(...msgs);
    if (!data.messages?.nextPage || msgs.length === 0) break;
    lastMessageId = data.messages.lastMessageId;
  }
  return all;
}

// Sends a real outbound SMS or Email to the contact via GHL. Only read
// access to Conversations was verified while planning this feature - this
// is the first real send-path exercise, so treat failures here as a scope
// question (token permissions) rather than a bug until confirmed live.
// GHL's send endpoint takes different fields per channel - `message` for
// SMS, but `subject` + `html` for Email (a bare `message` on an Email send
// returns 422 CONVERSATIONS_MSG_NO_CONTENT and silently never sends, even
// though the call itself doesn't throw). Confirmed live against both types.
export async function sendConversationMessage(input: {
  contactId: string;
  type: "SMS" | "Email";
  message: string;
  subject?: string;
}) {
  const body =
    input.type === "Email"
      ? { type: input.type, contactId: input.contactId, subject: input.subject || "(no subject)", html: input.message.replace(/\n/g, "<br>") }
      : { type: input.type, contactId: input.contactId, message: input.message };

  return ghlFetch("/conversations/messages", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

// Permanently deletes the opportunity. Idempotent: if it's already gone
// (404), that's the desired end state, not a failure - matters because a
// portal record can outlive the CRM record it points to (e.g. if the CRM
// side was already removed some other way).
export async function deleteOpportunity(opportunityId: string) {
  try {
    return await ghlFetch(`/opportunities/${opportunityId}`, { method: "DELETE" });
  } catch (err) {
    if (err instanceof GhlApiError && err.status === 404) return { alreadyDeleted: true };
    throw err;
  }
}

// Permanently deletes the contact. Idempotent like deleteOpportunity, but
// GHL's contact endpoint is inconsistent about it - a missing contact comes
// back as 400 "Contact not found for id:..." rather than 404, so both are
// treated as already-deleted.
export async function deleteContact(contactId: string) {
  try {
    return await ghlFetch(`/contacts/${contactId}`, { method: "DELETE" });
  } catch (err) {
    if (err instanceof GhlApiError && (err.status === 404 || (err.status === 400 && /not found/i.test(err.message)))) {
      return { alreadyDeleted: true };
    }
    throw err;
  }
}

export type GhlContactSummary = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  tags: string[];
  dnd: boolean;
};

// Paginates through every contact at the location, same cursor pattern as
// getAllOpportunitiesInPipeline. The bulk list endpoint already returns tags
// and dnd per contact, so this avoids an N+1 getContact() call per recipient
// when building a bulk-message audience.
export async function getAllContacts(): Promise<GhlContactSummary[]> {
  const results: GhlContactSummary[] = [];
  let startAfter: number | undefined;
  let startAfterId: string | undefined;

  for (;;) {
    const params = new URLSearchParams({
      locationId: GHL_LOCATION_ID,
      limit: "100",
    });
    if (startAfter && startAfterId) {
      params.set("startAfter", String(startAfter));
      params.set("startAfterId", startAfterId);
    }

    const data = await ghlFetch(`/contacts/?${params.toString()}`);
    const contacts = data.contacts ?? [];
    results.push(
      ...contacts.map((c: { id: string; contactName?: string; email?: string; phone?: string; tags?: string[]; dnd?: boolean }) => ({
        id: c.id,
        name: c.contactName || c.email || c.phone || "Unnamed contact",
        email: c.email ?? null,
        phone: c.phone ?? null,
        tags: c.tags ?? [],
        dnd: c.dnd ?? false,
      }))
    );

    if (!contacts.length || results.length >= (data.meta?.total ?? 0)) break;
    startAfter = data.meta?.startAfter;
    startAfterId = data.meta?.startAfterId;
    if (!startAfter || !startAfterId) break;
  }

  return results;
}

// Adds tags to a contact (additive - does not remove existing tags).
export async function addContactTags(contactId: string, tags: string[]) {
  return ghlFetch(`/contacts/${contactId}/tags`, {
    method: "POST",
    body: JSON.stringify({ tags }),
  });
}

// Removes tags from this one contact only (does not delete the tag from the location).
export async function removeContactTags(contactId: string, tags: string[]) {
  return ghlFetch(`/contacts/${contactId}/tags`, {
    method: "DELETE",
    body: JSON.stringify({ tags }),
  });
}

// Every tag defined on the location (not just ones currently on a contact).
// Read-only - nothing here creates or deletes tags.
export async function getLocationTags(): Promise<string[]> {
  const data = await ghlFetch(`/locations/${GHL_LOCATION_ID}/tags`);
  return (data.tags ?? []).map((t: { name: string }) => t.name);
}

export type GhlLocationTag = { id: string; name: string };

// Same list as getLocationTags but keeps the tag id, which rename/delete need.
export async function listLocationTags(): Promise<GhlLocationTag[]> {
  const data = await ghlFetch(`/locations/${GHL_LOCATION_ID}/tags`);
  return (data.tags ?? []).map((t: { id: string; name: string }) => ({ id: t.id, name: t.name }));
}

// Creates a tag on the location (it is not attached to any contact).
export async function createLocationTag(name: string): Promise<GhlLocationTag> {
  const data = await ghlFetch(`/locations/${GHL_LOCATION_ID}/tags`, {
    method: "POST",
    body: JSON.stringify({ name }),
  });
  const tag = data.tag ?? data;
  return { id: tag.id, name: tag.name };
}

// Renames a location tag by id.
export async function renameLocationTag(id: string, name: string): Promise<GhlLocationTag> {
  const data = await ghlFetch(`/locations/${GHL_LOCATION_ID}/tags/${id}`, {
    method: "PUT",
    body: JSON.stringify({ name }),
  });
  const tag = data.tag ?? data;
  return { id: tag.id ?? id, name: tag.name ?? name };
}

// Deletes a location tag by id. What GHL does to contacts carrying the tag is
// not documented - callers must warn before using this.
export async function deleteLocationTag(id: string) {
  return ghlFetch(`/locations/${GHL_LOCATION_ID}/tags/${id}`, { method: "DELETE" });
}
