import { supabaseAdmin } from "@/lib/supabase/admin";
import { getContact, getOpportunity, updateContactCustomFields, updateOpportunityCustomFields } from "@/lib/ghl/client";
import { CONTACT_FIELDS, OPPORTUNITY_FIELDS } from "@/lib/ghl/constants";
import { customFieldValue, customFieldMultiValue } from "@/lib/ghl/fields";
import { writeAssigneeFieldsIfChanged } from "@/lib/ghl/assignee-sync";
import { servicesToEnabledFieldWrites, servicesToEnabledMirrorColumns } from "@/lib/service-intake-mapping";
import { getDefaultOwner } from "@/lib/default-owner";
import { findExistingCompanyForContact, type ExistingCompanyRow } from "@/lib/company-dedupe";

export type ProvisionResult = {
  profileId: string;
  company: ExistingCompanyRow;
  // true = nothing was created or written; an existing company was returned.
  alreadyProvisioned: boolean;
};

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

  // Retry guards - both run before ANY write (service toggles, invite, company
  // insert, default owner), so a repeat call changes nothing.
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

  // Seeds the per-service enabled toggles from whatever the client (or
  // whoever filled the intake) checked on the "Services" field - only ever
  // applied here, once, at provisioning time. From this point on the
  // individual toggles on the company page are the live source of truth;
  // staff can freely override/add/remove without this running again.
  const selectedServices = customFieldMultiValue(opportunity.customFields, OPPORTUNITY_FIELDS.services);
  const enabledFieldWrites = servicesToEnabledFieldWrites(selectedServices);
  if (enabledFieldWrites.length > 0) {
    await updateOpportunityCustomFields(opportunity.id, enabledFieldWrites);
  }
  const enabledMirrorColumns = servicesToEnabledMirrorColumns(selectedServices);

  const portalAccountCreated = customFieldValue(contact.customFields, CONTACT_FIELDS.portalAccountCreated);

  let profileId: string;

  if (portalAccountCreated !== "Yes") {
    const { data: invited, error: inviteError } = await admin.auth.admin.inviteUserByEmail(contact.email, {
      data: { first_name: contact.firstName, last_name: contact.lastName },
      redirectTo: `${process.env.NEXT_PUBLIC_SITE_URL}/auth/callback`,
    });
    if (inviteError) throw inviteError;
    profileId = invited.user.id;

    const { error: profileError } = await admin.from("profiles").insert({
      id: profileId,
      ghl_contact_id: contact.id,
      email: contact.email,
      first_name: contact.firstName,
      last_name: contact.lastName,
      phone: contact.phone,
    });
    if (profileError) throw profileError;

    await updateContactCustomFields(contact.id, [
      { id: CONTACT_FIELDS.portalAccountCreated, field_value: "Yes" },
      { id: CONTACT_FIELDS.portalUserId, field_value: profileId },
    ]);
  } else {
    const { data: existingProfile, error: lookupError } = await admin
      .from("profiles")
      .select("id")
      .eq("ghl_contact_id", contact.id)
      .single();
    if (lookupError) throw lookupError;
    profileId = existingProfile.id;
  }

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
  if (companyError) throw companyError;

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
