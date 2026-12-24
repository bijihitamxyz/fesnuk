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
    RUNNING: "border-emerald-200/80 bg-emerald-50/70 text-emerald-700",
    IDLE: "border-amber-200/80 bg-amber-50/70 text-amber-700",
    STOPPED: "border-zinc-200 bg-zinc-100/80 text-zinc-600",
    CHECKPOINT: "border-rose-200/80 bg-rose-50/70 text-rose-700",
    ERROR: "border-rose-200/80 bg-rose-50/70 text-rose-700",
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
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-medium tracking-wide ${styles[status] || styles.STOPPED}`}
    >
      <span className="relative flex h-1.5 w-1.5">
        {(isRunning || isCheckpoint) && (
          <span
            className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-60 ${dotStyles[status]}`}
          />
        )}
        <span
          className={`relative inline-flex h-1.5 w-1.5 rounded-full ${dotStyles[status] || dotStyles.STOPPED}`}
        />
      </span>
      <span>{WORKER_STATUS_LABELS[status] ?? status}</span>
    </span>
  );
}

export function LogLevelBadge({ level }: { level: LogLevel }) {
  const styles: Record<LogLevel, string> = {
    INFO: "border-zinc-200 bg-zinc-50 text-zinc-600",
    WARN: "border-amber-200/80 bg-amber-50/70 text-amber-700",
    ERROR: "border-rose-200/80 bg-rose-50/70 text-rose-700",
    CHECKPOINT: "border-rose-300/90 bg-rose-50 text-rose-700",
  };

  return (
    <span
      className={`inline-flex items-center rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-tight ${styles[level] || styles.INFO}`}
    >
      {level}
    </span>
  );
}
