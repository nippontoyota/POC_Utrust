import { NextResponse } from "next/server";
import { resolveAuthorizedPhotoAccess } from "@/lib/photoAuth.server";

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function hasValidImageMagicBytes(buf: Buffer, mimeType: string): boolean {
  if (buf.length < 12) return false;
  if (mimeType === "image/jpeg") {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (mimeType === "image/png") {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (mimeType === "image/webp") {
    return (
      buf.subarray(0, 4).toString("ascii") === "RIFF" &&
      buf.subarray(8, 12).toString("ascii") === "WEBP"
    );
  }
  return false;
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ photoId: string }> }
) {
  const { photoId } = await params;
  const access = await resolveAuthorizedPhotoAccess(photoId);

  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }

  if (!access.canPtlBlur) {
    return NextResponse.json(
      { error: access.blurDenialReason || "Forbidden" },
      { status: 403 }
    );
  }

  const formData = await request.formData().catch(() => null);
  if (!formData) {
    return NextResponse.json({ error: "Invalid multipart form data" }, { status: 400 });
  }

  const file = formData.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Missing edited image file" }, { status: 400 });
  }

  if (!ALLOWED_MIME_TYPES.has(file.type)) {
    return NextResponse.json({ error: "Only JPEG, PNG, or WebP images are supported" }, { status: 400 });
  }

  if (file.size <= 0 || file.size > MAX_FILE_BYTES) {
    return NextResponse.json({ error: "Edited photo must be between 1 byte and 5 MB" }, { status: 400 });
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  if (!hasValidImageMagicBytes(buffer, file.type)) {
    return NextResponse.json({ error: "Uploaded file is not a valid image" }, { status: 400 });
  }

  const markPlateHiddenRaw = formData.get("markPlateHidden");
  const markPlateHidden = markPlateHiddenRaw === null ? true : markPlateHiddenRaw !== "false";

  const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
  const newPath = `${access.caseRow.id}/${crypto.randomUUID()}.${ext}`;
  const oldPath = access.photo.storage_path;

  const { error: uploadError } = await access.service.storage
    .from("vehicle-photos")
    .upload(newPath, buffer, {
      contentType: file.type,
      upsert: false,
    });

  if (uploadError) {
    return NextResponse.json({ error: uploadError.message }, { status: 500 });
  }

  // Enforce broker_photo_no_plate check constraint: broker_visible can only be true when plate is concealed
  const nextPlateVisible = !markPlateHidden;
  const nextBrokerVisible = access.photo.category !== "rc_book" && markPlateHidden;

  const { data: updatedPhoto, error: updateError } = await access.service
    .from("case_photos")
    .update({
      storage_path: newPath,
      file_size_bytes: buffer.length,
      mime_type: file.type,
      is_plate_visible: nextPlateVisible,
      broker_visible: nextBrokerVisible,
    })
    .eq("id", photoId)
    .select("id, category, file_size_bytes, is_plate_visible, broker_visible")
    .single();

  if (updateError || !updatedPhoto) {
    await access.service.storage.from("vehicle-photos").remove([newPath]);
    return NextResponse.json(
      { error: updateError?.message || "Failed to update photo record" },
      { status: 500 }
    );
  }

  if (oldPath && oldPath !== newPath) {
    await access.service.storage.from("vehicle-photos").remove([oldPath]);
  }

  await access.service.from("case_events").insert({
    case_id: access.caseRow.id,
    event_type: "photo_plate_blurred",
    actor_id: access.userId,
    actor_role: "ptl",
    metadata: {
      photo_id: photoId,
      category: access.photo.category,
      is_plate_visible: nextPlateVisible,
      broker_visible: nextBrokerVisible,
    },
  });

  return NextResponse.json({
    ok: true,
    photo: updatedPhoto,
  });
}
