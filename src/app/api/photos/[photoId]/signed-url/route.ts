import { NextResponse } from "next/server";
import { resolveAuthorizedPhotoAccess } from "@/lib/photoAuth.server";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ photoId: string }> }
) {
  const { photoId } = await params;
  const access = await resolveAuthorizedPhotoAccess(photoId);

  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }

  if (!access.canRead) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { data: signed, error } = await access.service.storage
    .from("vehicle-photos")
    .createSignedUrl(access.photo.storage_path, 300);

  if (error || !signed) {
    return NextResponse.json({ error: "Could not generate signed URL" }, { status: 500 });
  }

  return NextResponse.json({ url: signed.signedUrl });
}
