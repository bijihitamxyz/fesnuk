"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Clock,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  PenSquare,
  Play,
  RefreshCw,
  SkipForward,
  Square,
  Terminal,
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
  autoPost: {
    enabled: boolean;
    location: string;
    cooldownMinHours: number;
    cooldownMaxHours: number;
    nextRunAt: number | null;
    triggerNow: boolean;
    postedToday: number;
    lastPost: {
      id: number;
      topic: string;
      status: "POSTED" | "FAILED";
      createdAt: string;
    } | null;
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

type LogFeedFilter = "all" | "interaction" | "warning";

function formatCompactTime(iso: string): string {
  try {
    const date = new Date(iso);
    const now = new Date();
    const isSameDay =
      date.getFullYear() === now.getFullYear() &&
      date.getMonth() === now.getMonth() &&
      date.getDate() === now.getDate();

    if (isSameDay) {
      return date.toLocaleTimeString("id-ID", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
    }

    return date.toLocaleString("id-ID", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function formatFullDateTime(iso: string): string {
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
    return `${timeLabel} (segera mulai)`;
  }

  const remainingMin = Math.max(1, Math.ceil(diffMs / 60_000));
  return `${timeLabel} (±${remainingMin} mnt)`;
}

function formatAutoPostCountdown(
  nextRunAtMs: number | null,
  serverTimeIso: string
): string | null {
  if (!nextRunAtMs || !Number.isFinite(nextRunAtMs)) return null;
  const nowMs = Date.parse(serverTimeIso);
  const referenceMs = Number.isNaN(nowMs) ? Date.now() : nowMs;
  const diffMs = nextRunAtMs - referenceMs;

  const timeLabel = new Date(nextRunAtMs).toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
  });

  if (diffMs <= 0) {
    return `${timeLabel} (segera mulai)`;
  }

  const totalMin = Math.max(1, Math.ceil(diffMs / 60_000));
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  const duration =
    hours > 0 ? (mins > 0 ? `${hours}j ${mins}m` : `${hours}j`) : `${mins}m`;
  return `${timeLabel} (±${duration})`;
}

function isInteractionLog(log: ActivityLogRow): boolean {
  if (log.level !== "INFO") return false;
  if (log.postUrl) return true;
  return /like|komentar|menyukai|melewati postingan/i.test(log.message);
}

function isWarningLog(log: ActivityLogRow): boolean {
  return (
    log.level === "WARN" ||
    log.level === "ERROR" ||
    log.level === "CHECKPOINT"
  );
}

export default function DashboardPage() {
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [logFilter, setLogFilter] = useState<LogFeedFilter>("all");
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

  const recentLogs = data?.recentLogs ?? [];

  const logCounts = useMemo(() => {
    let interaction = 0;
    let warning = 0;
    for (const row of recentLogs) {
      if (isInteractionLog(row)) interaction += 1;
      if (isWarningLog(row)) warning += 1;
    }
    return {
      all: recentLogs.length,
      interaction,
      warning,
    };
  }, [recentLogs]);

  const filteredLogs = useMemo(() => {
    if (logFilter === "interaction") return recentLogs.filter(isInteractionLog);
    if (logFilter === "warning") return recentLogs.filter(isWarningLog);
    return recentLogs;
  }, [recentLogs, logFilter]);

  if (loading && !data) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="h-9 w-40 animate-pulse rounded-xl bg-zinc-200" />
          <div className="h-9 w-9 animate-pulse rounded-xl bg-zinc-200" />
        </div>
        <div className="h-52 animate-pulse rounded-2xl border border-zinc-200 bg-white" />
        <div className="grid grid-cols-3 gap-2.5">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-24 animate-pulse rounded-2xl border border-zinc-200 bg-white"
            />
          ))}
        </div>
        <div className="h-64 animate-pulse rounded-2xl border border-zinc-200 bg-white" />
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

  const autoPostCountdown =
    data && data.autoPost.enabled
      ? formatAutoPostCountdown(data.autoPost.nextRunAt, data.serverTimeIso)
      : null;

  const llmReady = Boolean(
    data?.activeLlm &&
      (!data.activeLlm.requiresApiKey || data.activeLlm.hasApiKey)
  );

  return (
    <div className="space-y-4">
      {/* Compact Header */}
      <header className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-zinc-950 text-white md:hidden">
            <Terminal className="h-4 w-4" strokeWidth={1.75} />
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-zinc-950 sm:text-lg">
              FESNUK Kit
            </h1>
            <p className="text-xs text-zinc-500">Automation Console</p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void fetchDashboard(false)}
          disabled={refreshing}
          aria-label="Muat ulang status"
          title="Muat ulang"
          className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-zinc-200 bg-white text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950 disabled:opacity-50"
        >
          <RefreshCw
            className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`}
            strokeWidth={1.75}
          />
        </button>
      </header>

      {/* Error & Checkpoint Alerts */}
      {actionError && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800 sm:text-sm">
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0 text-rose-600"
            strokeWidth={1.75}
          />
          <span>{actionError}</span>
        </div>
      )}

      {data?.account.status === "CHECKPOINT" && (
        <div className="flex items-start gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4">
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0 text-rose-600"
            strokeWidth={2}
          />
          <div className="min-w-0 space-y-1 text-xs sm:text-sm">
            <div className="font-semibold text-rose-900">
              Checkpoint / Sesi Logout Terdeteksi
            </div>
            <p className="leading-snug text-rose-800">
              {data.account.lastError ||
                "Worker dihentikan otomatis tanpa retry. Cek screenshot lalu perbarui sesi di tab Akun."}
            </p>
            <Link
              href="/account"
              className="inline-flex items-center gap-1 pt-0.5 text-xs font-semibold text-rose-900 underline underline-offset-2"
            >
              <span>Buka Pengaturan Akun</span>
              <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.75} />
            </Link>
          </div>
        </div>
      )}

      {/* Hero Status & Control Card */}
      {data && (
        <section className="card-surface space-y-4 p-4 sm:p-5">
          {/* Top Row: Status Badge + Wave Summary & Next Run */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <WorkerStatusBadge status={effectiveStatus} />
                <span className="rounded-full border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-[11px] font-medium text-zinc-600">
                  FB {data.account.fbLanguage.toUpperCase()}
                </span>
              </div>
              <span className="truncate text-xs font-medium text-zinc-500">
                {data.account.name}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-600">
              <span className="inline-flex items-center gap-1.5">
                <Activity
                  className="h-3.5 w-3.5 shrink-0 text-zinc-400"
                  strokeWidth={1.75}
                />
                <span>
                  Gelombang{" "}
                  <strong className="font-medium text-zinc-900">
                    {data.worker.burstLikesMin}–{data.worker.burstLikesMax} Like
                  </strong>
                  ,{" "}
                  <strong className="font-medium text-zinc-900">
                    {data.worker.burstCommentsMin}–{data.worker.burstCommentsMax}{" "}
                    Komen
                  </strong>{" "}
                  · Jeda{" "}
                  <strong className="font-medium text-zinc-900">
                    {data.worker.cooldownMinMinutes}–
                    {data.worker.cooldownMaxMinutes}m
                  </strong>
                </span>
              </span>

              {effectiveStatus === "IDLE" && data.worker.isEnabled && (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                  <Clock className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                  <span>
                    {nextWaveEstimate
                      ? `Berikutnya ${nextWaveEstimate}`
                      : "Menyiapkan gelombang..."}
                  </span>
                </span>
              )}
            </div>

            {/* Compact Auto-Post Status & Countdown Bar */}
            <Link
              href="/autopost"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-zinc-50/80 px-3 py-2 text-xs transition-colors hover:border-zinc-300 hover:bg-zinc-100/70"
            >
              <div className="flex min-w-0 items-center gap-2">
                <PenSquare
                  className="h-3.5 w-3.5 shrink-0 text-zinc-500"
                  strokeWidth={1.75}
                />
                <span className="font-semibold text-zinc-900">Auto-Post</span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                    data.autoPost.enabled
                      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                      : "border-zinc-200 bg-white text-zinc-500"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      data.autoPost.enabled ? "bg-emerald-500" : "bg-zinc-400"
                    }`}
                  />
                  {data.autoPost.enabled ? "Aktif" : "Nonaktif"}
                </span>
                <span className="truncate text-[11px] text-zinc-500">
                  {data.autoPost.location}
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                {data.autoPost.triggerNow ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-zinc-900 bg-zinc-950 px-2 py-0.5 text-[10px] font-medium text-white">
                    <Loader2 className="h-2.5 w-2.5 animate-spin" />
                    <span>Tes 1x antre</span>
                  </span>
                ) : data.autoPost.enabled ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                    <Clock className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                    <span>
                      {autoPostCountdown
                        ? `Posting ${autoPostCountdown}`
                        : "Siap posting"}
                    </span>
                  </span>
                ) : (
                  <span className="text-[11px] text-zinc-400">
                    {data.autoPost.cooldownMinHours}–
                    {data.autoPost.cooldownMaxHours}j · Atur →
                  </span>
                )}
              </div>
            </Link>
          </div>

          {/* Middle Row: 3 Clickable Status Pills */}
          <div className="grid grid-cols-3 gap-2">
            <Link
              href="/account"
              className="group flex flex-col justify-between rounded-xl border border-zinc-200 bg-zinc-50/70 px-2.5 py-2 transition-colors hover:border-zinc-300 hover:bg-zinc-100/70 sm:px-3"
            >
              <span className="text-[11px] font-medium text-zinc-500">
                Cookies
              </span>
              <span className="mt-1 inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-900">
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    data.account.hasCookies ? "bg-emerald-500" : "bg-amber-500"
                  }`}
                />
                <span className="truncate">
                  {data.account.hasCookies ? "Tersimpan" : "Kosong"}
                </span>
              </span>
            </Link>

            <Link
              href="/account"
              className="group flex flex-col justify-between rounded-xl border border-zinc-200 bg-zinc-50/70 px-2.5 py-2 transition-colors hover:border-zinc-300 hover:bg-zinc-100/70 sm:px-3"
            >
              <span className="text-[11px] font-medium text-zinc-500">
                Proxy
              </span>
              <span className="mt-1 inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-900">
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    data.account.hasProxy ? "bg-emerald-500" : "bg-zinc-400"
                  }`}
                />
                <span className="truncate">
                  {data.account.hasProxy ? "Aktif" : "Langsung"}
                </span>
              </span>
            </Link>

            <Link
              href="/llm"
              className="group flex flex-col justify-between rounded-xl border border-zinc-200 bg-zinc-50/70 px-2.5 py-2 transition-colors hover:border-zinc-300 hover:bg-zinc-100/70 sm:px-3"
            >
              <span className="text-[11px] font-medium text-zinc-500">
                AI LLM
              </span>
              <span className="mt-1 inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-900">
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    llmReady ? "bg-emerald-500" : "bg-amber-500"
                  }`}
                />
                <span className="truncate">
                  {llmReady ? "Siap" : "Belum diset"}
                </span>
              </span>
            </Link>
          </div>

          {/* Bottom Row: Full-Width Primary Control Button */}
          <div>
            {data.worker.isEnabled ? (
              <button
                type="button"
                onClick={() => void handleWorkerToggle("stop")}
                disabled={toggling}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-zinc-950 bg-white px-4 py-3 text-sm font-semibold text-zinc-950 transition-colors hover:bg-zinc-100 active:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {toggling ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2} />
                    <span>Menghentikan Worker...</span>
                  </>
                ) : (
                  <>
                    <Square className="h-4 w-4 fill-current" strokeWidth={1.75} />
                    <span>Stop Worker</span>
                  </>
                )}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleWorkerToggle("start")}
                disabled={toggling}
                className="btn-primary w-full py-3 font-semibold"
              >
                {toggling ? (
                  <>
                    <Loader2
                      className="h-4 w-4 animate-spin text-white"
                      strokeWidth={2}
                    />
                    <span>Memulai Worker...</span>
                  </>
                ) : (
                  <>
                    <Play className="h-4 w-4 fill-current text-white" strokeWidth={1.75} />
                    <span>Start Worker</span>
                  </>
                )}
              </button>
            )}
          </div>
        </section>
      )}

      {/* Compact 3-Column KPI Grid */}
      {data && (
        <section
          aria-label="Ringkasan interaksi hari ini"
          className="grid grid-cols-3 gap-2.5"
        >
          <div className="card-surface flex flex-col justify-between p-3.5 sm:p-4">
            <div className="text-2xl font-semibold tabular-nums tracking-tight text-zinc-950 sm:text-3xl">
              {data.stats.likesToday}
            </div>
            <div className="mt-2 flex items-center gap-1.5 text-xs font-medium text-zinc-500">
              <ThumbsUp className="h-3.5 w-3.5 shrink-0 text-zinc-400" strokeWidth={1.75} />
              <span className="truncate">Like</span>
            </div>
          </div>

          <div className="card-surface flex flex-col justify-between p-3.5 sm:p-4">
            <div className="text-2xl font-semibold tabular-nums tracking-tight text-zinc-950 sm:text-3xl">
              {data.stats.commentsToday}
            </div>
            <div className="mt-2 flex items-center gap-1.5 text-xs font-medium text-zinc-500">
              <MessageSquare className="h-3.5 w-3.5 shrink-0 text-zinc-400" strokeWidth={1.75} />
              <span className="truncate">Komentar</span>
            </div>
          </div>

          <div className="card-surface flex flex-col justify-between p-3.5 sm:p-4">
            <div className="text-2xl font-semibold tabular-nums tracking-tight text-zinc-950 sm:text-3xl">
              {data.stats.skippedToday}
            </div>
            <div className="mt-2 flex items-center gap-1.5 text-xs font-medium text-zinc-500">
              <SkipForward className="h-3.5 w-3.5 shrink-0 text-zinc-400" strokeWidth={1.75} />
              <span className="truncate">Dilewati</span>
            </div>
          </div>
        </section>
      )}

      {/* Recent Activity Log Feed */}
      <section className="card-surface overflow-hidden">
        <div className="space-y-3 border-b border-zinc-200 px-4 py-3.5 sm:px-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-zinc-950">
                Aktivitas Terbaru
              </h2>
              <p className="text-[11px] text-zinc-500">
                Pembaruan otomatis setiap 10 detik
              </p>
            </div>
            <Link
              href="/logs"
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
            >
              <span>Riwayat</span>
              <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.75} />
            </Link>
          </div>

          {/* Quick Filter Pills */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {(
              [
                { id: "all", label: "Semua", count: logCounts.all },
                {
                  id: "interaction",
                  label: "Interaksi",
                  count: logCounts.interaction,
                },
                {
                  id: "warning",
                  label: "Peringatan",
                  count: logCounts.warning,
                },
              ] as const
            ).map((pill) => {
              const active = logFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setLogFilter(pill.id)}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                    active
                      ? "border-zinc-950 bg-zinc-950 text-white"
                      : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 hover:text-zinc-950"
                  }`}
                >
                  <span>{pill.label}</span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none ${
                      active
                        ? "bg-white/20 text-white"
                        : "bg-zinc-100 text-zinc-500"
                    }`}
                  >
                    {pill.count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {filteredLogs.length === 0 ? (
          <div className="px-4 py-10 text-center text-xs text-zinc-500 sm:text-sm">
            {recentLogs.length === 0
              ? "Belum ada catatan aktivitas worker."
              : "Tidak ada log untuk filter ini."}
          </div>
        ) : (
          <div className="divide-y divide-zinc-100">
            {filteredLogs.map((log) => (
              <div
                key={log.id}
                className="space-y-1.5 px-4 py-3 transition-colors hover:bg-zinc-50/70 sm:px-5"
              >
                <div className="flex items-center justify-between gap-2">
                  <LogLevelBadge level={log.level} />
                  <span className="shrink-0 font-mono text-[11px] tabular-nums text-zinc-400">
                    {formatCompactTime(log.createdAt)}
                  </span>
                </div>

                <p className="break-words text-xs leading-relaxed text-zinc-800 sm:text-sm">
                  {log.message}
                </p>

                {(log.postUrl || log.screenshotPath) && (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {log.postUrl && (
                      <a
                        href={log.postUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:bg-zinc-50 hover:text-zinc-950"
                      >
                        <span>Post</span>
                        <ExternalLink className="h-3 w-3" strokeWidth={1.75} />
                      </a>
                    )}
                    {log.screenshotPath && (
                      <button
                        type="button"
                        onClick={() => setModalLog(log)}
                        className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:bg-zinc-50 hover:text-zinc-950"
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
        )}
      </section>

      <ScreenshotModal
        screenshotPath={modalLog?.screenshotPath ?? null}
        caption={modalLog?.message}
        timestamp={
          modalLog ? formatFullDateTime(modalLog.createdAt) : undefined
        }
        onClose={() => setModalLog(null)}
      />
    </div>
  );
}
