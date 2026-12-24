"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  CornerDownLeft,
  Delete,
  Eye,
  EyeOff,
  Globe,
  Keyboard,
  Loader2,
  MonitorPlay,
  RotateCw,
  Save,
  XCircle,
} from "lucide-react";
import type { AccountLanguage } from "@/db/schema";

type UiLoginStatus = "IDLE" | "STARTING" | "READY" | "CONNECTED" | "ERROR";

interface ClickMarker {
  id: number;
  xPct: number;
  yPct: number;
}

interface LiveLoginPanelProps {
  proxyUrl: string;
  onProxyUrlChange: (val: string) => void;
  fbLanguage: AccountLanguage;
  onFbLanguageChange: (val: AccountLanguage) => void;
  disabled?: boolean;
  onConnected: () => Promise<void> | void;
}

const STATUS_DISPLAY_LABELS: Record<UiLoginStatus, string> = {
  IDLE: "Belum Aktif",
  STARTING: "Menyiapkan Browser",
  READY: "Silakan Login / 2FA",
  CONNECTED: "Tersambung & Tersimpan",
  ERROR: "Error",
};

export function LiveLoginPanel({
  proxyUrl,
  onProxyUrlChange,
  fbLanguage,
  onFbLanguageChange,
  disabled = false,
  onConnected,
}: LiveLoginPanelProps) {
  const [status, setStatus] = useState<UiLoginStatus>("IDLE");
  const [statusDetail, setStatusDetail] = useState<string | null>(null);
  const [currentUrl, setCurrentUrl] = useState<string>("");
  const [frameSrc, setFrameSrc] = useState<string | null>(null);
  const [inputText, setInputText] = useState("");
  const [maskInput, setMaskInput] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [clickMarker, setClickMarker] = useState<ClickMarker | null>(null);

  const eventSourceRef = useRef<EventSource | null>(null);
  const markerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onConnectedRef = useRef(onConnected);
  onConnectedRef.current = onConnected;

  const isSessionActive = status === "STARTING" || status === "READY";

  const closeStream = useCallback(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
  }, []);

  const connectStream = useCallback(() => {
    closeStream();

    const es = new EventSource("/api/account/login-session/stream");
    eventSourceRef.current = es;

    es.addEventListener("frame", (evt) => {
      try {
        const payload = JSON.parse((evt as MessageEvent<string>).data) as {
          image?: string;
        };
        if (payload.image) {
          setFrameSrc(`data:image/jpeg;base64,${payload.image}`);
          setStatus((prev) => (prev === "STARTING" ? "READY" : prev));
        }
      } catch {
        // Ignore malformed frame
      }
    });

    es.addEventListener("status", (evt) => {
      try {
        const payload = JSON.parse((evt as MessageEvent<string>).data) as {
          status?: UiLoginStatus;
          url?: string;
          error?: string | null;
        };

        if (typeof payload.url === "string") {
          setCurrentUrl(payload.url);
        }

        if (payload.status === "CONNECTED") {
          setStatus("CONNECTED");
          setStatusDetail(
            "Cookies Facebook berhasil diambil otomatis dan disimpan terenkripsi (AES-256-GCM)."
          );
          setFrameSrc(null);
          closeStream();
          void onConnectedRef.current();
          return;
        }

        if (payload.status === "ERROR") {
          setStatus("ERROR");
          setStatusDetail(
            payload.error || "Terjadi kendala pada sesi browser login."
          );
          setFrameSrc(null);
          closeStream();
          return;
        }

        if (payload.status === "STARTING" || payload.status === "READY") {
          setStatus(payload.status);
          setStatusDetail(null);
        }
      } catch {
        // Ignore malformed status event
      }
    });

    es.addEventListener("connected", (evt) => {
      let cookieCount: number | undefined;
      try {
        const payload = JSON.parse((evt as MessageEvent<string>).data) as {
          cookieCount?: number;
        };
        cookieCount = payload.cookieCount;
      } catch {
        // Ignore parse error
      }

      closeStream();
      setStatus("CONNECTED");
      setFrameSrc(null);
      setInputText("");
      setStatusDetail(
        cookieCount
          ? `Berhasil menyimpan ${cookieCount} cookie sesi Facebook (AES-256-GCM) & mengubah status akun ke IDLE.`
          : "Cookies sesi Facebook berhasil disimpan terenkripsi (AES-256-GCM)."
      );
      void onConnectedRef.current();
    });

    es.addEventListener("closed", (evt) => {
      let reason = "";
      let closedStatus = "CLOSED";
      try {
        const payload = JSON.parse((evt as MessageEvent<string>).data) as {
          status?: string;
          reason?: string;
        };
        reason = payload.reason || "";
        closedStatus = payload.status || "CLOSED";
      } catch {
        // Ignore
      }

      closeStream();
      setFrameSrc(null);

      setStatus((prev) => {
        if (prev === "CONNECTED") return "CONNECTED";
        if (closedStatus === "ERROR" || prev === "ERROR") {
          if (reason) setStatusDetail(reason);
          return "ERROR";
        }
        if (reason) {
          setStatusDetail(reason);
        }
        return "IDLE";
      });
    });
  }, [closeStream]);

  useEffect(() => {
    let cancelled = false;

    async function checkExistingSession() {
      try {
        const res = await fetch("/api/account/login-session/start", {
          cache: "no-store",
        });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          state?: {
            active: boolean;
            status: UiLoginStatus;
            url: string;
            error: string | null;
          };
        };

        if (!data.state || cancelled) return;

        if (data.state.active) {
          setStatus(
            data.state.status === "IDLE" ? "STARTING" : data.state.status
          );
          setCurrentUrl(data.state.url || "");
          connectStream();
        } else if (data.state.status === "CONNECTED") {
          setStatus("CONNECTED");
        } else if (data.state.status === "ERROR" && data.state.error) {
          setStatus("ERROR");
          setStatusDetail(data.state.error);
        }
      } catch {
        // Ignore initial state fetch error
      }
    }

    void checkExistingSession();

    return () => {
      cancelled = true;
      closeStream();
      if (markerTimerRef.current) {
        clearTimeout(markerTimerRef.current);
      }
    };
  }, [closeStream, connectStream]);

  async function handleStartSession() {
    setStatus("STARTING");
    setStatusDetail(null);
    setFrameSrc(null);
    setBusyAction("start");

    try {
      const res = await fetch("/api/account/login-session/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          proxyUrl,
          fbLanguage,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        alreadyActive?: boolean;
      };

      if (res.status === 409 && data.alreadyActive) {
        setStatus("READY");
        setStatusDetail("Menyambungkan kembali ke sesi login yang sedang aktif.");
        connectStream();
        return;
      }

      if (!res.ok) {
        setStatus("ERROR");
        setStatusDetail(data.error || "Gagal menyiapkan browser login.");
        return;
      }

      connectStream();
    } catch {
      setStatus("ERROR");
      setStatusDetail("Gagal menghubungi server untuk membuka sesi login.");
    } finally {
      setBusyAction(null);
    }
  }

  async function sendAction(
    actionLabel: string,
    payload: Record<string, unknown>
  ): Promise<boolean> {
    setBusyAction(actionLabel);
    try {
      const res = await fetch("/api/account/login-session/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
      };

      if (!res.ok) {
        setStatusDetail(data.error || "Aksi gagal dijalankan pada layar.");
        return false;
      }

      if (payload.type === "force_save") {
        closeStream();
        setStatus("CONNECTED");
        setFrameSrc(null);
        setInputText("");
        setStatusDetail(
          data.message ||
            "Sesi Facebook berhasil disimpan secara manual (AES-256-GCM)."
        );
        await onConnectedRef.current();
      } else {
        setStatusDetail(null);
      }

      return true;
    } catch {
      setStatusDetail("Gagal mengirim perintah interaksi ke server.");
      return false;
    } finally {
      setBusyAction(null);
    }
  }

  function handleScreenClick(e: MouseEvent<HTMLImageElement>) {
    if (!isSessionActive) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const xRatio = Math.max(
      0,
      Math.min(1, (e.clientX - rect.left) / rect.width)
    );
    const yRatio = Math.max(
      0,
      Math.min(1, (e.clientY - rect.top) / rect.height)
    );

    if (markerTimerRef.current) {
      clearTimeout(markerTimerRef.current);
    }
    const markerId = Date.now();
    setClickMarker({
      id: markerId,
      xPct: xRatio * 100,
      yPct: yRatio * 100,
    });
    markerTimerRef.current = setTimeout(() => {
      setClickMarker((prev) => (prev?.id === markerId ? null : prev));
    }, 450);

    void sendAction("click", {
      type: "click",
      xRatio,
      yRatio,
    });
  }

  async function handleSendText() {
    if (!inputText || !isSessionActive) return;
    const ok = await sendAction("type", {
      type: "type",
      text: inputText,
    });
    if (ok) {
      setInputText("");
    }
  }

  function handleInputKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      void handleSendText();
    }
  }

  async function handleStopSession() {
    setBusyAction("stop");
    try {
      closeStream();
      await fetch("/api/account/login-session/stop", {
        method: "POST",
      });
      setFrameSrc(null);
      setInputText("");
      setStatus("IDLE");
      setStatusDetail("Sesi browser login telah ditutup.");
    } catch {
      setStatusDetail("Gagal menutup sesi login.");
    } finally {
      setBusyAction(null);
    }
  }

  const badgeTone =
    status === "CONNECTED"
      ? "border-emerald-200/80 bg-emerald-50/70 text-emerald-700"
      : status === "ERROR"
        ? "border-rose-200/80 bg-rose-50/70 text-rose-700"
        : isSessionActive
          ? "border-amber-200/80 bg-amber-50/70 text-amber-700"
          : "border-zinc-200 bg-zinc-100/80 text-zinc-600";

  return (
    <div className="card-surface divide-y divide-zinc-100">
      {/* Status Bar */}
      <div className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
        <div className="min-w-0 space-y-1.5">
          <div className="text-xs font-medium text-zinc-500">
            Status Layar Login Langsung
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${badgeTone}`}
            >
              {status === "STARTING" && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.75} />
              )}
              {status === "READY" && (
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" />
              )}
              {status === "CONNECTED" && (
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" strokeWidth={1.75} />
              )}
              {status === "ERROR" && (
                <AlertCircle className="h-3.5 w-3.5 text-rose-600" strokeWidth={1.75} />
              )}
              {status === "IDLE" && (
                <span className="h-1.5 w-1.5 rounded-full bg-zinc-400" />
              )}
              <span>{STATUS_DISPLAY_LABELS[status]}</span>
            </span>

            {isSessionActive && currentUrl && (
              <span className="max-w-full truncate font-mono text-[11px] text-zinc-500">
                {currentUrl}
              </span>
            )}
          </div>
        </div>

        {isSessionActive && (
          <span className="font-mono text-[11px] tabular-nums text-zinc-400">
            Auto-timeout 5 mnt
          </span>
        )}
      </div>

      {/* Status Detail + Pre-start Settings */}
      <div className="space-y-4 p-4 sm:p-5">
        {statusDetail && (
          <div
            className={`flex items-start gap-2.5 rounded-xl px-3.5 py-2.5 text-xs sm:text-sm ${
              status === "ERROR"
                ? "bg-rose-50/70 text-rose-800"
                : status === "CONNECTED"
                  ? "bg-emerald-50/70 text-emerald-800"
                  : "bg-zinc-50 text-zinc-700"
            }`}
          >
            {status === "CONNECTED" ? (
              <CheckCircle2
                className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600"
                strokeWidth={1.65}
              />
            ) : status === "ERROR" ? (
              <AlertCircle
                className="mt-0.5 h-4 w-4 shrink-0 text-rose-600"
                strokeWidth={1.65}
              />
            ) : null}
            <span>{statusDetail}</span>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="live-proxy-url" className="label-base">
              Proxy URL (Opsional)
            </label>
            <input
              id="live-proxy-url"
              type="text"
              disabled={disabled || isSessionActive || busyAction === "start"}
              value={proxyUrl}
              onChange={(e) => onProxyUrlChange(e.target.value)}
              placeholder="http://user:pass@host:port"
              className="input-base font-mono text-xs"
            />
            <p className="helper-text">
              Kosongkan untuk IP server langsung (HTTP/HTTPS &amp; SOCKS5).
            </p>
          </div>

          <div>
            <label htmlFor="live-fb-lang" className="label-base">
              Bahasa Facebook (ID / EN)
            </label>
            <div className="relative">
              <Globe
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400"
                strokeWidth={1.65}
              />
              <select
                id="live-fb-lang"
                disabled={disabled || isSessionActive || busyAction === "start"}
                value={fbLanguage}
                onChange={(e) =>
                  onFbLanguageChange(e.target.value as AccountLanguage)
                }
                className="input-base pl-10"
              >
                <option value="id">ID — Bahasa Indonesia</option>
                <option value="en">EN — English</option>
              </select>
            </div>
            <p className="helper-text">
              Samakan dengan bahasa akun agar worker mengenali tombol.
            </p>
          </div>
        </div>
      </div>

      {!isSessionActive ? (
        <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <p className="text-xs leading-relaxed text-zinc-500">
            Email &amp; sandi diketik langsung ke browser Facebook tanpa disimpan server.
          </p>
          <button
            type="button"
            onClick={() => void handleStartSession()}
            disabled={disabled || busyAction === "start"}
            className="btn-primary w-full shrink-0 sm:w-auto"
          >
            {busyAction === "start" ? (
              <Loader2 className="h-4 w-4 animate-spin text-white" strokeWidth={1.65} />
            ) : (
              <MonitorPlay className="h-4 w-4 text-white" strokeWidth={1.65} />
            )}
            <span>Buka Layar Login</span>
          </button>
        </div>
      ) : (
        <div className="space-y-4 p-4 sm:p-5">
          {/* Interactive Live Screen */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-zinc-500">
              <span>Ketuk kolom input di layar lalu ketik lewat bar kontrol.</span>
              <span className="font-mono text-[11px] tabular-nums text-zinc-400">
                1280×820
              </span>
            </div>

            <div className="relative mx-auto w-full max-w-[800px] overflow-hidden rounded-xl border border-zinc-200 bg-zinc-100">
              {frameSrc ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={frameSrc}
                  alt="Live Stream Browser Facebook"
                  draggable={false}
                  onClick={handleScreenClick}
                  style={{ touchAction: "manipulation" }}
                  className="block h-auto w-full cursor-pointer select-none"
                />
              ) : (
                <div className="flex aspect-[1280/820] w-full flex-col items-center justify-center gap-2.5 bg-[#f8f8f8] p-6 text-center">
                  <Loader2
                    className="h-6 w-6 animate-spin text-zinc-900"
                    strokeWidth={1.65}
                  />
                  <div className="text-sm font-medium text-zinc-900">
                    Menyiapkan Browser...
                  </div>
                  <p className="max-w-xs text-xs text-zinc-500">
                    Membuka halaman login Facebook dengan viewport desktop standar.
                  </p>
                </div>
              )}

              {clickMarker && (
                <span
                  key={clickMarker.id}
                  style={{
                    left: `${clickMarker.xPct}%`,
                    top: `${clickMarker.yPct}%`,
                  }}
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
                >
                  <span className="block h-7 w-7 animate-ping rounded-full border-2 border-zinc-950 bg-zinc-950/20" />
                  <span className="absolute left-1/2 top-1/2 block h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-zinc-950 ring-2 ring-white" />
                </span>
              )}
            </div>
          </div>

          {/* Mobile-Friendly Control Bar (Flat, No Nested Card) */}
          <div className="mx-auto w-full max-w-[800px] space-y-3 border-t border-zinc-100 pt-4">
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="relative flex-1">
                <input
                  type={maskInput ? "password" : "text"}
                  value={inputText}
                  onChange={(e) => setInputText(e.target.value)}
                  onKeyDown={handleInputKeyDown}
                  autoCapitalize="none"
                  autoCorrect="off"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={
                    maskInput
                      ? "Ketik kata sandi (tersembunyi)..."
                      : "Ketik email, nomor HP, atau kode 2FA..."
                  }
                  className="input-base pr-10"
                />
                <button
                  type="button"
                  onClick={() => setMaskInput((prev) => !prev)}
                  title={
                    maskInput
                      ? "Tampilkan teks ketikan"
                      : "Sembunyikan teks (mode kata sandi)"
                  }
                  aria-label={
                    maskInput
                      ? "Tampilkan teks ketikan"
                      : "Sembunyikan teks ketikan"
                  }
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-950"
                >
                  {maskInput ? (
                    <Eye className="h-4 w-4" strokeWidth={1.65} />
                  ) : (
                    <EyeOff className="h-4 w-4" strokeWidth={1.65} />
                  )}
                </button>
              </div>

              <button
                type="button"
                onClick={() => void handleSendText()}
                disabled={!inputText || (busyAction !== null && busyAction !== "click")}
                className="btn-primary sm:w-auto"
              >
                <Keyboard className="h-4 w-4 text-white" strokeWidth={1.65} />
                <span>Ketik</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  void sendAction("enter", { type: "key", key: "Enter" })
                }
                disabled={busyAction !== null && busyAction !== "click"}
                className="btn-secondary !rounded-lg !px-2.5 !py-1.5 text-xs"
              >
                <CornerDownLeft className="h-3.5 w-3.5" strokeWidth={1.65} />
                <span>Enter</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  void sendAction("backspace", {
                    type: "key",
                    key: "Backspace",
                  })
                }
                disabled={busyAction !== null && busyAction !== "click"}
                className="btn-secondary !rounded-lg !px-2.5 !py-1.5 text-xs"
              >
                <Delete className="h-3.5 w-3.5" strokeWidth={1.65} />
                <span>Hapus</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  void sendAction("scroll-up", {
                    type: "scroll",
                    deltaY: -280,
                  })
                }
                disabled={busyAction !== null && busyAction !== "click"}
                className="btn-secondary !rounded-lg !px-2.5 !py-1.5 text-xs"
              >
                <ArrowUp className="h-3.5 w-3.5" strokeWidth={1.65} />
                <span>Atas</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  void sendAction("scroll-down", {
                    type: "scroll",
                    deltaY: 280,
                  })
                }
                disabled={busyAction !== null && busyAction !== "click"}
                className="btn-secondary !rounded-lg !px-2.5 !py-1.5 text-xs"
              >
                <ArrowDown className="h-3.5 w-3.5" strokeWidth={1.65} />
                <span>Bawah</span>
              </button>

              <button
                type="button"
                onClick={() => void sendAction("reload", { type: "reload" })}
                disabled={busyAction !== null && busyAction !== "click"}
                className="btn-secondary !rounded-lg !px-2.5 !py-1.5 text-xs"
              >
                <RotateCw className="h-3.5 w-3.5" strokeWidth={1.65} />
                <span>Reload</span>
              </button>

              <div className="hidden flex-1 sm:block" />

              <button
                type="button"
                onClick={() =>
                  void sendAction("force_save", { type: "force_save" })
                }
                disabled={busyAction !== null && busyAction !== "click"}
                className="btn-secondary !rounded-lg !border-[#0a0a0a] !px-2.5 !py-1.5 text-xs font-semibold text-[#0a0a0a]"
              >
                <Save className="h-3.5 w-3.5" strokeWidth={1.65} />
                <span>Simpan Manual</span>
              </button>

              <button
                type="button"
                onClick={() => void handleStopSession()}
                disabled={busyAction === "stop"}
                className="btn-secondary !rounded-lg !px-2.5 !py-1.5 text-xs text-zinc-600"
              >
                <XCircle className="h-3.5 w-3.5" strokeWidth={1.65} />
                <span>Tutup</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
