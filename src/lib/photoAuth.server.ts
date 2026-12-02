import "server-only";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";

export type PhotoAuthSuccess = {
  ok: true;
  userId: string;
  service: ReturnType<typeof createServiceClient>;
  photo: {
    id: string;
    storage_path: string;
    category: string;
    is_plate_visible: boolean;
    broker_visible: boolean;
    case_id: string;
    mime_type: string;
  };
  caseRow: {
    id: string;
    sales_officer_id: string;
    assigned_po_id: string | null;
    branch_id: string;
    status: string;
    broker_consent: boolean | null;
    broker_broadcast_at: string | null;
  };
  canRead: boolean;
  canPtlBlur: boolean;
  blurDenialReason?: string;
};

export type PhotoAuthError = {
  ok: false;
  status: number;
  error: string;
};

const PTL_BLUR_ALLOWED_STATUSES = new Set([
  "pending_assignment",
  "pending_evaluation",
  "listed_for_brokers",
]);

/**
 * Centralized authorization check for vehicle photos.
 * Preserves the rule that brokers only ever see plate-hidden, approved photos on listed cases,
 * and allows branch-scoped active PTLs to blur non-RC vehicle photos before broadcast.
 */
export async function resolveAuthorizedPhotoAccess(
  photoId: string
): Promise<PhotoAuthSuccess | PhotoAuthError> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { ok: false, status: 401, error: "Not authenticated" };
  }

  const service = createServiceClient();

  const { data: photo } = await service
    .from("case_photos")
    .select("id, storage_path, category, is_plate_visible, broker_visible, case_id, mime_type")
    .eq("id", photoId)
    .single();

  if (!photo) {
    return { ok: false, status: 404, error: "Not found" };
  }

  const { data: caseRow } = await service
    .from("cases")
    .select("id, sales_officer_id, assigned_po_id, branch_id, status, broker_consent, broker_broadcast_at")
    .eq("id", photo.case_id)
    .single();

  if (!caseRow) {
    return { ok: false, status: 404, error: "Not found" };
  }

  const [{ data: profile }, { data: broker }] = await Promise.all([
    service.from("profiles").select("role, branch_id, cluster_id, is_active").eq("id", user.id).maybeSingle(),
    service.from("brokers").select("status, suspended_at").eq("id", user.id).maybeSingle(),
  ]);

  let canRead = false;
  let isBranchPtl = false;

  if (profile?.is_active) {
    if (profile.role === "sales_officer" && caseRow.sales_officer_id === user.id) canRead = true;
    if (profile.role === "purchase_officer" && caseRow.assigned_po_id === user.id) canRead = true;
    if (profile.role === "sales_manager" && profile.branch_id === caseRow.branch_id) canRead = true;
    if (profile.role === "po_manager" && caseRow.assigned_po_id !== null) canRead = true;
    if (profile.role === "cluster_manager") {
      const { data: branch } = await service.from("branches").select("cluster_id").eq("id", caseRow.branch_id).single();
      if (branch?.cluster_id === profile.cluster_id) canRead = true;
    }
    if (profile.role === "broker_coordinator" && caseRow.broker_consent) canRead = true;
    if (profile.role === "ptl") {
      const { data: ptlBranch } = await service
        .from("ptl_branches")
        .select("branch_id")
        .eq("ptl_id", user.id)
        .eq("branch_id", caseRow.branch_id)
        .maybeSingle();
      if (ptlBranch) {
        canRead = true;
        isBranchPtl = true;
      }
    }
  } else if (!profile && broker && broker.status === "approved" && !broker.suspended_at) {
    // Brokers only ever see plate-hidden photos on listed cases -- never the
    // reverse. This is the one place that rule is enforced, deliberately
    // centralized rather than duplicated across every caller.
    const listedStatuses = ["listed_for_brokers", "broker_offer_selected"];
    if (
      listedStatuses.includes(caseRow.status) &&
      caseRow.broker_consent &&
      photo.category !== "rc_book" &&
      photo.broker_visible &&
      !photo.is_plate_visible
    ) {
      canRead = true;
    }
  }

  let canPtlBlur = false;
  let blurDenialReason: string | undefined;

  if (!isBranchPtl) {
    blurDenialReason = "Only an active PTL covering this branch can edit vehicle photos.";
  } else if (photo.category === "rc_book") {
    blurDenialReason = "RC book photos are private and cannot be edited here.";
  } else if (!PTL_BLUR_ALLOWED_STATUSES.has(caseRow.status)) {
    blurDenialReason = "Photos can only be edited before a broker offer is selected or closed.";
  } else if (caseRow.status === "listed_for_brokers" && caseRow.broker_broadcast_at) {
    blurDenialReason = "Photos cannot be edited after the panel broker WhatsApp broadcast has been sent.";
  } else {
    canPtlBlur = true;
  }

  return {
    ok: true,
    userId: user.id,
    service,
    photo,
    caseRow,
    canRead,
    canPtlBlur,
    blurDenialReason,
  };
}
