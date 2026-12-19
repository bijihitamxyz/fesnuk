"use client";

import { useEffect } from "react";
import { X, ExternalLink } from "lucide-react";

export function resolveScreenshotApiUrl(screenshotPath: string): string {
  const clean =
    screenshotPath.trim().split(/[?#]/)[0]?.replace(/\\/g, "/") ?? "";
  const normalized = clean
    .replace(/^\/+api\/screenshots\//i, "")
    .replace(/^\/+screenshots\//i, "");
  const parts = normalized.split("/").filter(Boolean);
  const rawFilename = parts[parts.length - 1] ?? "";
  if (!rawFilename) return "";

  let decoded = rawFilename;
  try {
    decoded = decodeURIComponent(rawFilename);
  } catch {
    decoded = rawFilename;
  }

  return `/api/screenshots/${encodeURIComponent(decoded)}`;
}

interface ScreenshotModalProps {
  screenshotPath: string | null;
  caption?: string;
  timestamp?: string;
  onClose: () => void;
}

export function ScreenshotModal({
  screenshotPath,
  caption,
  timestamp,
  onClose,
}: ScreenshotModalProps) {
  useEffect(() => {
    if (!screenshotPath) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [screenshotPath, onClose]);

  if (!screenshotPath) return null;

  const imgSrc = resolveScreenshotApiUrl(screenshotPath);
  if (!imgSrc) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl overflow-hidden rounded-lg border border-neutral-200 bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-neutral-200 px-5 py-3.5">
          <div className="min-w-0 pr-4">
            <h3 className="truncate text-sm font-semibold text-neutral-900">
              Preview Tangkapan Layar Browser
            </h3>
            {(caption || timestamp) && (
              <p className="mt-0.5 truncate text-xs text-neutral-500">
                {timestamp ? `${timestamp} — ` : ""}
                {caption}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            <a
              href={imgSrc}
              target="_blank"
              rel="noreferrer"
              className="btn-secondary !px-2.5 !py-1.5 text-xs"
              title="Buka ukuran penuh"
            >
              <ExternalLink className="h-3.5 w-3.5 text-neutral-900" strokeWidth={1.75} />
              <span>Tab Baru</span>
            </a>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-neutral-200 p-1.5 text-neutral-700 hover:bg-neutral-100 hover:text-neutral-900"
              aria-label="Tutup modal"
            >
              <X className="h-4 w-4" strokeWidth={1.75} />
            </button>
          </div>
        </div>

        <div className="max-h-[75vh] overflow-auto bg-neutral-100 p-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={imgSrc}
            alt={caption || "Screenshot aktivitas worker"}
            className="mx-auto h-auto max-w-full rounded border border-neutral-300 bg-white"
          />
        </div>
      </div>
    </div>
  );
}
