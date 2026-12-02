"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Brush,
  CheckCircle2,
  EyeOff,
  Pencil,
  RotateCcw,
  Save,
  ShieldCheck,
  Square,
  Undo2,
  X,
} from "lucide-react";
import type { Tables } from "@/lib/supabase/database.types";
import { Button } from "@/components/ui/Button";

export type PtlPhotoRow = Pick<
  Tables<"case_photos">,
  "id" | "category" | "file_size_bytes" | "is_plate_visible" | "broker_visible"
>;

const CATEGORY_LABELS: Record<string, string> = {
  front: "Front",
  rear: "Rear",
  left: "Left side",
  right: "Right side",
  interior_odometer: "Interior / dashboard",
  other: "Additional",
  rc_book: "RC book / registration certificate",
};

const MAX_CANVAS_DIM = 1920;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_UNDO_STEPS = 15;

type BlurTool = "box" | "brush";
type BrushSize = "sm" | "md" | "lg";

function applyPixelBlurRegion(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  circleMask?: { cx: number; cy: number; r: number }
) {
  const cw = ctx.canvas.width;
  const ch = ctx.canvas.height;
  const rx = Math.max(0, Math.floor(x));
  const ry = Math.max(0, Math.floor(y));
  const rw = Math.min(cw - rx, Math.ceil(w));
  const rh = Math.min(ch - ry, Math.ceil(h));
  if (rw <= 1 || rh <= 1) return;

  const blockSize = Math.max(10, Math.round(Math.min(cw, ch) / 55));
  const smallW = Math.max(2, Math.round(rw / blockSize));
  const smallH = Math.max(2, Math.round(rh / blockSize));

  const offscreen = document.createElement("canvas");
  offscreen.width = smallW;
  offscreen.height = smallH;
  const offCtx = offscreen.getContext("2d");
  if (!offCtx) return;

  offCtx.imageSmoothingEnabled = true;
  offCtx.drawImage(ctx.canvas, rx, ry, rw, rh, 0, 0, smallW, smallH);

  ctx.save();
  if (circleMask) {
    ctx.beginPath();
    ctx.arc(circleMask.cx, circleMask.cy, circleMask.r, 0, Math.PI * 2);
    ctx.clip();
  }
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(offscreen, 0, 0, smallW, smallH, rx, ry, rw, rh);
  ctx.restore();
}

async function canvasToSafeJpegBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  const encode = (quality: number) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));

  let blob = await encode(0.9);
  if (blob && blob.size > MAX_UPLOAD_BYTES) {
    blob = await encode(0.76);
  }
  if (blob && blob.size > MAX_UPLOAD_BYTES) {
    blob = await encode(0.6);
  }
  if (!blob) {
    throw new Error("Could not encode edited image.");
  }
  return blob;
}

export function PtlPhotoGalleryEditor({
  photos: initialPhotos,
  canEdit,
}: {
  photos: PtlPhotoRow[];
  canEdit: boolean;
}) {
  const router = useRouter();
  const [editedOverrides, setEditedOverrides] = useState<Record<string, PtlPhotoRow>>({});
  const [versions, setVersions] = useState<Record<string, number>>({});
  const [activePhotoId, setActivePhotoId] = useState<string | null>(null);
  const [saveBanner, setSaveBanner] = useState<string | null>(null);

  const photos = initialPhotos.map((p) => editedOverrides[p.id] ?? p);

  const activePhoto = photos.find((p) => p.id === activePhotoId) ?? null;
  const unblurredVehiclePhotos = photos.filter(
    (p) => p.category !== "rc_book" && p.is_plate_visible
  );

  function handlePhotoSaved(updated: PtlPhotoRow) {
    setEditedOverrides((prev) => ({ ...prev, [updated.id]: updated }));
    setVersions((prev) => ({
      ...prev,
      [updated.id]: (prev[updated.id] ?? 0) + 1,
    }));
    const label = CATEGORY_LABELS[updated.category] ?? updated.category;
    setSaveBanner(
      updated.is_plate_visible
        ? `${label} photo saved.`
        : `${label} photo saved with number plate concealed.`
    );
    router.refresh();
  }

  if (photos.length === 0) {
    return <p className="text-sm text-zinc-500 dark:text-zinc-400">No photos.</p>;
  }

  return (
    <div className="space-y-4">
      {canEdit && unblurredVehiclePhotos.length > 0 && (
        <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <span>
            <strong>{unblurredVehiclePhotos.length}</strong> vehicle photo
            {unblurredVehiclePhotos.length === 1 ? " has" : "s have"} a visible number plate (
            {unblurredVehiclePhotos.map((p) => CATEGORY_LABELS[p.category] ?? p.category).join(", ")}).
            Click a photo and choose <strong>Edit / Blur Plate</strong> to blur the plate before or after assigning the PO.
          </span>
        </div>
      )}

      {saveBanner && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-medium text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {saveBanner}
          </span>
          <button
            type="button"
            onClick={() => setSaveBanner(null)}
            className="text-emerald-700 hover:opacity-75 dark:text-emerald-300"
            aria-label="Dismiss"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
        {photos.map((photo) => {
          const v = versions[photo.id] ?? 0;
          return (
            <PtlPhotoThumb
              key={`${photo.id}-${v}`}
              photo={photo}
              version={v}
              canEdit={canEdit && photo.category !== "rc_book"}
              onOpen={() => setActivePhotoId(photo.id)}
            />
          );
        })}
      </div>

      {activePhoto && (
        <PtlPhotoModal
          key={`${activePhoto.id}-${versions[activePhoto.id] ?? 0}`}
          photo={activePhoto}
          version={versions[activePhoto.id] ?? 0}
          canEdit={canEdit && activePhoto.category !== "rc_book"}
          onClose={() => setActivePhotoId(null)}
          onSaved={handlePhotoSaved}
        />
      )}
    </div>
  );
}

function PtlPhotoThumb({
  photo,
  version,
  canEdit,
  onOpen,
}: {
  photo: PtlPhotoRow;
  version: number;
  canEdit: boolean;
  onOpen: () => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/photos/${photo.id}/signed-url?v=${version}`)
      .then((res) => (res.ok ? res.json() : Promise.reject()))
      .then((data) => {
        if (!cancelled) setUrl(data.url);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [photo.id, version]);

  const isRcBook = photo.category === "rc_book";

  return (
    <div className="rounded-md border border-zinc-200 p-2 dark:border-zinc-800">
      <div className="mb-1 flex items-center justify-between gap-1">
        <p className="truncate text-xs font-medium text-zinc-600 dark:text-zinc-400">
          {CATEGORY_LABELS[photo.category] ?? photo.category}
        </p>
      </div>

      {failed ? (
        <div className="flex h-24 items-center justify-center rounded bg-zinc-100 text-xs text-zinc-400 dark:bg-zinc-800 dark:text-zinc-500">
          Unavailable
        </div>
      ) : url ? (
        <button
          type="button"
          onClick={onOpen}
          className="group relative block w-full overflow-hidden rounded"
          aria-label={`View ${canEdit ? "or edit " : ""}${CATEGORY_LABELS[photo.category] ?? photo.category} photo`}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={url}
            alt={photo.category}
            className="h-24 w-full rounded object-cover transition group-hover:scale-[1.02]"
          />
          {canEdit && (
            <span className="absolute right-1.5 top-1.5 inline-flex items-center gap-1 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">
              <Pencil className="h-2.5 w-2.5" />
              {photo.is_plate_visible ? "Blur Plate" : "Edit"}
            </span>
          )}
        </button>
      ) : (
        <div className="h-24 w-full animate-pulse rounded bg-zinc-100 dark:bg-zinc-800" />
      )}

      <div className="mt-1.5 flex items-center justify-between gap-1">
        <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
          {(photo.file_size_bytes / 1024).toFixed(0)} KB
        </span>
        {isRcBook ? (
          <span className="inline-flex items-center gap-1 rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
            <EyeOff className="h-2.5 w-2.5" />
            Private
          </span>
        ) : photo.is_plate_visible ? (
          <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
            Plate Visible
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
            <ShieldCheck className="h-2.5 w-2.5" />
            Plate Hidden
          </span>
        )}
      </div>
    </div>
  );
}

function PtlPhotoModal({
  photo,
  version,
  canEdit,
  onClose,
  onSaved,
}: {
  photo: PtlPhotoRow;
  version: number;
  canEdit: boolean;
  onClose: () => void;
  onSaved: (updated: PtlPhotoRow) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [viewUrl, setViewUrl] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [loadingEditor, setLoadingEditor] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [tool, setTool] = useState<BlurTool>("box");
  const [brushSize, setBrushSize] = useState<BrushSize>("md");
  const [markPlateHidden, setMarkPlateHidden] = useState(true);
  const [undoCount, setUndoCount] = useState(0);

  const originalImageDataRef = useRef<ImageData | null>(null);
  const undoStackRef = useRef<ImageData[]>([]);
  const dragSnapshotRef = useRef<ImageData | null>(null);
  const isDrawingRef = useRef(false);
  const startPointRef = useRef<{ x: number; y: number } | null>(null);
  const lastBrushPointRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/photos/${photo.id}/signed-url?v=${version}`)
      .then((res) => (res.ok ? res.json() : Promise.reject()))
      .then((data) => {
        if (!cancelled) setViewUrl(data.url);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [photo.id, version]);

  useEffect(() => {
    if (!editing) return;
    let cancelled = false;

    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const scale = Math.min(1, MAX_CANVAS_DIM / Math.max(img.naturalWidth, img.naturalHeight));
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      originalImageDataRef.current = ctx.getImageData(0, 0, canvas.width, canvas.height);
      setLoadingEditor(false);
    };
    img.onerror = () => {
      if (!cancelled) {
        setError("Could not load photo into editor.");
        setLoadingEditor(false);
      }
    };
    img.src = `/api/photos/${photo.id}/image?v=${version}`;

    return () => {
      cancelled = true;
    };
  }, [editing, photo.id, version]);

  function pushUndo(ctx: CanvasRenderingContext2D) {
    const snapshot = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
    undoStackRef.current.push(snapshot);
    if (undoStackRef.current.length > MAX_UNDO_STEPS) {
      undoStackRef.current.shift();
    }
    setUndoCount(undoStackRef.current.length);
  }

  function handleUndo() {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d", { willReadFrequently: true });
    const prev = undoStackRef.current.pop();
    if (ctx && prev) {
      ctx.putImageData(prev, 0, 0);
      setUndoCount(undoStackRef.current.length);
    }
  }

  function handleReset() {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d", { willReadFrequently: true });
    if (ctx && originalImageDataRef.current) {
      ctx.putImageData(originalImageDataRef.current, 0, 0);
      undoStackRef.current = [];
      setUndoCount(0);
    }
  }

  function getCanvasCoords(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  }

  function getBrushRadius(canvas: HTMLCanvasElement) {
    const minDim = Math.min(canvas.width, canvas.height);
    if (brushSize === "sm") return Math.max(16, Math.round(minDim * 0.03));
    if (brushSize === "lg") return Math.max(44, Math.round(minDim * 0.085));
    return Math.max(28, Math.round(minDim * 0.055));
  }

  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (loadingEditor || saving) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d", { willReadFrequently: true });
    if (!canvas || !ctx) return;

    canvas.setPointerCapture(e.pointerId);
    const pt = getCanvasCoords(e);
    isDrawingRef.current = true;

    if (tool === "box") {
      dragSnapshotRef.current = ctx.getImageData(0, 0, canvas.width, canvas.height);
      startPointRef.current = pt;
    } else {
      pushUndo(ctx);
      const r = getBrushRadius(canvas);
      applyPixelBlurRegion(ctx, pt.x - r, pt.y - r, r * 2, r * 2, { cx: pt.x, cy: pt.y, r });
      lastBrushPointRef.current = pt;
    }
  }

  function handlePointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!isDrawingRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d", { willReadFrequently: true });
    if (!canvas || !ctx) return;

    const pt = getCanvasCoords(e);

    if (tool === "box" && dragSnapshotRef.current && startPointRef.current) {
      ctx.putImageData(dragSnapshotRef.current, 0, 0);
      const x = Math.min(startPointRef.current.x, pt.x);
      const y = Math.min(startPointRef.current.y, pt.y);
      const w = Math.abs(pt.x - startPointRef.current.x);
      const h = Math.abs(pt.y - startPointRef.current.y);

      ctx.save();
      ctx.fillStyle = "rgba(245, 158, 11, 0.22)";
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = "#f59e0b";
      ctx.lineWidth = Math.max(2, Math.round(canvas.width / 350));
      ctx.setLineDash([8, 6]);
      ctx.strokeRect(x, y, w, h);
      ctx.restore();
    } else if (tool === "brush" && lastBrushPointRef.current) {
      const r = getBrushRadius(canvas);
      const dx = pt.x - lastBrushPointRef.current.x;
      const dy = pt.y - lastBrushPointRef.current.y;
      const dist = Math.hypot(dx, dy);
      const step = Math.max(4, r * 0.35);
      const steps = Math.max(1, Math.ceil(dist / step));

      for (let i = 1; i <= steps; i++) {
        const cx = lastBrushPointRef.current.x + (dx * i) / steps;
        const cy = lastBrushPointRef.current.y + (dy * i) / steps;
        applyPixelBlurRegion(ctx, cx - r, cy - r, r * 2, r * 2, { cx, cy, r });
      }
      lastBrushPointRef.current = pt;
    }
  }

  function handlePointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;

    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d", { willReadFrequently: true });
    if (!canvas || !ctx) return;

    if (canvas.hasPointerCapture(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId);
    }

    if (tool === "box" && dragSnapshotRef.current && startPointRef.current) {
      const pt = getCanvasCoords(e);
      ctx.putImageData(dragSnapshotRef.current, 0, 0);
      const x = Math.min(startPointRef.current.x, pt.x);
      const y = Math.min(startPointRef.current.y, pt.y);
      const w = Math.abs(pt.x - startPointRef.current.x);
      const h = Math.abs(pt.y - startPointRef.current.y);

      if (w >= 6 && h >= 6) {
        pushUndo(ctx);
        applyPixelBlurRegion(ctx, x, y, w, h);
      }
      dragSnapshotRef.current = null;
      startPointRef.current = null;
    }
    lastBrushPointRef.current = null;
  }

  async function handleSaveBlur() {
    const canvas = canvasRef.current;
    if (!canvas || undoCount === 0) {
      setError("Blur the number plate first using Box or Brush before saving.");
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const blob = await canvasToSafeJpegBlob(canvas);
      const formData = new FormData();
      formData.append("file", blob, "blurred-plate.jpg");
      formData.append("markPlateHidden", String(markPlateHidden));

      const res = await fetch(`/api/photos/${photo.id}/blur`, {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Failed to save blurred photo");
      }

      setEditing(false);
      onSaved(data.photo as PtlPhotoRow);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to save edited photo");
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      onCancel={(e) => {
        e.preventDefault();
        if (!saving) onClose();
      }}
      className="fixed m-auto max-h-[95dvh] w-[min(96vw,1000px)] rounded-xl bg-white p-4 shadow-2xl backdrop:bg-black/75 dark:bg-zinc-900"
      aria-label={`${CATEGORY_LABELS[photo.category] ?? photo.category} photo`}
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {CATEGORY_LABELS[photo.category] ?? photo.category}
          </span>
          {photo.category !== "rc_book" && (
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                photo.is_plate_visible
                  ? "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300"
                  : "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
              }`}
            >
              {photo.is_plate_visible ? "Plate Visible" : "Plate Concealed"}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {canEdit && !editing && (
            <Button
              type="button"
              onClick={() => {
                setLoadingEditor(true);
                setError(null);
                undoStackRef.current = [];
                setUndoCount(0);
                setMarkPlateHidden(true);
                setEditing(true);
              }}
              className="gap-1.5 px-3 py-1.5 text-xs"
            >
              <Pencil className="h-3.5 w-3.5" />
              Edit / Blur Plate
            </Button>
          )}
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            title="Close photo"
            aria-label="Close photo"
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
          >
            <X size={20} />
          </button>
        </div>
      </div>

      {editing ? (
        <div className="space-y-3">
          {/* Editor toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-200 bg-zinc-50 p-2 dark:border-zinc-800 dark:bg-zinc-800/50">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setTool("box")}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
                  tool === "box"
                    ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                    : "bg-white text-zinc-700 hover:bg-zinc-100 dark:bg-zinc-900 dark:text-zinc-300"
                }`}
              >
                <Square className="h-3.5 w-3.5" />
                Box Blur
              </button>
              <button
                type="button"
                onClick={() => setTool("brush")}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
                  tool === "brush"
                    ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                    : "bg-white text-zinc-700 hover:bg-zinc-100 dark:bg-zinc-900 dark:text-zinc-300"
                }`}
              >
                <Brush className="h-3.5 w-3.5" />
                Brush
              </button>

              {tool === "brush" && (
                <div className="ml-1 flex items-center gap-1 border-l border-zinc-300 pl-2 dark:border-zinc-700">
                  {(["sm", "md", "lg"] as BrushSize[]).map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={() => setBrushSize(sz)}
                      className={`rounded px-2 py-1 text-[11px] font-semibold uppercase ${
                        brushSize === sz
                          ? "bg-amber-500 text-white"
                          : "bg-white text-zinc-600 dark:bg-zinc-900 dark:text-zinc-300"
                      }`}
                    >
                      {sz}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={undoCount === 0 || saving}
                onClick={handleUndo}
                className="inline-flex items-center gap-1 rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
              >
                <Undo2 className="h-3.5 w-3.5" />
                Undo
              </button>
              <button
                type="button"
                disabled={undoCount === 0 || saving}
                onClick={handleReset}
                className="inline-flex items-center gap-1 rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset
              </button>
            </div>
          </div>

          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            {tool === "box"
              ? "Drag a rectangle directly over the vehicle number plate to blur it."
              : "Drag across the number plate with the brush to blur it."}
          </p>

          <div className="relative flex min-h-[260px] items-center justify-center overflow-hidden rounded-lg bg-zinc-950/90 p-2">
            {loadingEditor && (
              <div className="flex items-center gap-2 text-xs text-zinc-300">
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                Loading photo editor...
              </div>
            )}
            <canvas
              ref={canvasRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className={`max-h-[60dvh] max-w-full touch-none select-none rounded ${
                loadingEditor ? "hidden" : "cursor-crosshair"
              }`}
            />
          </div>

          {error && (
            <p className="rounded-md bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950/50 dark:text-red-300">
              {error}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-200 pt-3 dark:border-zinc-800">
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-zinc-700 dark:text-zinc-300">
              <input
                type="checkbox"
                checked={markPlateHidden}
                onChange={(e) => setMarkPlateHidden(e.target.checked)}
                className="h-4 w-4 accent-emerald-600"
              />
              Mark number plate as concealed (allow broker sharing)
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  setEditing(false);
                  setError(null);
                }}
                className="rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                Cancel
              </button>
              <Button
                type="button"
                disabled={saving || loadingEditor || undoCount === 0}
                onClick={handleSaveBlur}
                className="gap-1.5 bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                <Save className="h-3.5 w-3.5" />
                {saving ? "Saving..." : "Save Blurred Photo"}
              </Button>
            </div>
          </div>
        </div>
      ) : viewUrl ? (
        /* eslint-disable-next-line @next/next/no-img-element */
        <img
          src={viewUrl}
          alt={photo.category}
          className="max-h-[78dvh] w-full rounded object-contain"
        />
      ) : (
        <div className="h-64 w-full animate-pulse rounded bg-zinc-100 dark:bg-zinc-800" />
      )}
    </dialog>
  );
}
