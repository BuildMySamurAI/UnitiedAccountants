import { supabaseAdmin } from "@/lib/supabase/admin";
import { getContact, getOpportunity, updateContactCustomFields, updateOpportunityCustomFields } from "@/lib/ghl/client";
import { CONTACT_FIELDS, OPPORTUNITY_FIELDS } from "@/lib/ghl/constants";
import { customFieldValue, customFieldMultiValue } from "@/lib/ghl/fields";
import { writeAssigneeFieldsIfChanged } from "@/lib/ghl/assignee-sync";
import { servicesToEnabledFieldWrites, servicesToEnabledMirrorColumns } from "@/lib/service-intake-mapping";
import { getDefaultOwner } from "@/lib/default-owner";
import { findExistingCompanyForContact, findCompanyForProfile, type ExistingCompanyRow } from "@/lib/company-dedupe";

export type ProvisionResult = {
  profileId: string;
  company: ExistingCompanyRow;
  // true = nothing was created or written; an existing company was returned.
  alreadyProvisioned: boolean;
};

type AdminClient = ReturnType<typeof supabaseAdmin>;
type GhlContact = { id: string; email: string; firstName?: string; lastName?: string; phone?: string };

// By GHL contact id first, then by email (a second GHL contact for a person
// who already has a portal profile).
async function findProfileId(admin: AdminClient, contact: GhlContact): Promise<string | null> {
  for (const [column, value] of [["ghl_contact_id", contact.id], ["email", contact.email]]) {
    if (!value) continue;
    const { data, error } = await admin.from("profiles").select("id").eq(column, value).limit(1);
    if (error) throw error;
    if (data?.length) return data[0].id;
  }
  return null;
}

function isEmailTakenError(error: { code?: string; message?: string }): boolean {
  return error.code === "email_exists" || error.code === "user_already_exists" || /already been registered/i.test(error.message ?? "");
}

// supabase-js has no getUserByEmail and listUsers has no email filter, so walk
// the pages.
export async function findAuthUserIdByEmail(admin: AdminClient, email: string): Promise<string | null> {
  const target = email.trim().toLowerCase();
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    if (data.users.length === 0) return null;
    const match = data.users.find((u) => u.email?.toLowerCase() === target);
    if (match) return match.id;
  }
}

// Invites the contact (or reuses the auth user that already has this email)
// and makes sure a profiles row exists for it. Safe to repeat.
async function createPortalProfile(admin: AdminClient, contact: GhlContact): Promise<string> {
  const { data: invited, error: inviteError } = await admin.auth.admin.inviteUserByEmail(contact.email, {
    data: { first_name: contact.firstName, last_name: contact.lastName },
    redirectTo: `${process.env.NEXT_PUBLIC_SITE_URL}/auth/callback`,
  });

  let userId: string;
  if (!inviteError) {
    userId = invited.user.id;
  } else {
    if (!isEmailTakenError(inviteError)) throw inviteError;
    const existingId = await findAuthUserIdByEmail(admin, contact.email);
    if (!existingId) throw inviteError;
    // Staff logins live in the same auth table. An intake submitted with a
    // staff email must not turn that login into a client account.
    for (const table of ["team_members", "owners"]) {
      const { data, error } = await admin.from(table).select("id").eq("id", existingId).maybeSingle();
      if (error) throw error;
      if (data) throw new Error(`Cannot provision a client portal: this email belongs to a staff login (${table}).`);
    }
    userId = existingId;
  }

  // Do nothing if the row exists, so a repeat never overwrites edited details.
  const { error: profileError } = await admin.from("profiles").upsert(
    {
      id: userId,
      ghl_contact_id: contact.id,
      email: contact.email,
      first_name: contact.firstName,
      last_name: contact.lastName,
      phone: contact.phone,
    },
    { onConflict: "id", ignoreDuplicates: true }
  );
  if (profileError) throw profileError;

  return userId;
}

// Called whenever an opportunity lands in the "Client Onboarding" stage of
// "New Corporation Onboarding" - either right after the intake form creates
// it, or later via the GHL webhook for opportunities created/moved directly
// in GHL. Both paths must produce the same result, so this is the one place
// the logic lives.
export async function provisionPortalForOpportunity(opportunityId: string): Promise<ProvisionResult> {
  const opportunity = await getOpportunity(opportunityId);
  const contact = await getContact(opportunity.contactId);

  const businessName =
    customFieldValue(opportunity.customFields, OPPORTUNITY_FIELDS.businessName) ?? opportunity.name;
  const mailingAddress = customFieldValue(opportunity.customFields, OPPORTUNITY_FIELDS.mailingAddress);
  const physicalAddress = customFieldValue(opportunity.customFields, OPPORTUNITY_FIELDS.physicalAddress);

  const admin = supabaseAdmin();

  // Retry guards - both run before any company/service/owner write, so a repeat call changes nothing.
  // (a) This exact opportunity is already provisioned, e.g. a webhook
  //     re-delivery (which used to fail on the unique ghl_opportunity_id).
  const { data: alreadyProvisioned, error: alreadyError } = await admin
    .from("companies")
    .select("*")
    .eq("ghl_opportunity_id", opportunity.id)
    .maybeSingle();
  if (alreadyError) throw alreadyError;
  if (alreadyProvisioned) {
    return { profileId: alreadyProvisioned.profile_id, company: alreadyProvisioned, alreadyProvisioned: true };
  }

  // (b) Same contact already has a company with the same business name under a
  //     different opportunity - a retried intake. Reuse it rather than creating a
  //     second company. The extra GHL opportunity is logged, never deleted.
  const duplicate = await findExistingCompanyForContact(admin, contact.id, businessName);
  if (duplicate) {
    console.warn(
      `provisionPortalForOpportunity: opportunity ${opportunity.id} duplicates company ${duplicate.company.id} ` +
        `(opportunity ${duplicate.company.ghl_opportunity_id}) for the same contact and business name - not creating another.`
    );
    return { ...duplicate, alreadyProvisioned: true };
  }

  const portalAccountCreated = customFieldValue(contact.customFields, CONTACT_FIELDS.portalAccountCreated);

  // The profile is looked up first, whatever the GHL flag says: on a repeat
  // call the flag may not be set yet (or its write may have failed).
  const profileId = (await findProfileId(admin, contact)) ?? (await createPortalProfile(admin, contact));

  if (portalAccountCreated !== "Yes") {
    await updateContactCustomFields(contact.id, [
      { id: CONTACT_FIELDS.portalAccountCreated, field_value: "Yes" },
      { id: CONTACT_FIELDS.portalUserId, field_value: profileId },
    ]);
  }

  // (c) Guard (b) matches on GHL contact id. This one matches on the profile,
  //     for a second contact sharing an email, or a company that another call
  //     created since the checks above.
  const sameName = await findCompanyForProfile(admin, profileId, businessName);
  if (sameName) {
    console.warn(
      `provisionPortalForOpportunity: opportunity ${opportunity.id} duplicates company ${sameName.id} ` +
        `(opportunity ${sameName.ghl_opportunity_id}) for the same profile and business name - not creating another.`
    );
    return { profileId, company: sameName, alreadyProvisioned: true };
  }

  // Seeds the per-service enabled toggles from whatever the client (or
  // whoever filled the intake) checked on the "Services" field - only ever
  // applied here, once, at provisioning time. From this point on the
  // individual toggles on the company page are the live source of truth;
  // staff can freely override/add/remove without this running again.
  // The GHL write itself happens after the company insert (see below).
  const selectedServices = customFieldMultiValue(opportunity.customFields, OPPORTUNITY_FIELDS.services);
  const enabledFieldWrites = servicesToEnabledFieldWrites(selectedServices);
  const enabledMirrorColumns = servicesToEnabledMirrorColumns(selectedServices);

  const { data: company, error: companyError } = await admin
    .from("companies")
    .insert({
      profile_id: profileId,
      ghl_opportunity_id: opportunity.id,
      business_name: businessName,
      mailing_address: mailingAddress,
      physical_address: physicalAddress,
      pipeline_stage: "Client Onboarding",
      ...enabledMirrorColumns,
    })
    .select()
    .single();
  if (companyError) {
    // 23505 = unique violation: a concurrent call for this same opportunity
    // inserted it first.
    if (companyError.code !== "23505") {
      console.error(`provisionPortalForOpportunity: company insert failed for opportunity ${opportunity.id}`, companyError);
      throw companyError;
    }
    const { data: winner, error: winnerError } = await admin
      .from("companies")
      .select("*")
      .eq("ghl_opportunity_id", opportunity.id)
      .maybeSingle();
    if (winnerError) {
      console.error(
        `provisionPortalForOpportunity: re-read after duplicate insert failed for opportunity ${opportunity.id}`,
        { insertError: companyError, winnerError }
      );
      throw winnerError;
    }
    if (!winner) {
      console.error(
        `provisionPortalForOpportunity: company insert hit a unique violation for opportunity ${opportunity.id} but no existing row was found`,
        companyError
      );
      throw companyError;
    }
    return { profileId: winner.profile_id, company: winner, alreadyProvisioned: true };
  }

  // GHL writes happen only now, after the insert has succeeded, so a failed
  // insert leaves GHL untouched. Toggles already at "Yes" are skipped so a
  // retry after success is a no-op (a redundant PUT can fire GHL workflows).
  const togglesToWrite = enabledFieldWrites.filter(
    (w) => (customFieldValue(opportunity.customFields, w.id) ?? "").trim() !== w.field_value
  );
  if (togglesToWrite.length > 0) {
    await updateOpportunityCustomFields(opportunity.id, togglesToWrite);
  }

  // Every new company starts with no company-level assignee - write the
  // default owner's name/email into the same GHL fields a real assignment
  // would, so anything downstream that reads them for automations always
  // has someone to reference from day one. companies.assigned_team_member_id
  // itself stays null - see lib/default-owner.ts for why.
  const defaultOwner = await getDefaultOwner(admin);
  if (defaultOwner) {
    // opportunity.customFields was read at the top of this function; the only
    // write since then (service toggles) doesn't touch assignee fields.
    await writeAssigneeFieldsIfChanged(
      opportunity.id,
      [
        { id: OPPORTUNITY_FIELDS.assignedTeamMember, field_value: defaultOwner.full_name },
        { id: OPPORTUNITY_FIELDS.assignedTeamMemberEmail, field_value: defaultOwner.email },
      ],
      opportunity.customFields
    );
  }

  return { profileId, company, alreadyProvisioned: false };
}
