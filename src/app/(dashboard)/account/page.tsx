"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  CheckCircle2,
  FileJson,
  Globe,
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

export default function AccountSessionPage() {
  const [activeTab, setActiveTab] = useState<SessionTab>("live");
  const [account, setAccount] = useState<SafeAccountDto | null>(null);
  const [name, setName] = useState("Akun Facebook Personal");
  const [cookiesJson, setCookiesJson] = useState("");
  const [proxyUrl, setProxyUrl] = useState("");
  const [fbLanguage, setFbLanguage] = useState<AccountLanguage>("id");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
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
      text: "Akun Facebook berhasil dihubungkan via Login Langsung dan cookies telah disimpan terenkripsi.",
    });
  }, [loadAccount]);

  return (
    <div className="space-y-6">
      <div className="text-left">
        <h1 className="text-xl font-semibold tracking-tight text-neutral-900">
          Akun &amp; Sesi Facebook
        </h1>
        <p className="mt-0.5 text-sm text-neutral-500">
          Hubungkan akun Facebook langsung dari browser HP/desktop atau impor JSON Cookie-Editor.
        </p>
      </div>

      {account && (
        <div className="card-surface flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5">
              <ShieldCheck
                className="h-4 w-4 text-neutral-900"
                strokeWidth={1.75}
              />
              <span className="text-sm font-semibold text-neutral-900">
                Status Sesi Terenkripsi:{" "}
                {account.hasCookies
                  ? "Aktif / Tersimpan (AES-256-GCM)"
                  : "Belum Ada Cookies"}
              </span>
            </div>
            <p className="text-xs text-neutral-500">
              Raw cookies tidak pernah dikirim ulang ke browser demi keamanan sesi.
            </p>
            {account.lastError && (
              <p className="pt-1 text-xs font-medium text-neutral-900">
                Catatan terakhir: {account.lastError}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            <WorkerStatusBadge status={account.status} />
            {account.hasCookies && (
              <button
                type="button"
                onClick={() => void handleClearCookies()}
                disabled={saving}
                className="btn-secondary !px-3 !py-1.5 text-xs"
              >
                <Trash2
                  className="h-3.5 w-3.5 text-neutral-900"
                  strokeWidth={1.75}
                />
                <span>Hapus Sesi</span>
              </button>
            )}
          </div>
        </div>
      )}

      {feedback && (
        <div
          className={`flex items-center gap-2.5 rounded-lg border p-4 text-sm ${
            feedback.type === "ok"
              ? "border-neutral-300 bg-white text-neutral-900"
              : "border-neutral-900 bg-neutral-50 font-medium text-neutral-900"
          }`}
        >
          {feedback.type === "ok" && (
            <CheckCircle2
              className="h-4 w-4 shrink-0 text-neutral-900"
              strokeWidth={1.75}
            />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Pemilih 2 Tab Konfigurasi Sesi */}
      <div className="grid grid-cols-1 gap-2 rounded-lg border border-neutral-200 bg-white p-1.5 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => {
            setActiveTab("live");
            setFeedback(null);
          }}
          className={`flex items-center justify-center gap-2 rounded-md px-4 py-2.5 text-sm font-medium transition-colors ${
            activeTab === "live"
              ? "bg-neutral-900 text-white"
              : "text-neutral-700 hover:bg-neutral-100 hover:text-neutral-900"
          }`}
        >
          <MonitorPlay
            className={`h-4 w-4 shrink-0 ${
              activeTab === "live" ? "text-white" : "text-neutral-900"
            }`}
            strokeWidth={1.75}
          />
          <span>Login Langsung</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab("manual");
            setFeedback(null);
          }}
          className={`flex items-center justify-center gap-2 rounded-md px-4 py-2.5 text-sm font-medium transition-colors ${
            activeTab === "manual"
              ? "bg-neutral-900 text-white"
              : "text-neutral-700 hover:bg-neutral-100 hover:text-neutral-900"
          }`}
        >
          <FileJson
            className={`h-4 w-4 shrink-0 ${
              activeTab === "manual" ? "text-white" : "text-neutral-900"
            }`}
            strokeWidth={1.75}
          />
          <span>Import Cookie Manual</span>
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
        <form onSubmit={handleSaveManual} className="card-surface space-y-5 p-6">
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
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
            </div>

            <div>
              <label htmlFor="fb-lang" className="label-base">
                Bahasa Antarmuka Facebook
              </label>
              <div className="relative">
                <Globe
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-600"
                  strokeWidth={1.75}
                />
                <select
                  id="fb-lang"
                  disabled={loading}
                  value={fbLanguage}
                  onChange={(e) =>
                    setFbLanguage(e.target.value as AccountLanguage)
                  }
                  className="input-base pl-9"
                >
                  <option value="id">
                    Bahasa Indonesia (ID — Tombol &quot;Suka&quot; / &quot;Komentari&quot;)
                  </option>
                  <option value="en">
                    English (EN — Tombol &quot;Like&quot; / &quot;Comment&quot;)
                  </option>
                </select>
              </div>
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label htmlFor="cookies-json" className="label-base !mb-0">
                JSON Cookies (Ekspor Cookie-Editor)
              </label>
              {account?.hasCookies && (
                <span className="font-mono text-xs text-neutral-500">
                  Tersimpan: {account.cookiesMasked}
                </span>
              )}
            </div>
            <textarea
              id="cookies-json"
              rows={8}
              disabled={loading}
              value={cookiesJson}
              onChange={(e) => setCookiesJson(e.target.value)}
              placeholder={
                account?.hasCookies
                  ? "Biarkan kosong jika tidak ingin mengganti cookies yang sudah tersimpan, atau tempel JSON Cookie-Editor baru untuk memperbarui sesi..."
                  : '[\n  {\n    "domain": ".facebook.com",\n    "name": "c_user",\n    "value": "..."\n  },\n  {\n    "domain": ".facebook.com",\n    "name": "xs",\n    "value": "..."\n  }\n]'
              }
              className="input-base font-mono text-xs leading-relaxed"
            />
            <p className="mt-1.5 text-xs text-neutral-500">
              Buka <span className="font-medium text-neutral-800">facebook.com</span> di browser yang sudah login, klik ekstensi{" "}
              <span className="font-medium text-neutral-800">
                Cookie-Editor → Export → JSON
              </span>
              , lalu tempel di atas. Wajib memuat cookie{" "}
              <code className="rounded bg-neutral-100 px-1 py-0.5 font-mono">
                c_user
              </code>{" "}
              dan{" "}
              <code className="rounded bg-neutral-100 px-1 py-0.5 font-mono">
                xs
              </code>
              .
            </p>
          </div>

          <div>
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
            <p className="mt-1.5 text-xs text-neutral-500">
              Kosongkan untuk menggunakan koneksi langsung dari IP VPS. Mendukung protokol HTTP/HTTPS dan SOCKS5.
            </p>
          </div>

          <div className="flex items-center justify-end border-t border-neutral-200 pt-4">
            <button
              type="submit"
              disabled={loading || saving}
              className="btn-primary"
            >
              <Save className="h-4 w-4 text-white" strokeWidth={1.75} />
              <span>{saving ? "Menyimpan..." : "Simpan Terenkripsi"}</span>
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
