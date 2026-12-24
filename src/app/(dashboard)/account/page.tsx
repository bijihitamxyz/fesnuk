"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  CheckCircle2,
  FileJson,
  Globe,
  Loader2,
  LogOut,
  MonitorPlay,
  Save,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type { AccountLanguage, AccountStatus } from "@/db/schema";
import { LiveLoginPanel } from "@/components/LiveLoginPanel";
import { WorkerStatusBadge } from "@/components/StatusBadge";

interface SafeAccountDto {
  id: number;
  name: string;
  hasCookies: boolean;
  cookiesMasked: string;
  proxyUrl: string;
  fbLanguage: AccountLanguage;
  status: AccountStatus;
  lastError: string | null;
  updatedAt: string;
}

type SessionTab = "live" | "manual";

function summarizeAccountError(raw: string): {
  summary: string;
  hasDetail: boolean;
  formattedDetail: string;
} {
  const trimmed = raw.trim();
  const singleLine = trimmed.replace(/\s+/g, " ");
  let summary = singleLine;
  let formattedDetail = trimmed;
  let extractedFromJson = false;

  const jsonStart = trimmed.indexOf("{");
  if (jsonStart >= 0) {
    const prefix = trimmed.slice(0, jsonStart).replace(/[:\s-]+$/, "").trim();
    const jsonPart = trimmed.slice(jsonStart);
    try {
      const parsed = JSON.parse(jsonPart) as Record<string, unknown>;
      formattedDetail = prefix
        ? `${prefix}\n${JSON.stringify(parsed, null, 2)}`
        : JSON.stringify(parsed, null, 2);
      const errObj =
        parsed && typeof parsed.error === "object" && parsed.error !== null
          ? (parsed.error as Record<string, unknown>)
          : null;
      const msgCandidate =
        (errObj && typeof errObj.message === "string" && errObj.message) ||
        (typeof parsed.message === "string" && parsed.message) ||
        (typeof parsed.error === "string" && parsed.error) ||
        "";
      if (msgCandidate.trim()) {
        const cleanMsg = msgCandidate.replace(/\s+/g, " ").trim();
        summary = prefix ? `${prefix}: ${cleanMsg}` : cleanMsg;
        extractedFromJson = true;
      } else if (prefix) {
        summary = `${prefix} (lihat detail)`;
        extractedFromJson = true;
      }
    } catch {
      if (prefix) {
        summary = `${prefix} (lihat detail)`;
        extractedFromJson = true;
      }
    }
  }

  const MAX_LEN = 84;
  const truncated = summary.length > MAX_LEN;
  if (truncated) {
    summary = `${summary.slice(0, MAX_LEN - 1).trimEnd()}…`;
  }

  return {
    summary,
    hasDetail:
      extractedFromJson ||
      truncated ||
      trimmed.includes("\n") ||
      trimmed.length > MAX_LEN,
    formattedDetail,
  };
}

export default function AccountSessionPage() {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<SessionTab>("live");
  const [account, setAccount] = useState<SafeAccountDto | null>(null);
  const [name, setName] = useState("Akun Facebook Personal");
  const [cookiesJson, setCookiesJson] = useState("");
  const [proxyUrl, setProxyUrl] = useState("");
  const [fbLanguage, setFbLanguage] = useState<AccountLanguage>("id");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [showErrorDetail, setShowErrorDetail] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  const loadAccount = useCallback(async () => {
    try {
      const res = await fetch("/api/account", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { account: SafeAccountDto };
      setAccount(data.account);
      setName(data.account.name);
      setProxyUrl(data.account.proxyUrl || "");
      setFbLanguage(data.account.fbLanguage);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAccount();
  }, [loadAccount]);

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      router.replace("/login");
      router.refresh();
    } finally {
      setLoggingOut(false);
    }
  }

  async function handleSaveManual(e: FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setSaving(true);

    try {
      const res = await fetch("/api/account", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          cookiesJson,
          proxyUrl,
          fbLanguage,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        importedCookieCount?: number | null;
        account?: SafeAccountDto;
      };

      if (!res.ok || !data.account) {
        setFeedback({
          type: "err",
          text: data.error || "Gagal menyimpan konfigurasi akun.",
        });
        return;
      }

      setAccount(data.account);
      setCookiesJson("");
      setFeedback({
        type: "ok",
        text:
          data.importedCookieCount !== null &&
          data.importedCookieCount !== undefined
            ? `Berhasil mengenkripsi & menyimpan ${data.importedCookieCount} item cookie Facebook (AES-256-GCM).`
            : "Pengaturan akun berhasil diperbarui.",
      });
    } catch {
      setFeedback({ type: "err", text: "Gagal menghubungi server." });
    } finally {
      setSaving(false);
    }
  }

  async function handleClearCookies() {
    if (
      !window.confirm(
        "Hapus cookies Facebook tersimpan dan hentikan worker saat ini?"
      )
    ) {
      return;
    }

    setFeedback(null);
    setSaving(true);
    try {
      const res = await fetch("/api/account", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          clearCookies: true,
          proxyUrl,
          fbLanguage,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        account?: SafeAccountDto;
      };
      if (res.ok && data.account) {
        setAccount(data.account);
        setCookiesJson("");
        setFeedback({
          type: "ok",
          text: "Cookies sesi Facebook telah dihapus dari database.",
        });
      } else {
        setFeedback({
          type: "err",
          text: data.error || "Gagal menghapus cookies.",
        });
      }
    } finally {
      setSaving(false);
    }
  }

  const handleLiveConnected = useCallback(async () => {
    await loadAccount();
    setFeedback({
      type: "ok",
      text: "Akun Facebook berhasil dihubungkan via Login Langsung dan cookies disimpan terenkripsi.",
    });
  }, [loadAccount]);

  return (
    <div className="space-y-5">
      {/* Header */}
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-base font-semibold tracking-tight text-zinc-950 sm:text-lg">
            Akun &amp; Sesi
          </h1>
          <p className="mt-0.5 text-xs text-zinc-500">
            Hubungkan sesi Facebook, atur proxy opsional, dan bahasa antarmuka.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handleLogout()}
          disabled={loggingOut}
          className="btn-secondary shrink-0 !px-3 !py-2 text-xs md:hidden"
        >
          <LogOut className="h-3.5 w-3.5 text-zinc-500" strokeWidth={1.65} />
          <span>{loggingOut ? "Keluar..." : "Keluar"}</span>
        </button>
      </header>

      {/* Session Status Summary Card */}
      {account && (
        <section className="card-surface flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <ShieldCheck
                className={`h-4 w-4 shrink-0 ${
                  account.hasCookies ? "text-emerald-600" : "text-amber-600"
                }`}
                strokeWidth={1.65}
              />
              <span className="text-sm font-semibold text-zinc-950">
                {account.hasCookies
                  ? "Cookies Tersimpan (AES-256-GCM)"
                  : "Cookies Belum Tersimpan"}
              </span>
            </div>
            <p className="text-xs leading-relaxed text-zinc-500">
              Raw cookies terenkripsi di database dan tidak dikirim ulang ke browser.
            </p>
            {account.lastError && (() => {
              const errInfo = summarizeAccountError(account.lastError);
              return (
                <div className="pt-1 text-xs text-rose-700">
                  <div className="flex items-baseline gap-2">
                    <p className="min-w-0 truncate font-medium">
                      Catatan terakhir: {errInfo.summary}
                    </p>
                    {errInfo.hasDetail && (
                      <button
                        type="button"
                        onClick={() => setShowErrorDetail((prev) => !prev)}
                        className="shrink-0 text-[11px] font-medium text-rose-800 underline decoration-rose-300 underline-offset-2 hover:text-rose-950"
                      >
                        {showErrorDetail ? "Tutup" : "Detail"}
                      </button>
                    )}
                  </div>
                  {showErrorDetail && (
                    <pre className="mt-2 max-h-44 overflow-y-auto whitespace-pre-wrap break-all rounded-xl bg-rose-50/70 px-3 py-2 font-mono text-[11px] leading-relaxed text-rose-800">
                      {errInfo.formattedDetail}
                    </pre>
                  )}
                </div>
              );
            })()}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <WorkerStatusBadge status={account.status} />
            {account.hasCookies && (
              <button
                type="button"
                onClick={() => void handleClearCookies()}
                disabled={saving}
                className="btn-secondary !px-3 !py-1.5 text-xs"
              >
                <Trash2 className="h-3.5 w-3.5 text-zinc-500" strokeWidth={1.65} />
                <span>Hapus Sesi</span>
              </button>
            )}
          </div>
        </section>
      )}

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`flex items-start gap-2.5 rounded-2xl border px-4 py-3 text-xs sm:text-sm ${
            feedback.type === "ok"
              ? "border-emerald-200/80 bg-emerald-50/70 text-emerald-800"
              : "border-rose-200/80 bg-rose-50/70 text-rose-800"
          }`}
        >
          {feedback.type === "ok" ? (
            <CheckCircle2
              className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600"
              strokeWidth={1.65}
            />
          ) : (
            <AlertCircle
              className="mt-0.5 h-4 w-4 shrink-0 text-rose-600"
              strokeWidth={1.65}
            />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* 2-Tab Segmented Switcher */}
      <div className="grid grid-cols-2 gap-1 rounded-2xl border border-zinc-200 bg-white p-1">
        <button
          type="button"
          onClick={() => {
            setActiveTab("live");
            setFeedback(null);
          }}
          className={`flex items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-medium transition-colors sm:text-sm ${
            activeTab === "live"
              ? "bg-[#0a0a0a] text-white"
              : "text-zinc-600 hover:bg-zinc-50 hover:text-zinc-950"
          }`}
        >
          <MonitorPlay
            className={`h-4 w-4 shrink-0 ${
              activeTab === "live" ? "text-white" : "text-zinc-400"
            }`}
            strokeWidth={1.65}
          />
          <span>Login Langsung</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab("manual");
            setFeedback(null);
          }}
          className={`flex items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-medium transition-colors sm:text-sm ${
            activeTab === "manual"
              ? "bg-[#0a0a0a] text-white"
              : "text-zinc-600 hover:bg-zinc-50 hover:text-zinc-950"
          }`}
        >
          <FileJson
            className={`h-4 w-4 shrink-0 ${
              activeTab === "manual" ? "text-white" : "text-zinc-400"
            }`}
            strokeWidth={1.65}
          />
          <span>Import Cookie</span>
        </button>
      </div>

      {activeTab === "live" ? (
        <LiveLoginPanel
          proxyUrl={proxyUrl}
          onProxyUrlChange={setProxyUrl}
          fbLanguage={fbLanguage}
          onFbLanguageChange={setFbLanguage}
          disabled={loading}
          onConnected={handleLiveConnected}
        />
      ) : (
        <form
          onSubmit={handleSaveManual}
          className="card-surface divide-y divide-zinc-100"
        >
          <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2 sm:p-5">
            <div>
              <label htmlFor="acc-name" className="label-base">
                Label Profil Akun
              </label>
              <input
                id="acc-name"
                type="text"
                required
                disabled={loading}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Akun Facebook Personal"
                className="input-base"
              />
              <p className="helper-text">
                Nama penanda akun yang ditampilkan di Beranda.
              </p>
            </div>

            <div>
              <label htmlFor="fb-lang" className="label-base">
                Bahasa Antarmuka Facebook
              </label>
              <div className="relative">
                <Globe
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400"
                  strokeWidth={1.65}
                />
                <select
                  id="fb-lang"
                  disabled={loading}
                  value={fbLanguage}
                  onChange={(e) =>
                    setFbLanguage(e.target.value as AccountLanguage)
                  }
                  className="input-base pl-10"
                >
                  <option value="id">
                    Bahasa Indonesia (ID — Suka / Komentari)
                  </option>
                  <option value="en">
                    English (EN — Like / Comment)
                  </option>
                </select>
              </div>
              <p className="helper-text">
                Samakan dengan bahasa akun agar deteksi tombol akurat.
              </p>
            </div>
          </div>

          <div className="p-4 sm:p-5">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label htmlFor="cookies-json" className="label-base !mb-0">
                JSON Cookies (Cookie-Editor)
              </label>
              {account?.hasCookies && (
                <span className="truncate font-mono text-[11px] text-zinc-500">
                  Tersimpan: {account.cookiesMasked}
                </span>
              )}
            </div>
            <textarea
              id="cookies-json"
              rows={7}
              disabled={loading}
              value={cookiesJson}
              onChange={(e) => setCookiesJson(e.target.value)}
              placeholder={
                account?.hasCookies
                  ? "Kosongkan bila tidak mengganti cookies tersimpan, atau tempel JSON baru..."
                  : '[\n  { "domain": ".facebook.com", "name": "c_user", "value": "..." },\n  { "domain": ".facebook.com", "name": "xs", "value": "..." }\n]'
              }
              className="input-base font-mono text-xs leading-relaxed"
            />
            <p className="helper-text">
              Ekspor JSON dari ekstensi Cookie-Editor di facebook.com (wajib memuat{" "}
              <code className="rounded bg-zinc-100 px-1 py-0.5 font-mono text-[11px] text-zinc-700">
                c_user
              </code>{" "}
              dan{" "}
              <code className="rounded bg-zinc-100 px-1 py-0.5 font-mono text-[11px] text-zinc-700">
                xs
              </code>
              ).
            </p>
          </div>

          <div className="p-4 sm:p-5">
            <label htmlFor="proxy-url" className="label-base">
              Proxy URL (Opsional)
            </label>
            <input
              id="proxy-url"
              type="text"
              disabled={loading}
              value={proxyUrl}
              onChange={(e) => setProxyUrl(e.target.value)}
              placeholder="http://user:pass@host:port"
              className="input-base font-mono text-xs"
            />
            <p className="helper-text">
              Kosongkan untuk koneksi langsung dari IP VPS (mendukung HTTP/HTTPS &amp; SOCKS5).
            </p>
          </div>

          <div className="flex justify-end p-4 sm:p-5">
            <button
              type="submit"
              disabled={loading || saving}
              className="btn-primary w-full sm:w-auto"
            >
              {saving ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin text-white" strokeWidth={1.65} />
                  <span>Menyimpan...</span>
                </>
              ) : (
                <>
                  <Save className="h-4 w-4 text-white" strokeWidth={1.65} />
                  <span>Simpan Terenkripsi</span>
                </>
              )}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
