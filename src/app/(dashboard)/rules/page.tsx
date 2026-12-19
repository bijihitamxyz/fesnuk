"use client";

import { useEffect, useState, type FormEvent } from "react";
import {
  Activity,
  AlertTriangle,
  Bell,
  CheckCircle2,
  Plus,
  Save,
  Send,
  X,
} from "lucide-react";
import {
  DEFAULT_RHYTHM_CONFIG,
  evaluateRhythmRisk,
} from "@/lib/rhythm";

interface RulesDto {
  id: number;
  isEnabled: boolean;
  maxLikesPerDay: number;
  maxCommentsPerDay: number;
  commentProbability: number;
  activeStartHour: number;
  activeEndHour: number;
  minDelaySec: number;
  maxDelaySec: number;
  burstLikesMin: number;
  burstLikesMax: number;
  burstCommentsMin: number;
  burstCommentsMax: number;
  actionDelayMinSec: number;
  actionDelayMaxSec: number;
  cooldownMinMinutes: number;
  cooldownMaxMinutes: number;
  blacklistKeywords: string[];
  hasTelegramBotToken: boolean;
  telegramBotTokenMasked: string;
  telegramChatId: string;
}

const HOURS = Array.from({ length: 24 }, (_, idx) => idx);

export default function RulesFilterPage() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testingTg, setTestingTg] = useState(false);

  const [maxLikesPerDay, setMaxLikesPerDay] = useState(25);
  const [maxCommentsPerDay, setMaxCommentsPerDay] = useState(8);
  const [commentProbability, setCommentProbability] = useState(30);
  const [activeStartHour, setActiveStartHour] = useState(7);
  const [activeEndHour, setActiveEndHour] = useState(22);
  const [burstLikesMin, setBurstLikesMin] = useState(
    DEFAULT_RHYTHM_CONFIG.burstLikesMin
  );
  const [burstLikesMax, setBurstLikesMax] = useState(
    DEFAULT_RHYTHM_CONFIG.burstLikesMax
  );
  const [burstCommentsMin, setBurstCommentsMin] = useState(
    DEFAULT_RHYTHM_CONFIG.burstCommentsMin
  );
  const [burstCommentsMax, setBurstCommentsMax] = useState(
    DEFAULT_RHYTHM_CONFIG.burstCommentsMax
  );
  const [actionDelayMinSec, setActionDelayMinSec] = useState(
    DEFAULT_RHYTHM_CONFIG.actionDelayMinSec
  );
  const [actionDelayMaxSec, setActionDelayMaxSec] = useState(
    DEFAULT_RHYTHM_CONFIG.actionDelayMaxSec
  );
  const [cooldownMinMinutes, setCooldownMinMinutes] = useState(
    DEFAULT_RHYTHM_CONFIG.cooldownMinMinutes
  );
  const [cooldownMaxMinutes, setCooldownMaxMinutes] = useState(
    DEFAULT_RHYTHM_CONFIG.cooldownMaxMinutes
  );
  const [keywords, setKeywords] = useState<string[]>([]);
  const [newKeyword, setNewKeyword] = useState("");

  const [hasTelegramBotToken, setHasTelegramBotToken] = useState(false);
  const [telegramBotToken, setTelegramBotToken] = useState("");
  const [clearTelegramBotToken, setClearTelegramBotToken] = useState(false);
  const [telegramChatId, setTelegramChatId] = useState("");

  const [feedback, setFeedback] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  useEffect(() => {
    async function load() {
      try {
        const res = await fetch("/api/rules", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as { rules: RulesDto };
        const r = data.rules;
        setMaxLikesPerDay(r.maxLikesPerDay);
        setMaxCommentsPerDay(r.maxCommentsPerDay);
        setCommentProbability(r.commentProbability);
        setActiveStartHour(r.activeStartHour);
        setActiveEndHour(r.activeEndHour);
        setBurstLikesMin(r.burstLikesMin);
        setBurstLikesMax(r.burstLikesMax);
        setBurstCommentsMin(r.burstCommentsMin);
        setBurstCommentsMax(r.burstCommentsMax);
        setActionDelayMinSec(r.actionDelayMinSec);
        setActionDelayMaxSec(r.actionDelayMaxSec);
        setCooldownMinMinutes(r.cooldownMinMinutes);
        setCooldownMaxMinutes(r.cooldownMaxMinutes);
        setKeywords(r.blacklistKeywords);
        setHasTelegramBotToken(r.hasTelegramBotToken);
        setTelegramChatId(r.telegramChatId || "");
      } finally {
        setLoading(false);
      }
    }
    void load();
  }, []);

  function handleAddKeyword() {
    const raw = newKeyword.trim();
    if (!raw) return;
    const parts = raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const existingLower = new Set(keywords.map((k) => k.toLowerCase()));
    const next = [...keywords];
    for (const part of parts) {
      if (!existingLower.has(part.toLowerCase())) {
        existingLower.add(part.toLowerCase());
        next.push(part);
      }
    }
    setKeywords(next);
    setNewKeyword("");
  }

  function handleRemoveKeyword(target: string) {
    setKeywords((prev) => prev.filter((k) => k !== target));
  }

  async function handleTestTelegram() {
    setFeedback(null);
    setTestingTg(true);
    try {
      const res = await fetch("/api/rules/test-telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          telegramBotToken: telegramBotToken.trim() || undefined,
          telegramChatId: telegramChatId.trim() || undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };
      if (res.ok && data.ok) {
        setFeedback({
          type: "ok",
          text: "Pesan uji berhasil dikirim ke Telegram Anda.",
        });
      } else {
        setFeedback({
          type: "err",
          text: data.error || "Gagal mengirim notifikasi uji Telegram.",
        });
      }
    } catch {
      setFeedback({ type: "err", text: "Gagal menghubungi endpoint Telegram." });
    } finally {
      setTestingTg(false);
    }
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setSaving(true);

    try {
      const res = await fetch("/api/rules", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          maxLikesPerDay,
          maxCommentsPerDay,
          commentProbability,
          activeStartHour,
          activeEndHour,
          burstLikesMin,
          burstLikesMax,
          burstCommentsMin,
          burstCommentsMax,
          actionDelayMinSec,
          actionDelayMaxSec,
          cooldownMinMinutes,
          cooldownMaxMinutes,
          blacklistKeywords: keywords,
          telegramBotToken: telegramBotToken.trim() || null,
          clearTelegramBotToken,
          telegramChatId: telegramChatId.trim() || null,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        rules?: RulesDto;
      };

      if (!res.ok || !data.rules) {
        setFeedback({
          type: "err",
          text: data.error || "Gagal menyimpan aturan interaksi.",
        });
        return;
      }

      setBurstLikesMin(data.rules.burstLikesMin);
      setBurstLikesMax(data.rules.burstLikesMax);
      setBurstCommentsMin(data.rules.burstCommentsMin);
      setBurstCommentsMax(data.rules.burstCommentsMax);
      setActionDelayMinSec(data.rules.actionDelayMinSec);
      setActionDelayMaxSec(data.rules.actionDelayMaxSec);
      setCooldownMinMinutes(data.rules.cooldownMinMinutes);
      setCooldownMaxMinutes(data.rules.cooldownMaxMinutes);
      setKeywords(data.rules.blacklistKeywords);
      setHasTelegramBotToken(data.rules.hasTelegramBotToken);
      setTelegramBotToken("");
      setClearTelegramBotToken(false);
      setFeedback({
        type: "ok",
        text: "Aturan interaksi, kata kunci blacklist, dan pengaturan Telegram berhasil disimpan.",
      });
    } catch {
      setFeedback({ type: "err", text: "Gagal menghubungi server." });
    } finally {
      setSaving(false);
    }
  }

  const rhythmRisk = evaluateRhythmRisk({
    burstLikesMin,
    burstLikesMax,
    burstCommentsMin,
    burstCommentsMax,
    actionDelayMinSec,
    actionDelayMaxSec,
    cooldownMinMinutes,
    cooldownMaxMinutes,
  });

  return (
    <div className="space-y-6">
      <div className="text-left">
        <h1 className="text-xl font-semibold tracking-tight text-neutral-900">
          Aturan &amp; Filter Interaksi
        </h1>
        <p className="mt-0.5 text-sm text-neutral-500">
          Atur batas aman aktivitas harian, jam operasional manusiawi, filter kata kunci negatif, dan alert Telegram.
        </p>
      </div>

      {feedback && (
        <div
          className={`flex items-center gap-2.5 rounded-lg border p-4 text-sm ${
            feedback.type === "ok"
              ? "border-neutral-300 bg-white text-neutral-900"
              : "border-neutral-900 bg-neutral-50 font-medium text-neutral-900"
          }`}
        >
          {feedback.type === "ok" && (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-neutral-900" strokeWidth={1.75} />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-6">
        {/* Kuota & Probabilitas */}
        <section className="card-surface space-y-5 p-6">
          <div>
            <h2 className="text-sm font-semibold text-neutral-900">
              Kuota Harian &amp; Peluang Komentar
            </h2>
            <p className="text-xs text-neutral-500">
              Membatasi jumlah aksi harian agar pola interaksi menyerupai pengguna manusia asli.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
            <div>
              <label htmlFor="max-likes" className="label-base">
                Batas Like / Hari
              </label>
              <input
                id="max-likes"
                type="number"
                min={0}
                max={500}
                disabled={loading}
                value={maxLikesPerDay}
                onChange={(e) => setMaxLikesPerDay(Number(e.target.value))}
                className="input-base"
              />
            </div>

            <div>
              <label htmlFor="max-comments" className="label-base">
                Batas Komentar / Hari
              </label>
              <input
                id="max-comments"
                type="number"
                min={0}
                max={200}
                disabled={loading}
                value={maxCommentsPerDay}
                onChange={(e) => setMaxCommentsPerDay(Number(e.target.value))}
                className="input-base"
              />
            </div>

            <div>
              <label htmlFor="comment-prob" className="label-base">
                Probabilitas Komentar ({commentProbability}%)
              </label>
              <div className="flex items-center gap-3 pt-1">
                <input
                  id="comment-prob"
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  disabled={loading}
                  value={commentProbability}
                  onChange={(e) =>
                    setCommentProbability(Number(e.target.value))
                  }
                  className="h-2 w-full cursor-pointer accent-neutral-900"
                />
                <input
                  type="number"
                  min={0}
                  max={100}
                  disabled={loading}
                  value={commentProbability}
                  onChange={(e) =>
                    setCommentProbability(Number(e.target.value))
                  }
                  className="input-base !w-20 text-center"
                />
              </div>
            </div>
          </div>
        </section>

        {/* Jam Aktif */}
        <section className="card-surface space-y-5 p-6">
          <div>
            <h2 className="text-sm font-semibold text-neutral-900">
              Rentang Jam Aktif
            </h2>
            <p className="text-xs text-neutral-500">
              Worker otomatis beristirahat (`IDLE`) di luar jam operasional yang dipilih.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <div>
              <label htmlFor="start-hour" className="label-base">
                Jam Mulai Aktif
              </label>
              <select
                id="start-hour"
                disabled={loading}
                value={activeStartHour}
                onChange={(e) => setActiveStartHour(Number(e.target.value))}
                className="input-base"
              >
                {HOURS.map((h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, "0")}:00
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="end-hour" className="label-base">
                Jam Selesai Aktif (Inklusif)
              </label>
              <select
                id="end-hour"
                disabled={loading}
                value={activeEndHour}
                onChange={(e) => setActiveEndHour(Number(e.target.value))}
                className="input-base"
              >
                {HOURS.map((h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, "0")}:59
                  </option>
                ))}
              </select>
            </div>
          </div>
        </section>

        {/* Ritme & Gelombang Acak */}
        <section className="card-surface space-y-5 p-6">
          <div className="flex items-start gap-2.5">
            <Activity
              className="mt-0.5 h-4 w-4 shrink-0 text-neutral-900"
              strokeWidth={1.75}
            />
            <div>
              <h2 className="text-sm font-semibold text-neutral-900">
                Ritme &amp; Gelombang Acak
              </h2>
              <p className="text-xs text-neutral-500">
                Setiap siklus akan mengocok target aksi acak (burst), memberi jeda acak antar-aksi, lalu beristirahat secara acak sebelum gelombang berikutnya.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <div className="space-y-1.5">
              <span className="label-base block">
                Like per Gelombang (Min – Max)
              </span>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="burst-likes-min"
                    className="mb-1 block text-[11px] font-medium text-neutral-500"
                  >
                    Minimum
                  </label>
                  <input
                    id="burst-likes-min"
                    type="number"
                    min={0}
                    max={500}
                    disabled={loading}
                    value={burstLikesMin}
                    onChange={(e) => setBurstLikesMin(Number(e.target.value))}
                    className="input-base"
                  />
                </div>
                <div>
                  <label
                    htmlFor="burst-likes-max"
                    className="mb-1 block text-[11px] font-medium text-neutral-500"
                  >
                    Maksimum
                  </label>
                  <input
                    id="burst-likes-max"
                    type="number"
                    min={0}
                    max={500}
                    disabled={loading}
                    value={burstLikesMax}
                    onChange={(e) => setBurstLikesMax(Number(e.target.value))}
                    className="input-base"
                  />
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="label-base block">
                Komentar per Gelombang (Min – Max)
              </span>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="burst-comments-min"
                    className="mb-1 block text-[11px] font-medium text-neutral-500"
                  >
                    Minimum
                  </label>
                  <input
                    id="burst-comments-min"
                    type="number"
                    min={0}
                    max={200}
                    disabled={loading}
                    value={burstCommentsMin}
                    onChange={(e) =>
                      setBurstCommentsMin(Number(e.target.value))
                    }
                    className="input-base"
                  />
                </div>
                <div>
                  <label
                    htmlFor="burst-comments-max"
                    className="mb-1 block text-[11px] font-medium text-neutral-500"
                  >
                    Maksimum
                  </label>
                  <input
                    id="burst-comments-max"
                    type="number"
                    min={0}
                    max={200}
                    disabled={loading}
                    value={burstCommentsMax}
                    onChange={(e) =>
                      setBurstCommentsMax(Number(e.target.value))
                    }
                    className="input-base"
                  />
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="label-base block">
                Jeda Antar-Aksi dalam detik (Min – Max)
              </span>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="action-delay-min"
                    className="mb-1 block text-[11px] font-medium text-neutral-500"
                  >
                    Minimum (dtk)
                  </label>
                  <input
                    id="action-delay-min"
                    type="number"
                    min={0}
                    max={3600}
                    disabled={loading}
                    value={actionDelayMinSec}
                    onChange={(e) =>
                      setActionDelayMinSec(Number(e.target.value))
                    }
                    className="input-base"
                  />
                </div>
                <div>
                  <label
                    htmlFor="action-delay-max"
                    className="mb-1 block text-[11px] font-medium text-neutral-500"
                  >
                    Maksimum (dtk)
                  </label>
                  <input
                    id="action-delay-max"
                    type="number"
                    min={0}
                    max={7200}
                    disabled={loading}
                    value={actionDelayMaxSec}
                    onChange={(e) =>
                      setActionDelayMaxSec(Number(e.target.value))
                    }
                    className="input-base"
                  />
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="label-base block">
                Istirahat Antar-Gelombang dalam menit (Min – Max)
              </span>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="cooldown-min"
                    className="mb-1 block text-[11px] font-medium text-neutral-500"
                  >
                    Minimum (mnt)
                  </label>
                  <input
                    id="cooldown-min"
                    type="number"
                    min={0}
                    max={1440}
                    disabled={loading}
                    value={cooldownMinMinutes}
                    onChange={(e) =>
                      setCooldownMinMinutes(Number(e.target.value))
                    }
                    className="input-base"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cooldown-max"
                    className="mb-1 block text-[11px] font-medium text-neutral-500"
                  >
                    Maksimum (mnt)
                  </label>
                  <input
                    id="cooldown-max"
                    type="number"
                    min={0}
                    max={1440}
                    disabled={loading}
                    value={cooldownMaxMinutes}
                    onChange={(e) =>
                      setCooldownMaxMinutes(Number(e.target.value))
                    }
                    className="input-base"
                  />
                </div>
              </div>
            </div>
          </div>

          {rhythmRisk.isTooFast && (
            <div className="flex items-start gap-2.5 rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900">
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0 text-amber-700"
                strokeWidth={1.75}
              />
              <div className="space-y-1">
                <p className="font-semibold">
                  Peringatan ritme terlalu cepat (berisiko memicu checkpoint Facebook):
                </p>
                <ul className="list-disc space-y-0.5 pl-4 text-amber-800">
                  {rhythmRisk.reasons.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
                <p className="text-[11px] text-amber-700">
                  Pengaturan ini tetap bisa disimpan, namun disarankan menjaga jeda minimal 8 detik dan kecepatan puncak di bawah 5 like + 2 komentar per menit.
                </p>
              </div>
            </div>
          )}
        </section>

        {/* Blacklist Keywords */}
        <section className="card-surface space-y-4 p-6">
          <div>
            <h2 className="text-sm font-semibold text-neutral-900">
              Daftar Kata Kunci Blacklist
            </h2>
            <p className="text-xs text-neutral-500">
              Postingan yang mengandung kata kunci di bawah ini (tidak peka huruf besar/kecil) akan otomatis dilewati (`SKIPPED`) selain postingan Bersponsor/Iklan.
            </p>
          </div>

          <div className="flex gap-2">
            <input
              type="text"
              disabled={loading}
              value={newKeyword}
              onChange={(e) => setNewKeyword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleAddKeyword();
                }
              }}
              placeholder="Tambah kata kunci (pisahkan dengan koma, misal: berita duka, lelang, politik)"
              className="input-base"
            />
            <button
              type="button"
              onClick={handleAddKeyword}
              disabled={loading || !newKeyword.trim()}
              className="btn-secondary shrink-0"
            >
              <Plus className="h-4 w-4 text-neutral-900" strokeWidth={1.75} />
              <span>Tambah</span>
            </button>
          </div>

          <div className="flex flex-wrap gap-2 pt-1">
            {keywords.length === 0 ? (
              <span className="text-xs text-neutral-400">
                Belum ada kata kunci blacklist.
              </span>
            ) : (
              keywords.map((kw) => (
                <span
                  key={kw}
                  className="inline-flex items-center gap-1.5 rounded-md border border-neutral-300 bg-neutral-50 px-2.5 py-1 text-xs font-medium text-neutral-800"
                >
                  <span>{kw}</span>
                  <button
                    type="button"
                    onClick={() => handleRemoveKeyword(kw)}
                    className="rounded p-0.5 text-neutral-500 hover:bg-neutral-200 hover:text-neutral-900"
                    aria-label={`Hapus ${kw}`}
                  >
                    <X className="h-3 w-3" strokeWidth={1.75} />
                  </button>
                </span>
              ))
            )}
          </div>
        </section>

        {/* Telegram Alert */}
        <section className="card-surface space-y-5 p-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2.5">
              <Bell className="mt-0.5 h-4 w-4 text-neutral-900" strokeWidth={1.75} />
              <div>
                <h2 className="text-sm font-semibold text-neutral-900">
                  Notifikasi Alert Telegram (Opsional)
                </h2>
                <p className="text-xs text-neutral-500">
                  Mengirim peringatan instan jika akun terdeteksi Checkpoint atau sesi kedaluwarsa.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleTestTelegram()}
              disabled={loading || testingTg}
              className="btn-secondary self-start text-xs sm:self-auto"
            >
              <Send className="h-3.5 w-3.5 text-neutral-900" strokeWidth={1.75} />
              <span>{testingTg ? "Mengirim..." : "Uji Kirim Telegram"}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label htmlFor="tg-token" className="label-base !mb-0">
                  Telegram Bot Token
                </label>
                {hasTelegramBotToken && !clearTelegramBotToken && (
                  <button
                    type="button"
                    onClick={() => setClearTelegramBotToken(true)}
                    className="text-[11px] font-medium text-neutral-600 underline hover:text-neutral-900"
                  >
                    Kosongkan Token
                  </button>
                )}
              </div>
              <input
                id="tg-token"
                type="password"
                disabled={loading}
                value={telegramBotToken}
                onChange={(e) => {
                  setTelegramBotToken(e.target.value);
                  if (e.target.value) setClearTelegramBotToken(false);
                }}
                placeholder={
                  clearTelegramBotToken
                    ? "Token akan dihapus saat disimpan"
                    : hasTelegramBotToken
                      ? "Tersimpan (biarkan kosong jika tidak diganti)"
                      : "123456789:ABCdefGHIjklMNOpqrSTUvwxYZ"
                }
                className="input-base font-mono text-xs"
              />
            </div>

            <div>
              <label htmlFor="tg-chat" className="label-base">
                Telegram Chat ID
              </label>
              <input
                id="tg-chat"
                type="text"
                disabled={loading}
                value={telegramChatId}
                onChange={(e) => setTelegramChatId(e.target.value)}
                placeholder="Contoh: 987654321 atau -100123456789"
                className="input-base font-mono text-xs"
              />
            </div>
          </div>
        </section>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={loading || saving}
            className="btn-primary"
          >
            <Save className="h-4 w-4 text-white" strokeWidth={1.75} />
            <span>{saving ? "Menyimpan..." : "Simpan Aturan & Filter"}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
