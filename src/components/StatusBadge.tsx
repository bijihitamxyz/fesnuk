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
    RUNNING: "bg-neutral-900 text-white border-neutral-900",
    IDLE: "bg-neutral-100 text-neutral-800 border-neutral-300",
    STOPPED: "bg-white text-neutral-500 border-neutral-300",
    CHECKPOINT: "bg-neutral-900 text-white border-neutral-900 ring-2 ring-neutral-300",
    ERROR: "bg-neutral-200 text-neutral-900 border-neutral-400",
  };

  const dotStyles: Record<AccountStatus, string> = {
    RUNNING: "bg-white animate-pulse",
    IDLE: "bg-neutral-600",
    STOPPED: "bg-neutral-400",
    CHECKPOINT: "bg-white",
    ERROR: "bg-neutral-800",
  };

  return (
    <span
      className={`inline-flex items-center gap-2 rounded-md border px-2.5 py-1 text-xs font-semibold tracking-wider ${styles[status] || styles.STOPPED}`}
    >
      <span className={`h-2 w-2 rounded-full ${dotStyles[status] || dotStyles.STOPPED}`} />
      {WORKER_STATUS_LABELS[status] ?? status}
    </span>
  );
}

export function LogLevelBadge({ level }: { level: LogLevel }) {
  const styles: Record<LogLevel, string> = {
    INFO: "border-neutral-200 bg-neutral-50 text-neutral-700",
    WARN: "border-neutral-300 bg-neutral-100 text-neutral-900",
    ERROR: "border-neutral-800 bg-neutral-800 text-white",
    CHECKPOINT: "border-black bg-black text-white",
  };

  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-mono font-medium uppercase tracking-tight ${styles[level] || styles.INFO}`}
    >
      {level}
    </span>
  );
}
