"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Image as ImageIcon,
  RefreshCw,
  Trash2,
} from "lucide-react";
import type { ActivityLogRow, LogLevel } from "@/db/schema";
import { LogLevelBadge } from "@/components/StatusBadge";
import { ScreenshotModal } from "@/components/ScreenshotModal";

type FilterLevel = "ALL" | LogLevel;

const FILTER_TABS: { id: FilterLevel; label: string }[] = [
  { id: "ALL", label: "Semua" },
  { id: "INFO", label: "Info" },
  { id: "WARN", label: "Warn" },
  { id: "ERROR", label: "Error" },
  { id: "CHECKPOINT", label: "Checkpoint" },
];

const PAGE_SIZE = 30;

function formatFullTimestamp(iso: string): string {
  try {
    return new Date(iso).toLocaleString("id-ID", {
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return iso;
  }
}

function formatCompactTimestamp(iso: string): string {
  try {
    return new Date(iso).toLocaleString("id-ID", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return iso;
  }
}

export default function ActivityLogsPage() {
  const [level, setLevel] = useState<FilterLevel>("ALL");
  const [offset, setOffset] = useState(0);
  const [logs, setLogs] = useState<ActivityLogRow[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<Record<FilterLevel, number>>({
    ALL: 0,
    INFO: 0,
    WARN: 0,
    ERROR: 0,
    CHECKPOINT: 0,
  });
  const [loading, setLoading] = useState(true);
  const [selectedLog, setSelectedLog] = useState<ActivityLogRow | null>(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        level,
        limit: String(PAGE_SIZE),
        offset: String(offset),
      });
      const res = await fetch(`/api/logs?${params.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        logs: ActivityLogRow[];
        total: number;
        counts: Record<FilterLevel, number>;
      };
      setLogs(data.logs);
      setTotal(data.total);
      setCounts(data.counts);
    } finally {
      setLoading(false);
    }
  }, [level, offset]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  function handleChangeLevel(next: FilterLevel) {
    setLevel(next);
    setOffset(0);
  }

  async function handleClearLogs() {
    if (!window.confirm("Bersihkan seluruh riwayat log aktivitas?")) return;
    await fetch("/api/logs", { method: "DELETE" });
    setOffset(0);
    await loadLogs();
  }

  const canPrev = offset > 0;
  const canNext = offset + PAGE_SIZE < total;

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Header */}
      <header className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-zinc-950 sm:text-xl">
            Riwayat Aktivitas
          </h1>
          <p className="mt-0.5 text-xs text-zinc-500 sm:text-sm">
            Log lengkap eksekusi worker, tautan postingan, dan bukti screenshot.
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => void loadLogs()}
            disabled={loading}
            aria-label="Muat ulang riwayat"
            title="Muat ulang"
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-zinc-200 bg-white text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950 disabled:opacity-50"
          >
            <RefreshCw
              className={`h-4 w-4 ${loading ? "animate-spin" : ""}`}
              strokeWidth={1.75}
            />
          </button>
          {counts.ALL > 0 && (
            <button
              type="button"
              onClick={() => void handleClearLogs()}
              className="btn-secondary !px-3 !py-2 text-xs"
            >
              <Trash2 className="h-3.5 w-3.5 text-zinc-600" strokeWidth={1.75} />
              <span className="hidden sm:inline">Bersihkan</span>
            </button>
          )}
        </div>
      </header>

      {/* Filter Pills */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
        {FILTER_TABS.map((tab) => {
          const active = level === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => handleChangeLevel(tab.id)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                active
                  ? "border-zinc-950 bg-zinc-950 text-white"
                  : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 hover:text-zinc-950"
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none ${
                  active
                    ? "bg-white/20 text-white"
                    : "bg-zinc-100 text-zinc-500"
                }`}
              >
                {counts[tab.id] ?? 0}
              </span>
            </button>
          );
        })}
      </div>

      {/* Log List (Mobile) + Table (Desktop) */}
      <section className="card-surface overflow-hidden">
        {loading && logs.length === 0 ? (
          <div className="px-4 py-12 text-center text-xs text-zinc-500 sm:text-sm">
            Memuat riwayat log...
          </div>
        ) : logs.length === 0 ? (
          <div className="px-4 py-12 text-center text-xs text-zinc-500 sm:text-sm">
            Tidak ada log untuk filter <strong className="text-zinc-900">{level}</strong>.
          </div>
        ) : (
          <>
            {/* Mobile Compact Feed (< md) */}
            <div className="divide-y divide-zinc-100 md:hidden">
              {logs.map((row) => (
                <div key={row.id} className="space-y-1.5 px-4 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <LogLevelBadge level={row.level} />
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-zinc-400">
                      {formatCompactTimestamp(row.createdAt)}
                    </span>
                  </div>
                  <p className="break-words text-xs leading-relaxed text-zinc-800">
                    {row.message}
                  </p>
                  {(row.postUrl || row.screenshotPath) && (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {row.postUrl && (
                        <a
                          href={row.postUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50"
                        >
                          <span>Post</span>
                          <ExternalLink className="h-3 w-3" strokeWidth={1.75} />
                        </a>
                      )}
                      {row.screenshotPath && (
                        <button
                          type="button"
                          onClick={() => setSelectedLog(row)}
                          className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50"
                        >
                          <ImageIcon className="h-3 w-3" strokeWidth={1.75} />
                          <span>Screenshot</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>

            {/* Desktop Table (md+) */}
            <div className="hidden overflow-x-auto md:block">
              <table className="min-w-full divide-y divide-zinc-200 text-left text-sm">
                <thead className="bg-zinc-50 text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
                  <tr>
                    <th className="whitespace-nowrap px-4 py-3">Waktu</th>
                    <th className="whitespace-nowrap px-4 py-3">Level</th>
                    <th className="px-4 py-3">Aktivitas</th>
                    <th className="whitespace-nowrap px-4 py-3 text-right">
                      Aksi
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 bg-white">
                  {logs.map((row) => (
                    <tr key={row.id} className="hover:bg-zinc-50/70">
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-xs tabular-nums text-zinc-500">
                        {formatCompactTimestamp(row.createdAt)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <LogLevelBadge level={row.level} />
                      </td>
                      <td className="max-w-xl px-4 py-3 text-xs leading-relaxed text-zinc-800 sm:text-sm">
                        <p className="break-words">{row.message}</p>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {row.postUrl && (
                            <a
                              href={row.postUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-50 hover:text-zinc-950"
                            >
                              <span>Post</span>
                              <ExternalLink className="h-3 w-3" strokeWidth={1.75} />
                            </a>
                          )}
                          {row.screenshotPath && (
                            <button
                              type="button"
                              onClick={() => setSelectedLog(row)}
                              className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-50 hover:text-zinc-950"
                            >
                              <ImageIcon className="h-3 w-3" strokeWidth={1.75} />
                              <span>Screenshot</span>
                            </button>
                          )}
                          {!row.postUrl && !row.screenshotPath && (
                            <span className="text-xs text-zinc-300">—</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {/* Pagination Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 bg-zinc-50 px-4 py-3 text-xs text-zinc-500">
          <span className="tabular-nums">
            {total === 0 ? 0 : offset + 1}–{Math.min(offset + PAGE_SIZE, total)}{" "}
            dari {total} entri
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={!canPrev}
              onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
              className="btn-secondary !rounded-lg !px-2.5 !py-1.5 text-xs"
            >
              <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Sebelumnya</span>
            </button>
            <button
              type="button"
              disabled={!canNext}
              onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
              className="btn-secondary !rounded-lg !px-2.5 !py-1.5 text-xs"
            >
              <span>Berikutnya</span>
              <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} />
            </button>
          </div>
        </div>
      </section>

      <ScreenshotModal
        screenshotPath={selectedLog?.screenshotPath ?? null}
        caption={selectedLog?.message}
        timestamp={
          selectedLog ? formatFullTimestamp(selectedLog.createdAt) : undefined
        }
        onClose={() => setSelectedLog(null)}
      />
    </div>
  );
}
