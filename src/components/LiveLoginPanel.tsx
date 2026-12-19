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
  READY: "Silakan Login / Selesaikan 2FA",
  CONNECTED: "Tersambung & Cookie Tersimpan",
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

  // Cek apakah ada sesi login aktif di server saat halaman dimuat (berguna saat user pindah aplikasi 2FA di HP)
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
        // Abaikan jika gagal mengecek status awal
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

  return (
    <div className="card-surface space-y-5 p-5 sm:p-6">
      {/* Bar Indikator Status Real-Time */}
      <div className="flex flex-col gap-2 border-b border-neutral-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <div className="text-xs font-semibold uppercase tracking-wide text-neutral-500">
            Status Layar Login Langsung
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-2 rounded-md border px-2.5 py-1 text-xs font-semibold ${
                status === "CONNECTED"
                  ? "border-neutral-900 bg-neutral-900 text-white"
                  : status === "ERROR"
                    ? "border-neutral-900 bg-neutral-100 text-neutral-900"
                    : isSessionActive
                      ? "border-neutral-900 bg-white text-neutral-900"
                      : "border-neutral-300 bg-neutral-50 text-neutral-600"
              }`}
            >
              {status === "STARTING" && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
              )}
              {status === "READY" && (
                <span className="h-2 w-2 rounded-full bg-neutral-900 animate-pulse" />
              )}
              {status === "CONNECTED" && (
                <CheckCircle2 className="h-3.5 w-3.5 text-white" strokeWidth={2} />
              )}
              {status === "ERROR" && (
                <AlertCircle className="h-3.5 w-3.5 text-neutral-900" strokeWidth={2} />
              )}
              {status === "IDLE" && (
                <span className="h-2 w-2 rounded-full bg-neutral-400" />
              )}
              <span>{STATUS_DISPLAY_LABELS[status]}</span>
            </span>

            {isSessionActive && currentUrl && (
              <span className="max-w-full truncate rounded border border-neutral-200 bg-neutral-50 px-2 py-0.5 font-mono text-[11px] text-neutral-600">
                {currentUrl}
              </span>
            )}
          </div>
        </div>

        {isSessionActive && (
          <span className="text-[11px] text-neutral-500">
            Auto-timeout 5 menit tanpa aktivitas
          </span>
        )}
      </div>

      {statusDetail && (
        <div
          className={`flex items-start gap-2.5 rounded-md border p-3.5 text-xs sm:text-sm ${
            status === "ERROR"
              ? "border-neutral-900 bg-neutral-50 font-medium text-neutral-900"
              : "border-neutral-300 bg-neutral-50 text-neutral-800"
          }`}
        >
          {status === "CONNECTED" ? (
            <CheckCircle2
              className="mt-0.5 h-4 w-4 shrink-0 text-neutral-900"
              strokeWidth={1.75}
            />
          ) : status === "ERROR" ? (
            <AlertCircle
              className="mt-0.5 h-4 w-4 shrink-0 text-neutral-900"
              strokeWidth={1.75}
            />
          ) : null}
          <span>{statusDetail}</span>
        </div>
      )}

      {/* Pengaturan Sebelum Mulai */}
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
          <p className="mt-1 text-[11px] text-neutral-500">
            Kosongkan untuk memakai IP server langsung. Mendukung HTTP/HTTPS &amp; SOCKS5.
          </p>
        </div>

        <div>
          <label htmlFor="live-fb-lang" className="label-base">
            Bahasa Facebook (ID / EN)
          </label>
          <div className="relative">
            <Globe
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-600"
              strokeWidth={1.75}
            />
            <select
              id="live-fb-lang"
              disabled={disabled || isSessionActive || busyAction === "start"}
              value={fbLanguage}
              onChange={(e) =>
                onFbLanguageChange(e.target.value as AccountLanguage)
              }
              className="input-base pl-9"
            >
              <option value="id">ID — Bahasa Indonesia</option>
              <option value="en">EN — English</option>
            </select>
          </div>
          <p className="mt-1 text-[11px] text-neutral-500">
            Disamakan dengan bahasa akun agar worker beranda akurat mengenali tombol.
          </p>
        </div>
      </div>

      {!isSessionActive ? (
        <div className="flex flex-col gap-3 border-t border-neutral-200 pt-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-neutral-500">
            Login langsung dari HP atau desktop. Email &amp; sandi diketik langsung ke browser Facebook tanpa pernah disimpan server.
          </p>
          <button
            type="button"
            onClick={() => void handleStartSession()}
            disabled={disabled || busyAction === "start"}
            className="btn-primary shrink-0"
          >
            {busyAction === "start" ? (
              <Loader2 className="h-4 w-4 animate-spin text-white" strokeWidth={1.75} />
            ) : (
              <MonitorPlay className="h-4 w-4 text-white" strokeWidth={1.75} />
            )}
            <span>Buka Layar Login Facebook</span>
          </button>
        </div>
      ) : (
        <div className="space-y-4 border-t border-neutral-200 pt-4">
          {/* Layar Live Interaktif */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-neutral-500">
              <span>
                Ketuk kolom input di layar bawah lalu ketik melalui bar kontrol HP.
              </span>
              <span className="font-mono text-[11px]">1280×820</span>
            </div>

            <div className="relative mx-auto w-full max-w-[800px] overflow-hidden rounded-lg border border-neutral-300 bg-neutral-100">
              {frameSrc ? (
                <img
                  src={frameSrc}
                  alt="Live Stream Browser Facebook"
                  draggable={false}
                  onClick={handleScreenClick}
                  style={{ touchAction: "manipulation" }}
                  className="block h-auto w-full cursor-pointer select-none"
                />
              ) : (
                <div className="flex aspect-[1280/820] w-full flex-col items-center justify-center gap-2.5 bg-neutral-100 p-6 text-center">
                  <Loader2
                    className="h-6 w-6 animate-spin text-neutral-900"
                    strokeWidth={1.75}
                  />
                  <div className="text-sm font-medium text-neutral-900">
                    Menyiapkan Browser...
                  </div>
                  <p className="max-w-xs text-xs text-neutral-500">
                    Membuka halaman login Facebook dengan viewport desktop standar.
                  </p>
                </div>
              )}

              {/* Efek titik klik singkat sebagai umpan balik visual */}
              {clickMarker && (
                <span
                  key={clickMarker.id}
                  style={{
                    left: `${clickMarker.xPct}%`,
                    top: `${clickMarker.yPct}%`,
                  }}
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
                >
                  <span className="block h-7 w-7 animate-ping rounded-full border-2 border-neutral-900 bg-neutral-900/20" />
                  <span className="absolute left-1/2 top-1/2 block h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-neutral-900 ring-2 ring-white" />
                </span>
              )}
            </div>
          </div>

          {/* Bar Kontrol Ramah HP */}
          <div className="mx-auto w-full max-w-[800px] space-y-3 rounded-lg border border-neutral-200 bg-[#FAFAFA] p-3.5">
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
                      ? "Ketik kata sandi (mode tersembunyi)..."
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
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900"
                >
                  {maskInput ? (
                    <Eye className="h-4 w-4" strokeWidth={1.75} />
                  ) : (
                    <EyeOff className="h-4 w-4" strokeWidth={1.75} />
                  )}
                </button>
              </div>

              <button
                type="button"
                onClick={() => void handleSendText()}
                disabled={!inputText || (busyAction !== null && busyAction !== "click")}
                className="btn-primary sm:w-auto"
              >
                <Keyboard className="h-4 w-4 text-white" strokeWidth={1.75} />
                <span>Ketik</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  void sendAction("enter", { type: "key", key: "Enter" })
                }
                disabled={busyAction !== null && busyAction !== "click"}
                className="btn-secondary !px-3 !py-1.5 text-xs"
              >
                <CornerDownLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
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
                className="btn-secondary !px-3 !py-1.5 text-xs"
              >
                <Delete className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Backspace</span>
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
                className="btn-secondary !px-3 !py-1.5 text-xs"
              >
                <ArrowUp className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Scroll Atas</span>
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
                className="btn-secondary !px-3 !py-1.5 text-xs"
              >
                <ArrowDown className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Scroll Bawah</span>
              </button>

              <button
                type="button"
                onClick={() => void sendAction("reload", { type: "reload" })}
                disabled={busyAction !== null && busyAction !== "click"}
                className="btn-secondary !px-3 !py-1.5 text-xs"
              >
                <RotateCw className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Reload</span>
              </button>

              <div className="hidden flex-1 sm:block" />

              <button
                type="button"
                onClick={() =>
                  void sendAction("force_save", { type: "force_save" })
                }
                disabled={busyAction !== null && busyAction !== "click"}
                className="btn-secondary !border-neutral-900 !px-3 !py-1.5 text-xs font-semibold"
              >
                <Save className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Simpan Sesi Manual</span>
              </button>

              <button
                type="button"
                onClick={() => void handleStopSession()}
                disabled={busyAction === "stop"}
                className="btn-secondary !px-3 !py-1.5 text-xs text-neutral-700"
              >
                <XCircle className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Tutup Sesi</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
