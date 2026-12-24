"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronRight,
  ExternalLink,
  Globe,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  PenSquare,
  Play,
  RefreshCw,
  ShieldCheck,
  SkipForward,
  Sparkles,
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

function formatWaveCountdown(
  nextRunAt: string | null,
  referenceMs: number
): { primary: string; targetClock: string | null } {
  if (!nextRunAt) {
    return { primary: "Menyiapkan...", targetClock: null };
  }
  const targetMs = Date.parse(nextRunAt);
  if (Number.isNaN(targetMs)) {
    return { primary: "Menyiapkan...", targetClock: null };
  }

  const targetClock = new Date(targetMs).toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
  });
  const diffSec = Math.floor((targetMs - referenceMs) / 1000);

  if (diffSec <= 0) {
    return { primary: "00:00", targetClock: `${targetClock} · segera mulai` };
  }

  const hours = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");

  const primary =
    hours > 0 ? `${pad(hours)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;

  return { primary, targetClock: `Pukul ${targetClock}` };
}

function formatAutoPostCountdown(
  nextRunAtMs: number | null,
  referenceMs: number
): string | null {
  if (!nextRunAtMs || !Number.isFinite(nextRunAtMs)) return null;
  const diffMs = nextRunAtMs - referenceMs;

  const timeLabel = new Date(nextRunAtMs).toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
  });

  if (diffMs <= 0) {
    return `${timeLabel} · segera`;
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
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const fetchDashboard = useCallback(async (silent = false) => {
    if (!silent) setRefreshing(true);
    try {
      const res = await fetch("/api/dashboard", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as DashboardPayload;
      setData(json);
      const parsedServerMs = Date.parse(json.serverTimeIso);
      if (!Number.isNaN(parsedServerMs)) {
        setClockOffsetMs(parsedServerMs - Date.now());
      }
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
    const ticker = setInterval(() => {
      setNowMs(Date.now());
    }, 1_000);
    return () => {
      clearInterval(timer);
      clearInterval(ticker);
    };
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
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <div className="h-9 w-36 animate-pulse rounded-xl bg-zinc-200/80" />
          <div className="h-9 w-9 animate-pulse rounded-xl bg-zinc-200/80" />
        </div>
        <div className="h-52 animate-pulse rounded-2xl border border-zinc-200 bg-white" />
        <div className="grid grid-cols-3 gap-2.5 sm:gap-3">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-24 animate-pulse rounded-2xl border border-zinc-200 bg-white"
            />
          ))}
        </div>
        <div className="h-44 animate-pulse rounded-2xl border border-zinc-200 bg-white" />
      </div>
    );
  }

  const syncedNowMs = nowMs + clockOffsetMs;

  const effectiveStatus: AccountStatus = data
    ? !data.worker.isEnabled && data.account.status !== "CHECKPOINT"
      ? "STOPPED"
      : data.account.status
    : "STOPPED";

  const waveCountdown =
    data && effectiveStatus === "IDLE" && data.worker.isEnabled
      ? formatWaveCountdown(data.worker.nextRunAt, syncedNowMs)
      : null;

  const autoPostCountdown =
    data && data.autoPost.enabled
      ? formatAutoPostCountdown(data.autoPost.nextRunAt, syncedNowMs)
      : null;

  const llmReady = Boolean(
    data?.activeLlm &&
      (!data.activeLlm.requiresApiKey || data.activeLlm.hasApiKey)
  );

  return (
    <div className="space-y-5">
      {/* Compact Monochrome Header */}
      <header className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#0a0a0a] text-white md:hidden">
            <Terminal className="h-4 w-4" strokeWidth={1.65} />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold tracking-tight text-zinc-950 sm:text-lg">
              Beranda
            </h1>
            <p className="truncate text-xs text-zinc-500">
              {data?.account.name || "FESNUK Kit Console"}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void fetchDashboard(false)}
          disabled={refreshing}
          aria-label="Muat ulang status"
          title="Muat ulang"
          className="btn-icon"
        >
          <RefreshCw
            className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`}
            strokeWidth={1.65}
          />
        </button>
      </header>

      {/* Error & Checkpoint Alerts */}
      {actionError && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-rose-200/80 bg-rose-50/70 px-4 py-3 text-xs text-rose-800 sm:text-sm">
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0 text-rose-600"
            strokeWidth={1.65}
          />
          <span>{actionError}</span>
        </div>
      )}

      {data?.account.status === "CHECKPOINT" && (
        <div className="flex items-start gap-3 rounded-2xl border border-rose-200/80 bg-rose-50/70 p-4">
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0 text-rose-600"
            strokeWidth={1.75}
          />
          <div className="min-w-0 space-y-1 text-xs sm:text-sm">
            <div className="font-semibold text-rose-900">
              Checkpoint / Sesi Logout Terdeteksi
            </div>
            <p className="leading-relaxed text-rose-800">
              {data.account.lastError ||
                "Worker dihentikan otomatis tanpa retry. Cek screenshot lalu perbarui sesi di tab Akun."}
            </p>
            <Link
              href="/account"
              className="inline-flex items-center gap-1 pt-0.5 text-xs font-semibold text-rose-900 underline underline-offset-2"
            >
              <span>Buka Pengaturan Akun</span>
              <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.65} />
            </Link>
          </div>
        </div>
      )}

      {/* Main Worker Status Card (Flat, Hairline Dividers, Clear Countdown) */}
      {data && (
        <section className="card-surface overflow-hidden">
          <div className="flex items-center justify-between gap-2 px-4 py-3.5 sm:px-5">
            <div className="flex items-center gap-2">
              <WorkerStatusBadge status={effectiveStatus} />
              <span className="font-mono text-[11px] text-zinc-400">
                FB {data.account.fbLanguage.toUpperCase()}
              </span>
            </div>
            <Link
              href="/rules"
              className="text-xs font-medium text-zinc-400 transition-colors hover:text-zinc-900"
            >
              Atur ritme
            </Link>
          </div>

          <div className="border-t border-zinc-100 px-4 py-5 sm:px-5">
            <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-400">
              {waveCountdown
                ? "Gelombang Berikutnya"
                : effectiveStatus === "RUNNING"
                  ? "Status Eksekusi"
                  : effectiveStatus === "CHECKPOINT" ||
                      effectiveStatus === "ERROR"
                    ? "Status Perhatian"
                    : "Status Worker"}
            </div>

            <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-2">
              <div
                className={`font-mono text-3xl font-semibold tabular-nums tracking-tight sm:text-4xl ${
                  effectiveStatus === "CHECKPOINT" ||
                  effectiveStatus === "ERROR"
                    ? "text-rose-700"
                    : effectiveStatus === "STOPPED"
                      ? "text-zinc-400"
                      : "text-zinc-950"
                }`}
              >
                {waveCountdown
                  ? waveCountdown.primary
                  : effectiveStatus === "RUNNING"
                    ? "Aktif"
                    : effectiveStatus === "CHECKPOINT"
                      ? "Checkpoint"
                      : effectiveStatus === "ERROR"
                        ? "Error"
                        : "Nonaktif"}
              </div>

              {waveCountdown?.targetClock && (
                <span className="font-mono text-xs tabular-nums text-zinc-500">
                  {waveCountdown.targetClock}
                </span>
              )}
            </div>

            <p className="mt-3 text-xs text-zinc-500">
              Gelombang{" "}
              <span className="font-mono tabular-nums text-zinc-800">
                {data.worker.burstLikesMin}–{data.worker.burstLikesMax}
              </span>{" "}
              Like ·{" "}
              <span className="font-mono tabular-nums text-zinc-800">
                {data.worker.burstCommentsMin}–{data.worker.burstCommentsMax}
              </span>{" "}
              Komen · Jeda{" "}
              <span className="font-mono tabular-nums text-zinc-800">
                {data.worker.cooldownMinMinutes}–
                {data.worker.cooldownMaxMinutes}m
              </span>
            </p>
          </div>

          <div className="border-t border-zinc-100 px-4 py-3.5 sm:px-5">
            {data.worker.isEnabled ? (
              <button
                type="button"
                onClick={() => void handleWorkerToggle("stop")}
                disabled={toggling}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-[#0a0a0a] bg-white px-4 py-2.5 text-sm font-semibold text-[#0a0a0a] transition-colors hover:bg-zinc-50 active:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {toggling ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} />
                    <span>Menghentikan Worker...</span>
                  </>
                ) : (
                  <>
                    <Square className="h-3.5 w-3.5 fill-current" strokeWidth={1.75} />
                    <span>Stop Worker</span>
                  </>
                )}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleWorkerToggle("start")}
                disabled={toggling}
                className="btn-primary w-full py-2.5 font-semibold"
              >
                {toggling ? (
                  <>
                    <Loader2
                      className="h-4 w-4 animate-spin text-white"
                      strokeWidth={1.75}
                    />
                    <span>Memulai Worker...</span>
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5 fill-current text-white" strokeWidth={1.75} />
                    <span>Start Worker</span>
                  </>
                )}
              </button>
            )}
          </div>
        </section>
      )}

      {/* 3-Column KPI Grid */}
      {data && (
        <section
          aria-label="Ringkasan interaksi hari ini"
          className="grid grid-cols-3 gap-2.5 sm:gap-3"
        >
          <div className="card-surface flex flex-col justify-between p-4">
            <div className="font-mono text-2xl font-semibold tabular-nums tracking-tight text-zinc-950 sm:text-3xl">
              {data.stats.likesToday}
            </div>
            <div className="mt-2.5 flex items-center gap-1.5 text-xs font-medium text-zinc-500">
              <ThumbsUp className="h-3.5 w-3.5 shrink-0 text-zinc-400" strokeWidth={1.5} />
              <span className="truncate">Like</span>
            </div>
          </div>

          <div className="card-surface flex flex-col justify-between p-4">
            <div className="font-mono text-2xl font-semibold tabular-nums tracking-tight text-zinc-950 sm:text-3xl">
              {data.stats.commentsToday}
            </div>
            <div className="mt-2.5 flex items-center gap-1.5 text-xs font-medium text-zinc-500">
              <MessageSquare className="h-3.5 w-3.5 shrink-0 text-zinc-400" strokeWidth={1.5} />
              <span className="truncate">Komentar</span>
            </div>
          </div>

          <div className="card-surface flex flex-col justify-between p-4">
            <div className="font-mono text-2xl font-semibold tabular-nums tracking-tight text-zinc-950 sm:text-3xl">
              {data.stats.skippedToday}
            </div>
            <div className="mt-2.5 flex items-center gap-1.5 text-xs font-medium text-zinc-500">
              <SkipForward className="h-3.5 w-3.5 shrink-0 text-zinc-400" strokeWidth={1.5} />
              <span className="truncate">Dilewati</span>
            </div>
          </div>
        </section>
      )}

      {/* Compact System Status Strip (Single Flat Card with Hairline Dividers) */}
      {data && (
        <section
          aria-label="Status ringkas sistem"
          className="card-surface overflow-hidden divide-y divide-zinc-100"
        >
          <Link
            href="/account"
            className="flex items-center justify-between gap-3 px-4 py-3 text-xs transition-colors hover:bg-zinc-50/70 sm:px-5 sm:text-sm"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <ShieldCheck
                className="h-4 w-4 shrink-0 text-zinc-400"
                strokeWidth={1.5}
              />
              <span className="font-medium text-zinc-800">Cookies &amp; Sesi</span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-700">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    data.account.hasCookies ? "bg-emerald-500" : "bg-amber-500"
                  }`}
                />
                <span>{data.account.hasCookies ? "Valid" : "Kosong"}</span>
              </span>
              <ChevronRight className="h-3.5 w-3.5 text-zinc-300" strokeWidth={1.65} />
            </div>
          </Link>

          <Link
            href="/account"
            className="flex items-center justify-between gap-3 px-4 py-3 text-xs transition-colors hover:bg-zinc-50/70 sm:px-5 sm:text-sm"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <Globe
                className="h-4 w-4 shrink-0 text-zinc-400"
                strokeWidth={1.5}
              />
              <span className="font-medium text-zinc-800">Proxy</span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-700">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    data.account.hasProxy ? "bg-emerald-500" : "bg-zinc-300"
                  }`}
                />
                <span>{data.account.hasProxy ? "Aktif" : "Langsung"}</span>
              </span>
              <ChevronRight className="h-3.5 w-3.5 text-zinc-300" strokeWidth={1.65} />
            </div>
          </Link>

          <Link
            href="/llm"
            className="flex items-center justify-between gap-3 px-4 py-3 text-xs transition-colors hover:bg-zinc-50/70 sm:px-5 sm:text-sm"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <Sparkles
                className="h-4 w-4 shrink-0 text-zinc-400"
                strokeWidth={1.5}
              />
              <span className="font-medium text-zinc-800">AI LLM</span>
              {data.activeLlm?.model && (
                <span className="hidden truncate font-mono text-[11px] text-zinc-400 sm:inline">
                  {data.activeLlm.model}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-700">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    llmReady ? "bg-emerald-500" : "bg-amber-500"
                  }`}
                />
                <span>{llmReady ? "Siap" : "Belum diset"}</span>
              </span>
              <ChevronRight className="h-3.5 w-3.5 text-zinc-300" strokeWidth={1.65} />
            </div>
          </Link>

          <Link
            href="/autopost"
            className="flex items-center justify-between gap-3 px-4 py-3 text-xs transition-colors hover:bg-zinc-50/70 sm:px-5 sm:text-sm"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <PenSquare
                className="h-4 w-4 shrink-0 text-zinc-400"
                strokeWidth={1.5}
              />
              <span className="shrink-0 font-medium text-zinc-800">
                Auto-Post
              </span>
              <span className="truncate text-xs text-zinc-400">
                {data.autoPost.location}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {data.autoPost.triggerNow ? (
                <span className="inline-flex items-center gap-1 font-mono text-[11px] font-medium text-zinc-900">
                  <Loader2 className="h-3 w-3 animate-spin" strokeWidth={1.75} />
                  <span>Tes 1x</span>
                </span>
              ) : data.autoPost.enabled ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-700">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  <span className="font-mono text-[11px] tabular-nums text-zinc-600">
                    {autoPostCountdown || "Aktif"}
                  </span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-xs text-zinc-500">
                  <span className="h-1.5 w-1.5 rounded-full bg-zinc-300" />
                  <span>Nonaktif</span>
                </span>
              )}
              <ChevronRight className="h-3.5 w-3.5 text-zinc-300" strokeWidth={1.65} />
            </div>
          </Link>
        </section>
      )}

      {/* Recent Activity Log Feed */}
      <section className="card-surface overflow-hidden">
        <div className="space-y-3 border-b border-zinc-100 px-4 py-3.5 sm:px-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-zinc-950">
                Aktivitas Terbaru
              </h2>
              <p className="text-[11px] text-zinc-400">
                Pembaruan otomatis setiap 10 detik
              </p>
            </div>
            <Link
              href="/logs"
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
            >
              <span>Riwayat</span>
              <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.65} />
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
                      ? "border-[#0a0a0a] bg-[#0a0a0a] text-white"
                      : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 hover:text-zinc-950"
                  }`}
                >
                  <span>{pill.label}</span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] tabular-nums leading-none ${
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
                className="space-y-1.5 px-4 py-3.5 transition-colors hover:bg-zinc-50/60 sm:px-5"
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
                        className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-950"
                      >
                        <span>Post</span>
                        <ExternalLink className="h-3 w-3" strokeWidth={1.65} />
                      </a>
                    )}
                    {log.screenshotPath && (
                      <button
                        type="button"
                        onClick={() => setModalLog(log)}
                        className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-950"
                      >
                        <ImageIcon className="h-3 w-3" strokeWidth={1.65} />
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
