import type { SupabaseClient } from "@supabase/supabase-js";

export type ExistingCompanyRow = {
  id: string;
  profile_id: string;
  ghl_opportunity_id: string;
  business_name: string | null;
  [column: string]: unknown;
};

// Business names are compared trimmed, whitespace-collapsed and
// case-insensitive, so "Acme  LLC " and "acme llc" are the same company.
export function normalizeBusinessName(name: string | null | undefined): string {
  return (name ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

// The company this portal profile already has under the same business name.
export async function findCompanyForProfile(
  admin: SupabaseClient,
  profileId: string,
  businessName: string
): Promise<ExistingCompanyRow | null> {
  const target = normalizeBusinessName(businessName);
  if (!target) return null;

  const { data, error } = await admin.from("companies").select("*").eq("profile_id", profileId);
  if (error) throw error;
  return ((data ?? []) as ExistingCompanyRow[]).find((c) => normalizeBusinessName(c.business_name) === target) ?? null;
}

// The portal company this GHL contact already has under the same business
// name, if any. Used so a retried intake (/onboard re-submit, webhook
// re-delivery) reuses the existing company instead of creating a second one.
// A different business name is a genuinely new company and returns null.
// Query errors are thrown rather than treated as "no match", so a failed
// lookup can never let a duplicate through.
export async function findExistingCompanyForContact(
  admin: SupabaseClient,
  ghlContactId: string,
  businessName: string
): Promise<{ profileId: string; company: ExistingCompanyRow } | null> {
  const target = normalizeBusinessName(businessName);
  if (!ghlContactId || !target) return null;

  const { data: profiles, error: profileError } = await admin.from("profiles").select("id").eq("ghl_contact_id", ghlContactId);
  if (profileError) throw profileError;
  const profileIds = (profiles ?? []).map((p) => p.id as string);
  if (profileIds.length === 0) return null;

  const { data: companies, error: companyError } = await admin.from("companies").select("*").in("profile_id", profileIds);
  if (companyError) throw companyError;

  const match = ((companies ?? []) as ExistingCompanyRow[]).find((c) => normalizeBusinessName(c.business_name) === target);
  return match ? { profileId: match.profile_id, company: match } : null;
}
