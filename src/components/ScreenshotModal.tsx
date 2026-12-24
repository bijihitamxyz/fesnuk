"use client";

import { useEffect } from "react";
import { ExternalLink, X } from "lucide-react";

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
      className="fixed inset-0 z-50 flex items-end justify-center bg-zinc-950/55 backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl overflow-hidden rounded-t-2xl border border-zinc-200 bg-white sm:rounded-2xl"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex justify-center pt-2.5 sm:hidden">
          <span className="h-1 w-9 rounded-full bg-zinc-200" />
        </div>
        <div className="flex items-center justify-between gap-3 border-b border-zinc-100 px-4 py-3 sm:px-5 sm:py-3.5">
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold text-zinc-950">
              Preview Screenshot
            </h3>
            {(caption || timestamp) && (
              <p className="mt-0.5 truncate text-xs text-zinc-500">
                {timestamp && (
                  <span className="font-mono tabular-nums">{timestamp}</span>
                )}
                {timestamp && caption ? " · " : ""}
                {caption}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <a
              href={imgSrc}
              target="_blank"
              rel="noreferrer"
              className="btn-secondary !rounded-lg !px-2.5 !py-1.5 text-xs"
              title="Buka di tab baru"
            >
              <ExternalLink className="h-3.5 w-3.5 text-zinc-600" strokeWidth={1.65} />
              <span>Tab Baru</span>
            </a>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-200 text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
              aria-label="Tutup modal"
            >
              <X className="h-4 w-4" strokeWidth={1.65} />
            </button>
          </div>
        </div>

        <div className="max-h-[76vh] overflow-auto bg-[#f8f8f8] p-3 sm:p-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={imgSrc}
            alt={caption || "Screenshot aktivitas worker"}
            className="mx-auto h-auto max-w-full rounded-xl border border-zinc-200 bg-white"
          />
        </div>
      </div>
    </div>
  );
}
