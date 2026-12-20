import type { AccountStatus, LogLevel } from "@/db/schema";

const WORKER_STATUS_LABELS: Record<AccountStatus, string> = {
  RUNNING: "RUNNING",
  IDLE: "IDLE",
  STOPPED: "STOPPED",
  CHECKPOINT: "CHECKPOINT",
  ERROR: "ERROR",
};

export function WorkerStatusBadge({ status }: { status: AccountStatus }) {
  const styles: Record<AccountStatus, string> = {
    RUNNING: "bg-emerald-50 text-emerald-700 border-emerald-200",
    IDLE: "bg-amber-50 text-amber-700 border-amber-200",
    STOPPED: "bg-zinc-100 text-zinc-600 border-zinc-200",
    CHECKPOINT: "bg-rose-50 text-rose-700 border-rose-200",
    ERROR: "bg-rose-50 text-rose-700 border-rose-200",
  };

  const dotStyles: Record<AccountStatus, string> = {
    RUNNING: "bg-emerald-500",
    IDLE: "bg-amber-500",
    STOPPED: "bg-zinc-400",
    CHECKPOINT: "bg-rose-500",
    ERROR: "bg-rose-500",
  };

  const isRunning = status === "RUNNING";
  const isCheckpoint = status === "CHECKPOINT";

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold tracking-wide ${styles[status] || styles.STOPPED}`}
    >
      <span className="relative flex h-2 w-2">
        {(isRunning || isCheckpoint) && (
          <span
            className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-75 ${dotStyles[status]}`}
          />
        )}
        <span
          className={`relative inline-flex h-2 w-2 rounded-full ${dotStyles[status] || dotStyles.STOPPED}`}
        />
      </span>
      <span>{WORKER_STATUS_LABELS[status] ?? status}</span>
    </span>
  );
}

export function LogLevelBadge({ level }: { level: LogLevel }) {
  const styles: Record<LogLevel, string> = {
    INFO: "border-zinc-200 bg-zinc-100 text-zinc-700",
    WARN: "border-amber-200 bg-amber-50 text-amber-700",
    ERROR: "border-rose-200 bg-rose-50 text-rose-700",
    CHECKPOINT: "border-rose-600 bg-rose-600 text-white",
  };

  return (
    <span
      className={`inline-flex items-center rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-tight ${styles[level] || styles.INFO}`}
    >
      {level}
    </span>
  );
}
