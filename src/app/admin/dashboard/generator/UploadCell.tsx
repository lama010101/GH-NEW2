"use client";

// IMG-FEAT-ADMINUPLOAD-1230-001 — per-row replacement image upload.

import { useState } from "react";
import { useRouter } from "next/navigation";

const MAX_WIDTH = 1568;

/** Downscale and re-encode in the browser so large exports fit the request limit. */
async function shrink(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_WIDTH / bitmap.width);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const encode = (type: string) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.9));
  const webp = await encode("image/webp");
  const blob = webp?.type === "image/webp" ? webp : await encode("image/jpeg");
  if (!blob) throw new Error("could not encode image");
  return blob;
}

export function UploadCell({ eventId, retired }: { eventId: string; retired: boolean }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [restore, setRestore] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  function pick(next: File | null) {
    if (preview) URL.revokeObjectURL(preview);
    setFile(next);
    setPreview(next ? URL.createObjectURL(next) : null);
    setMessage(null);
  }

  async function upload() {
    if (!file) return;
    setBusy(true);
    setMessage(null);
    try {
      const form = new FormData();
      form.set("event_id", eventId);
      form.set("file", await shrink(file), "upload");
      form.set("restore", String(retired && restore));
      const res = await fetch("/api/admin/generator/upload", { method: "POST", body: form });
      const json = (await res.json()) as { error?: string; restored?: boolean };
      if (!res.ok) {
        setMessage(json.error ?? `HTTP ${res.status}`);
        return;
      }
      pick(null);
      setMessage(json.restored ? "uploaded, back in play" : "uploaded");
      router.refresh();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "upload failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <input
        type="file"
        accept="image/jpeg,image/png,image/webp"
        aria-label="Replacement image"
        onChange={(e) => pick(e.target.files?.[0] ?? null)}
      />
      {preview && (
        <div style={{ marginTop: 6 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={preview} alt="replacement preview" style={{ maxWidth: 240, borderRadius: 8 }} />
          {retired && (
            <label style={{ display: "block" }}>
              <input type="checkbox" checked={restore} onChange={(e) => setRestore(e.target.checked)} />{" "}
              Put back in play
            </label>
          )}
          <button type="button" className="ops-btn ops-btn-primary" disabled={busy} onClick={upload}>
            {busy ? "Uploading…" : "Upload"}
          </button>
        </div>
      )}
      {message && <div>{message}</div>}
    </div>
  );
}
