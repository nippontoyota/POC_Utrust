"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export async function createDraftCase() {
  const supabase = await createClient();

  const { data: caseId, error } = await supabase.rpc("create_draft_case");

  if (error || !caseId) {
    throw new Error(error?.message ?? "Failed to create case");
  }

  redirect(`/so/cases/${caseId}`);
}
