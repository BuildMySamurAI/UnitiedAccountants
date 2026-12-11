"use server";

import { createClient } from "@supabase/supabase-js";
import { supabaseServer } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { findContactByEmail, updateContactFields } from "@/lib/ghl/client";
import { findAuthUserIdByEmail } from "@/lib/onboarding";

export type ChangeClientEmailResult =
  // warning = the email did change, but a follow-up step needs a human.
  { ok: true; email: string; warning?: string } | { ok: false; error: string };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type AdminClient = ReturnType<typeof supabaseAdmin>;

// Server actions are callable by any signed-in session, clients included, and
// everything below runs with the service role - so this check is the only
// thing keeping clients from changing an email.
async function resolveStaffActor(admin: AdminClient): Promise<string | null> {
  const supabase = await supabaseServer();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  for (const table of ["owners", "team_members"]) {
    const { data, error } = await admin.from(table).select("full_name").eq("id", user.id).maybeSingle();
    if (error) throw error;
    if (data) return data.full_name || user.email || "Staff";
  }
  return null;
}

// Returns why the address can't be used, or null if it's free. Supabase's own
// duplicate error is an empty message, and GHL may allow duplicates outright,
// so both have to be checked up front.
async function emailInUseReason(
  admin: AdminClient,
  email: string,
  profileId: string,
  ghlContactId: string | null
): Promise<string | null> {
  const { data: otherProfiles, error } = await admin
    .from("profiles")
    .select("id")
    .ilike("email", email.replace(/[\\%_]/g, "\\$&"))
    .neq("id", profileId)
    .limit(1);
  if (error) throw error;
  if (otherProfiles?.length) return "That email is already used by another client.";

  const authUserId = await findAuthUserIdByEmail(admin, email);
  if (authUserId && authUserId !== profileId) return "That email already belongs to another portal login.";

  const contact = await findContactByEmail(email);
  if (contact && contact.id !== ghlContactId) return "That email is already used by another contact in GHL.";

  return null;
}

// A client who already has a password gets a set-password link; one who never
// accepted their invite gets a fresh invite. Both land on the client portal.
async function sendLoginEmail(
  admin: AdminClient,
  email: string,
  confirmed: boolean,
  name: { first_name: string | null; last_name: string | null }
): Promise<string | null> {
  const callback = `${process.env.NEXT_PUBLIC_SITE_URL}/auth/callback`;
  if (!confirmed) {
    const { error } = await admin.auth.admin.inviteUserByEmail(email, { data: name, redirectTo: callback });
    return error?.message ?? null;
  }
  const mailer = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { flowType: "implicit", persistSession: false, autoRefreshToken: false },
  });
  const { error } = await mailer.auth.resetPasswordForEmail(email, { redirectTo: `${callback}?type=recovery` });
  return error?.message ?? null;
}

export async function changeClientEmail(profileId: string, newEmail: string): Promise<ChangeClientEmailResult> {
  try {
    return await runChange(profileId, newEmail.trim().toLowerCase());
  } catch (err) {
    console.error("changeClientEmail failed", err);
    return { ok: false, error: "Couldn't change the email. Nothing was saved - please try again." };
  }
}

async function runChange(profileId: string, email: string): Promise<ChangeClientEmailResult> {
  const admin = supabaseAdmin();

  const actor = await resolveStaffActor(admin);
  if (!actor) return { ok: false, error: "Only team members and owners can change a client's email." };
  if (!EMAIL_PATTERN.test(email)) return { ok: false, error: "Enter a valid email address." };

  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("email, first_name, last_name, ghl_contact_id")
    .eq("id", profileId)
    .single();
  if (profileError) throw profileError;

  // A staff login must never be re-pointed from a client page.
  for (const table of ["owners", "team_members"]) {
    const { data, error } = await admin.from(table).select("id").eq("id", profileId).maybeSingle();
    if (error) throw error;
    if (data) return { ok: false, error: "This record is also a staff login, so its email can't be changed here." };
  }

  const { data: authData, error: authError } = await admin.auth.admin.getUserById(profileId);
  if (authError) throw authError;
  const oldAuthEmail = authData.user.email!;
  const oldEmail: string = profile.email || oldAuthEmail;
  if (email === oldEmail.toLowerCase() && email === oldAuthEmail.toLowerCase()) {
    return { ok: false, error: "That's already this client's email." };
  }

  const inUse = await emailInUseReason(admin, email, profileId, profile.ghl_contact_id);
  if (inUse) return { ok: false, error: inUse };

  // Login first (silent and easy to undo), then GHL, then the portal row. A
  // failure part-way puts the earlier steps back so the three never disagree.
  const { error: loginError } = await admin.auth.admin.updateUserById(profileId, { email });
  if (loginError) throw loginError;

  let ghlUpdated = false;
  try {
    if (profile.ghl_contact_id) {
      await updateContactFields(profile.ghl_contact_id, { email });
      ghlUpdated = true;
    }
    const { error } = await admin.from("profiles").update({ email }).eq("id", profileId);
    if (error) throw error;
  } catch (err) {
    console.error("changeClientEmail: rolling back", err);
    try {
      if (ghlUpdated) await updateContactFields(profile.ghl_contact_id!, { email: oldEmail });
      const { error } = await admin.auth.admin.updateUserById(profileId, { email: oldAuthEmail });
      if (error) throw error;
    } catch (rollbackError) {
      console.error("changeClientEmail: rollback failed", rollbackError);
      return {
        ok: false,
        error: `The change failed part-way and couldn't be undone. Check this client's login and GHL contact (${oldEmail} → ${email}).`,
      };
    }
    return { ok: false, error: "Couldn't update the GHL contact, so the email was left unchanged." };
  }

  const warnings: string[] = [];

  // A client who is also a company manager keeps one login, so one email.
  const { error: managerError } = await admin.from("managers").update({ email }).eq("id", profileId);
  if (managerError) warnings.push("Their manager record still shows the old email.");

  const sendError = await sendLoginEmail(admin, email, Boolean(authData.user.email_confirmed_at), {
    first_name: profile.first_name,
    last_name: profile.last_name,
  });
  if (sendError) {
    warnings.push(`The email to the new address wasn't sent (${sendError}). Ask the client to use "Forgot password".`);
  }

  const { error: noteError } = await admin.from("notes").insert({
    profile_id: profileId,
    body:
      `Login email changed by ${actor}: ${oldEmail} → ${email}.` +
      (profile.ghl_contact_id ? "" : " No GHL contact is linked, so GHL was not updated.") +
      (sendError ? " Sign-in email to the new address failed to send." : " Sign-in email sent to the new address."),
    created_by_name: actor,
  });
  if (noteError) warnings.push(`The audit note wasn't saved (${noteError.message}). Add one by hand.`);

  return { ok: true, email, warning: warnings.join(" ") || undefined };
}
