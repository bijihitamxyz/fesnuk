"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Clock,
  ExternalLink,
  Image as ImageIcon,
  MessageSquare,
  Play,
  RefreshCw,
  SkipForward,
  Square,
  ThumbsUp,
} from "lucide-react";
import type { AccountStatus, ActivityLogRow } from "@/db/schema";
import { LogLevelBadge, WorkerStatusBadge } from "@/components/StatusBadge";
import { ScreenshotModal } from "@/components/ScreenshotModal";

interface DashboardPayload {
  account: {
    id: number;
    name: string;
    status: AccountStatus;
    fbLanguage: "id" | "en";
    hasCookies: boolean;
    hasProxy: boolean;
    lastError: string | null;
    updatedAt: string;
  };
  worker: {
    isEnabled: boolean;
    commentProbability: number;
    burstLikesMin: number;
    burstLikesMax: number;
    burstCommentsMin: number;
    burstCommentsMax: number;
    actionDelayMinSec: number;
    actionDelayMaxSec: number;
    cooldownMinMinutes: number;
    cooldownMaxMinutes: number;
    nextRunAt: string | null;
  };
  stats: {
    likesToday: number;
    commentsToday: number;
    skippedToday: number;
  };
  activeLlm: {
    provider: string;
    providerLabel: string;
    model: string;
    hasApiKey: boolean;
    requiresApiKey: boolean;
    fallbackAction: string;
  } | null;
  recentLogs: ActivityLogRow[];
  serverTimeIso: string;
}

function formatDateTime(iso: string): string {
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

function formatNextWaveEstimate(
  nextRunAt: string | null,
  serverTimeIso: string
): string | null {
  if (!nextRunAt) return null;
  const targetMs = Date.parse(nextRunAt);
  if (Number.isNaN(targetMs)) return null;

  const nowMs = Date.parse(serverTimeIso);
  const referenceMs = Number.isNaN(nowMs) ? Date.now() : nowMs;
  const diffMs = targetMs - referenceMs;

  const timeLabel = new Date(targetMs).toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
  });

  if (diffMs <= 0) {
    return `sekitar ${timeLabel} (segera dimulai)`;
  }

  const remainingMin = Math.max(1, Math.ceil(diffMs / 60_000));
  return `sekitar ${timeLabel} (±${remainingMin} menit lagi)`;
}

export default function DashboardPage() {
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [modalLog, setModalLog] = useState<ActivityLogRow | null>(null);

  const fetchDashboard = useCallback(async (silent = false) => {
    if (!silent) setRefreshing(true);
    try {
      const res = await fetch("/api/dashboard", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as DashboardPayload;
      setData(json);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void fetchDashboard(false);
    const timer = setInterval(() => {
      void fetchDashboard(true);
    }, 10_000);
    return () => clearInterval(timer);
  }, [fetchDashboard]);

  async function handleWorkerToggle(action: "start" | "stop") {
    setActionError(null);
    setToggling(true);
    try {
      const res = await fetch("/api/worker", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setActionError(json.error || "Gagal mengubah status worker.");
        return;
      }
      await fetchDashboard(true);
    } catch {
      setActionError("Gagal menghubungi server.");
    } finally {
      setToggling(false);
    }
  }

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-56 animate-pulse rounded bg-neutral-200" />
        <div className="h-28 animate-pulse rounded-lg border border-neutral-200 bg-white" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-28 animate-pulse rounded-lg border border-neutral-200 bg-white"
            />
          ))}
        </div>
      </div>
    );
  }

  const effectiveStatus: AccountStatus = data
    ? !data.worker.isEnabled && data.account.status !== "CHECKPOINT"
      ? "STOPPED"
      : data.account.status
    : "STOPPED";

  const nextWaveEstimate =
    data && effectiveStatus === "IDLE" && data.worker.isEnabled
      ? formatNextWaveEstimate(data.worker.nextRunAt, data.serverTimeIso)
      : null;

  return (
    <div className="space-y-6">
      {/* Left-aligned Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="text-left">
          <h1 className="text-xl font-semibold tracking-tight text-neutral-900">
            Dashboard
          </h1>
          <p className="mt-0.5 text-sm text-neutral-500">
            Status otomasi beranda Facebook, pola gelombang acak, dan log aktivitas real-time.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void fetchDashboard(false)}
          disabled={refreshing}
          className="btn-secondary self-start sm:self-auto"
        >
          <RefreshCw
            className={`h-4 w-4 text-neutral-900 ${refreshing ? "animate-spin" : ""}`}
            strokeWidth={1.75}
          />
          <span>Muat Ulang</span>
        </button>
      </div>

      {/* Alert Banners */}
      {actionError && (
        <div className="flex items-start gap-3 rounded-lg border border-neutral-900 bg-white p-4 text-sm text-neutral-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-neutral-900" strokeWidth={1.75} />
          <div>{actionError}</div>
        </div>
      )}

      {data?.account.status === "CHECKPOINT" && (
        <div className="flex items-start gap-3 rounded-lg border-2 border-neutral-900 bg-white p-4">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-neutral-900" strokeWidth={1.75} />
          <div className="space-y-1 text-sm">
            <div className="font-semibold text-neutral-900">
              Detektor Keamanan: Akun Terindikasi Checkpoint / Sesi Logout
            </div>
            <p className="text-neutral-600">
              Worker telah dihentikan seketika tanpa retry demi keamanan akun.{" "}
              {data.account.lastError ||
                "Periksa screenshot pada tabel log, selesaikan verifikasi di browser pribadi, lalu perbarui cookies di menu Akun & Sesi."}
            </p>
          </div>
        </div>
      )}

      {/* Worker Control Card */}
      {data && (
        <section className="card-surface p-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="text-sm font-semibold text-neutral-900">
                  {data.account.name}
                </span>
                <WorkerStatusBadge status={effectiveStatus} />
                <span className="rounded border border-neutral-200 bg-neutral-50 px-2 py-0.5 text-xs text-neutral-600">
                  FB {data.account.fbLanguage.toUpperCase()}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-neutral-500">
                <span className="inline-flex items-center gap-1 text-neutral-700">
                  <Activity className="h-3.5 w-3.5 text-neutral-700" strokeWidth={1.75} />
                  Mode Gelombang Acak:{" "}
                  <strong className="font-medium text-neutral-900">
                    {data.worker.burstLikesMin}–{data.worker.burstLikesMax} Like,{" "}
                    {data.worker.burstCommentsMin}–{data.worker.burstCommentsMax} Komentar
                  </strong>{" "}
                  | Istirahat{" "}
                  <strong className="font-medium text-neutral-900">
                    {data.worker.cooldownMinMinutes}–{data.worker.cooldownMaxMinutes} menit
                  </strong>
                </span>
                {effectiveStatus === "IDLE" && data.worker.isEnabled && (
                  <span className="inline-flex items-center gap-1 text-neutral-700">
                    <Clock className="h-3.5 w-3.5 text-neutral-700" strokeWidth={1.75} />
                    {nextWaveEstimate
                      ? `Gelombang berikutnya: ${nextWaveEstimate}`
                      : "Menyiapkan gelombang berikutnya..."}
                  </span>
                )}
                <span>
                  Cookies:{" "}
                  <strong className="font-medium text-neutral-800">
                    {data.account.hasCookies ? "Tersimpan" : "Belum Diisi"}
                  </strong>
                </span>
                {data.activeLlm && (
                  <span>
                    AI:{" "}
                    <strong className="font-medium text-neutral-800">
                      {data.activeLlm.providerLabel} ({data.activeLlm.model})
                    </strong>
                  </span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              {data.worker.isEnabled ? (
                <button
                  type="button"
                  onClick={() => void handleWorkerToggle("stop")}
                  disabled={toggling}
                  className="btn-primary"
                >
                  <Square className="h-4 w-4 text-white" strokeWidth={1.75} />
                  <span>{toggling ? "Memproses..." : "Stop Worker"}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleWorkerToggle("start")}
                  disabled={toggling}
                  className="btn-primary"
                >
                  <Play className="h-4 w-4 text-white" strokeWidth={1.75} />
                  <span>{toggling ? "Memproses..." : "Start Worker"}</span>
                </button>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Summary Grid */}
      {data && (
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="card-surface p-5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-neutral-500">
                Total Like Hari Ini
              </span>
              <ThumbsUp className="h-4 w-4 text-neutral-900" strokeWidth={1.75} />
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <span className="text-3xl font-semibold tracking-tight text-neutral-900">
                {data.stats.likesToday}
              </span>
              <span className="text-xs text-neutral-500">
                interaksi hari ini
              </span>
            </div>
          </div>

          <div className="card-surface p-5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-neutral-500">
                Total Komentar Hari Ini
              </span>
              <MessageSquare className="h-4 w-4 text-neutral-900" strokeWidth={1.75} />
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <span className="text-3xl font-semibold tracking-tight text-neutral-900">
                {data.stats.commentsToday}
              </span>
              <span className="text-xs text-neutral-500">
                komentar AI ({data.worker.commentProbability}% peluang)
              </span>
            </div>
          </div>

          <div className="card-surface p-5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-neutral-500">
                Postingan Dilewati
              </span>
              <SkipForward className="h-4 w-4 text-neutral-900" strokeWidth={1.75} />
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <span className="text-3xl font-semibold tracking-tight text-neutral-900">
                {data.stats.skippedToday}
              </span>
              <span className="text-xs text-neutral-500">
                iklan / blacklist / dilewati hari ini
              </span>
            </div>
          </div>
        </section>
      )}

      {/* 15 Latest Activity Logs (Auto-refresh every 10s) */}
      <section className="card-surface overflow-hidden">
        <div className="flex items-center justify-between border-b border-neutral-200 px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-neutral-900">
              15 Log Aktivitas Terbaru
            </h2>
            <p className="text-xs text-neutral-500">
              Diperbarui otomatis setiap 10 detik
            </p>
          </div>
          <Link
            href="/logs"
            className="inline-flex items-center gap-1 text-xs font-medium text-neutral-900 hover:underline"
          >
            <span>Semua Riwayat</span>
            <ArrowUpRight className="h-3.5 w-3.5 text-neutral-900" strokeWidth={1.75} />
          </Link>
        </div>

        {!data || data.recentLogs.length === 0 ? (
          <div className="px-5 py-10 text-center text-sm text-neutral-500">
            Belum ada catatan aktivitas worker.
          </div>
        ) : (
          <div className="divide-y divide-neutral-200">
            {data.recentLogs.map((log) => (
              <div
                key={log.id}
                className="flex flex-col gap-2 px-5 py-3.5 text-sm sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <div className="pt-0.5">
                    <LogLevelBadge level={log.level} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm text-neutral-900">
                      {log.message}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-neutral-500">
                      <span>{formatDateTime(log.createdAt)}</span>
                      {log.postUrl && (
                        <a
                          href={log.postUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-neutral-700 hover:text-neutral-900 hover:underline"
                        >
                          <span>Lihat Postingan</span>
                          <ExternalLink className="h-3 w-3" strokeWidth={1.75} />
                        </a>
                      )}
                    </div>
                  </div>
                </div>

                {log.screenshotPath && (
                  <button
                    type="button"
                    onClick={() => setModalLog(log)}
                    className="btn-secondary shrink-0 self-start !px-2.5 !py-1 text-xs sm:self-center"
                  >
                    <ImageIcon className="h-3.5 w-3.5 text-neutral-900" strokeWidth={1.75} />
                    <span>Screenshot</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <ScreenshotModal
        screenshotPath={modalLog?.screenshotPath ?? null}
        caption={modalLog?.message}
        timestamp={modalLog ? formatDateTime(modalLog.createdAt) : undefined}
        onClose={() => setModalLog(null)}
      />
    </div>
  );
}
