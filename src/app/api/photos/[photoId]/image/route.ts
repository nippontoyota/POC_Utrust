import { NextResponse } from "next/server";
import { resolveAuthorizedPhotoAccess } from "@/lib/photoAuth.server";

/**
 * Streams an authorized vehicle photo same-origin so the PTL canvas blur editor
 * can load and export image pixels without cross-origin tainted-canvas errors.
 */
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

  const { data: blob, error } = await access.service.storage
    .from("vehicle-photos")
    .download(access.photo.storage_path);

  if (error || !blob) {
    return NextResponse.json({ error: "Could not load photo" }, { status: 500 });
  }

  const buffer = await blob.arrayBuffer();
  return new NextResponse(buffer, {
    status: 200,
    headers: {
      "Content-Type": access.photo.mime_type || "image/jpeg",
      "Cache-Control": "no-store, max-age=0",
    },
  });
}
