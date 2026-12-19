import fs from "node:fs";
import path from "node:path";

export type WorkerLockAcquireResult =
  | { acquired: true }
  | { acquired: false; activePid: number | null; reason: string };

export function isProcessRunning(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }

  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    // EPERM indicates the process exists but belongs to another user.
    return code === "EPERM";
  }
}

export function acquireWorkerLock(
  lockPath: string,
  currentPid: number = process.pid
): WorkerLockAcquireResult {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, "wx", 0o600);
      try {
        fs.writeFileSync(fd, `${currentPid}\n`, "utf8");
      } finally {
        fs.closeSync(fd);
      }
      return { acquired: true };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code !== "EEXIST") {
        throw err;
      }

      let raw = "";
      try {
        raw = fs.readFileSync(lockPath, "utf8").trim();
      } catch (readErr) {
        if ((readErr as NodeJS.ErrnoException | null)?.code === "ENOENT") {
          continue;
        }
        throw readErr;
      }

      const existingPid = Number.parseInt(raw, 10);
      if (
        Number.isInteger(existingPid) &&
        existingPid > 0 &&
        existingPid !== currentPid &&
        isProcessRunning(existingPid)
      ) {
        return {
          acquired: false,
          activePid: existingPid,
          reason: `Proses worker lain sudah aktif (PID ${existingPid}, lockfile: ${lockPath}). Proses ganda (PID ${currentPid}) dihentikan.`,
        };
      }

      // Stale lockfile from an exited/crashed worker process: clean up and retry once.
      try {
        fs.unlinkSync(lockPath);
      } catch (unlinkErr) {
        if ((unlinkErr as NodeJS.ErrnoException | null)?.code !== "ENOENT") {
          throw unlinkErr;
        }
      }
    }
  }

  let fallbackPid: number | null = null;
  try {
    const parsed = Number.parseInt(fs.readFileSync(lockPath, "utf8").trim(), 10);
    if (Number.isInteger(parsed) && parsed > 0) {
      fallbackPid = parsed;
    }
  } catch {
    fallbackPid = null;
  }

  return {
    acquired: false,
    activePid: fallbackPid,
    reason: `Gagal memperoleh lockfile worker (${lockPath}) karena sudah dikunci proses lain${fallbackPid ? ` (PID ${fallbackPid})` : ""}. Proses ganda (PID ${currentPid}) dihentikan.`,
  };
}

export function releaseWorkerLock(
  lockPath: string,
  currentPid: number = process.pid
): boolean {
  try {
    const raw = fs.readFileSync(lockPath, "utf8").trim();
    const ownerPid = Number.parseInt(raw, 10);
    if (ownerPid !== currentPid) {
      return false;
    }
    fs.unlinkSync(lockPath);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") {
      return false;
    }
    return false;
  }
}
