import type { SupabaseClient } from "@supabase/supabase-js";

// Team members who can be picked as a client's assignee (the Assign /
// per-service Assign dropdowns). Internal AutoLoopers/test accounts are left
// out so one can't be chosen as a real client's assignee - team_members has no
// "internal" flag, so the email domain is the only marker. Display-only joins
// that show an already-assigned name must NOT use this: they should keep
// showing whoever is assigned, internal or not.
export async function assignableTeamMembers(supabase: SupabaseClient) {
  return supabase
    .from("team_members")
    .select("id, full_name")
    .not("email", "ilike", "%@autoloopers.com")
    .order("full_name", { ascending: true });
}
