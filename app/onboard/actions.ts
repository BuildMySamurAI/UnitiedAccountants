"use server";

import { upsertContact, createOpportunity, findOpportunitiesByContact } from "@/lib/ghl/client";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { findExistingCompanyForContact, normalizeBusinessName } from "@/lib/company-dedupe";
import { OPPORTUNITY_FIELDS } from "@/lib/ghl/constants";
import { provisionPortalForOpportunity } from "@/lib/onboarding";

export type OnboardResult =
  | { ok: true; opportunityId: string }
  | { ok: false; error: string };

export async function submitOnboardingForm(formData: FormData): Promise<OnboardResult> {
  const firstName = String(formData.get("firstName") || "").trim();
  const lastName = String(formData.get("lastName") || "").trim();
  const email = String(formData.get("email") || "").trim();
  const phone = String(formData.get("phone") || "").trim();
  const businessName = String(formData.get("businessName") || "").trim();
  const mailingAddress = String(formData.get("mailingAddress") || "").trim();
  const physicalAddress = String(formData.get("physicalAddress") || "").trim();
  const services = formData.getAll("services").map(String);

  if (!firstName || !lastName || !email || !businessName) {
    return { ok: false, error: "First name, last name, email, and business name are required." };
  }

  try {
    const { contact } = await upsertContact({ firstName, lastName, email, phone });

    // A re-submit (same contact + same business name) must not create a second
    // opportunity/company. A different business name still creates a new one.
    const existing = await findExistingCompanyForContact(supabaseAdmin(), contact.id, businessName);
    if (existing) {
      return { ok: true, opportunityId: existing.company.ghl_opportunity_id };
    }

    // An earlier attempt may have created the GHL opportunity and then failed
    // before the portal company existed - finish provisioning that one.
    const target = normalizeBusinessName(businessName);
    const earlier = (await findOpportunitiesByContact(contact.id)).find((o) => normalizeBusinessName(o.name) === target);
    if (earlier) {
      await provisionPortalForOpportunity(earlier.id);
      return { ok: true, opportunityId: earlier.id };
    }

    const opportunity = await createOpportunity({
      contactId: contact.id,
      name: businessName,
      customFields: [
        { id: OPPORTUNITY_FIELDS.businessName, field_value: businessName },
        { id: OPPORTUNITY_FIELDS.mailingAddress, field_value: mailingAddress },
        { id: OPPORTUNITY_FIELDS.physicalAddress, field_value: physicalAddress },
        ...(services.length > 0 ? [{ id: OPPORTUNITY_FIELDS.services, field_value: services }] : []),
      ],
    });

    await provisionPortalForOpportunity(opportunity.id);

    return { ok: true, opportunityId: opportunity.id };
  } catch (err) {
    console.error(err);
    return { ok: false, error: err instanceof Error ? err.message : "Unknown error" };
  }
}
