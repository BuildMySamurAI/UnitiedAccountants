"use server";

import { supabaseServer } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { findContactByEmail, upsertContact, sendConversationMessage } from "@/lib/ghl/client";
import { INTAKE_EMAIL_SUBJECT, buildIntakeEmailHtml } from "@/lib/intake";

export type SendIntakeResult = { ok: true; email: string; created: boolean } | { ok: false; error: string };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Owner-only. Emails the public intake link to someone who usually isn't a
// client yet. The contact is resolved here from the email alone - no contact
// ID is ever accepted from the browser - and the channel is always Email.
export async function sendIntakeForm(input: { firstName: string; lastName: string; email: string }): Promise<SendIntakeResult> {
  const supabase = await supabaseServer();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in." };

  const { data: ownerRow } = await supabaseAdmin().from("owners").select("id").eq("id", user.id).maybeSingle();
  if (!ownerRow) return { ok: false, error: "Only owners can send the intake form." };

  const firstName = (input.firstName ?? "").trim();
  const lastName = (input.lastName ?? "").trim();
  const email = (input.email ?? "").trim();

  if (!firstName) return { ok: false, error: "First name is required." };
  if (!email || !EMAIL_RE.test(email)) return { ok: false, error: "Enter a valid email address." };

  try {
    // An existing contact is used as-is, so the names typed here can never
    // overwrite their CRM name. Only a brand-new email creates a contact.
    const existing = await findContactByEmail(email);
    let contactId = existing?.id;
    const created = !contactId;
    if (!contactId) {
      const { contact } = await upsertContact({ firstName, lastName, email });
      contactId = contact?.id;
    }
    if (!contactId) return { ok: false, error: "Could not find or create the CRM contact." };

    await sendConversationMessage({
      contactId,
      type: "Email",
      subject: INTAKE_EMAIL_SUBJECT,
      message: buildIntakeEmailHtml(firstName),
    });

    return { ok: true, email, created };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Failed to send the intake form." };
  }
}
