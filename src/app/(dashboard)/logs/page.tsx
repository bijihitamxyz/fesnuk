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

const FILTER_TABS: FilterLevel[] = [
  "ALL",
  "INFO",
  "WARN",
  "ERROR",
  "CHECKPOINT",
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
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="text-left">
          <h1 className="text-xl font-semibold tracking-tight text-neutral-900">
            Log Aktivitas
          </h1>
          <p className="mt-0.5 text-sm text-neutral-500">
            Riwayat lengkap eksekusi worker, tautan postingan, dan tangkapan layar error/checkpoint.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadLogs()}
            disabled={loading}
            className="btn-secondary text-xs"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 text-neutral-900 ${loading ? "animate-spin" : ""}`}
              strokeWidth={1.75}
            />
            <span>Muat Ulang</span>
          </button>
          {counts.ALL > 0 && (
            <button
              type="button"
              onClick={() => void handleClearLogs()}
              className="btn-secondary text-xs"
            >
              <Trash2 className="h-3.5 w-3.5 text-neutral-900" strokeWidth={1.75} />
              <span>Bersihkan</span>
            </button>
          )}
        </div>
      </div>

      {/* Filter Tabs */}
      <div className="flex flex-wrap gap-2">
        {FILTER_TABS.map((tab) => {
          const active = level === tab;
          return (
            <button
              key={tab}
              type="button"
              onClick={() => handleChangeLevel(tab)}
              className={`inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                active
                  ? "border-neutral-900 bg-neutral-900 text-white"
                  : "border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50"
              }`}
            >
              <span>{tab}</span>
              <span
                className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                  active
                    ? "bg-white/20 text-white"
                    : "bg-neutral-100 text-neutral-600"
                }`}
              >
                {counts[tab] ?? 0}
              </span>
            </button>
          );
        })}
      </div>

      {/* Table */}
      <section className="card-surface overflow-hidden">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-neutral-200 text-left text-sm">
            <thead className="bg-neutral-50 text-xs font-semibold uppercase tracking-wide text-neutral-600">
              <tr>
                <th className="whitespace-nowrap px-4 py-3">Waktu</th>
                <th className="whitespace-nowrap px-4 py-3">Level</th>
                <th className="px-4 py-3">Pesan Aktivitas</th>
                <th className="whitespace-nowrap px-4 py-3 text-right">
                  Bukti / Tautan
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200 bg-white">
              {loading && logs.length === 0 ? (
                <tr>
                  <td
                    colSpan={4}
                    className="px-4 py-10 text-center text-sm text-neutral-500"
                  >
                    Memuat riwayat log...
                  </td>
                </tr>
              ) : logs.length === 0 ? (
                <tr>
                  <td
                    colSpan={4}
                    className="px-4 py-10 text-center text-sm text-neutral-500"
                  >
                    Tidak ada log untuk filter <strong>{level}</strong>.
                  </td>
                </tr>
              ) : (
                logs.map((row) => (
                  <tr key={row.id} className="hover:bg-neutral-50/70">
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-neutral-500">
                      {formatFullTimestamp(row.createdAt)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <LogLevelBadge level={row.level} />
                    </td>
                    <td className="max-w-xl px-4 py-3 text-sm text-neutral-900">
                      <p className="break-words">{row.message}</p>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      <div className="inline-flex items-center justify-end gap-2">
                        {row.postUrl && (
                          <a
                            href={row.postUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="btn-secondary !px-2.5 !py-1 text-xs"
                          >
                            <span>Post</span>
                            <ExternalLink className="h-3 w-3 text-neutral-900" strokeWidth={1.75} />
                          </a>
                        )}
                        {row.screenshotPath && (
                          <button
                            type="button"
                            onClick={() => setSelectedLog(row)}
                            className="btn-secondary !px-2.5 !py-1 text-xs"
                          >
                            <ImageIcon className="h-3.5 w-3.5 text-neutral-900" strokeWidth={1.75} />
                            <span>Screenshot</span>
                          </button>
                        )}
                        {!row.postUrl && !row.screenshotPath && (
                          <span className="text-xs text-neutral-300">—</span>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        <div className="flex items-center justify-between border-t border-neutral-200 bg-neutral-50 px-4 py-3 text-xs text-neutral-600">
          <span>
            Menampilkan {total === 0 ? 0 : offset + 1}–
            {Math.min(offset + PAGE_SIZE, total)} dari {total} entri
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!canPrev}
              onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
              className="btn-secondary !px-2.5 !py-1 text-xs"
            >
              <ChevronLeft className="h-3.5 w-3.5 text-neutral-900" strokeWidth={1.75} />
              <span>Sebelumnya</span>
            </button>
            <button
              type="button"
              disabled={!canNext}
              onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
              className="btn-secondary !px-2.5 !py-1 text-xs"
            >
              <span>Berikutnya</span>
              <ChevronRight className="h-3.5 w-3.5 text-neutral-900" strokeWidth={1.75} />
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
