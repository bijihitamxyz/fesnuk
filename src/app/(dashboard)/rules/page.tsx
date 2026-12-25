"use client";

import { useEffect, useState, type FormEvent } from "react";
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Bell,
  CheckCircle2,
  Loader2,
  Plus,
  Save,
  Send,
  X,
} from "lucide-react";
import { DEFAULT_RHYTHM_CONFIG, evaluateRhythmRisk } from "@/lib/rhythm";

interface RulesDto {
  id: number;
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
  blacklistKeywords: string[];
  skipSponsored: boolean;
  skipGroups: boolean;
  skipPages: boolean;
  hasTelegramBotToken: boolean;
  telegramBotTokenMasked: string;
  telegramChatId: string;
}

export default function RulesFilterPage() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testingTg, setTestingTg] = useState(false);

  const [commentProbability, setCommentProbability] = useState(30);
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
  const [skipSponsored, setSkipSponsored] = useState(true);
  const [skipGroups, setSkipGroups] = useState(false);
  const [skipPages, setSkipPages] = useState(false);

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
        setCommentProbability(r.commentProbability);
        setBurstLikesMin(r.burstLikesMin);
        setBurstLikesMax(r.burstLikesMax);
        setBurstCommentsMin(r.burstCommentsMin);
        setBurstCommentsMax(r.burstCommentsMax);
        setActionDelayMinSec(r.actionDelayMinSec);
        setActionDelayMaxSec(r.actionDelayMaxSec);
        setCooldownMinMinutes(r.cooldownMinMinutes);
        setCooldownMaxMinutes(r.cooldownMaxMinutes);
        setKeywords(r.blacklistKeywords);
        setSkipSponsored(r.skipSponsored ?? true);
        setSkipGroups(r.skipGroups ?? false);
        setSkipPages(r.skipPages ?? false);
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
          commentProbability,
          burstLikesMin,
          burstLikesMax,
          burstCommentsMin,
          burstCommentsMax,
          actionDelayMinSec,
          actionDelayMaxSec,
          cooldownMinMinutes,
          cooldownMaxMinutes,
          blacklistKeywords: keywords,
          skipSponsored,
          skipGroups,
          skipPages,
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
      setSkipSponsored(data.rules.skipSponsored);
      setSkipGroups(data.rules.skipGroups);
      setSkipPages(data.rules.skipPages);
      setHasTelegramBotToken(data.rules.hasTelegramBotToken);
      setTelegramBotToken("");
      setClearTelegramBotToken(false);
      setFeedback({
        type: "ok",
        text: "Aturan gelombang, blacklist, dan notifikasi Telegram berhasil disimpan.",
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
    <div className="space-y-5">
      <header>
        <h1 className="text-base font-semibold tracking-tight text-zinc-950 sm:text-lg">
          Aturan &amp; Filter
        </h1>
        <p className="mt-0.5 text-xs text-zinc-500">
          Atur pola gelombang acak, peluang komentar AI, blacklist kata kunci, dan alert Telegram.
        </p>
      </header>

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

      <form onSubmit={handleSave} className="space-y-5">
        {/* Pengaturan Gelombang Acak */}
        <section className="card-surface divide-y divide-zinc-100">
          <div className="flex items-start gap-2.5 p-4 sm:p-5">
            <Activity
              className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500"
              strokeWidth={1.65}
            />
            <div>
              <h2 className="text-sm font-semibold text-zinc-950">
                Pola Gelombang Acak
              </h2>
              <p className="mt-0.5 text-xs text-zinc-500">
                Target aksi, jeda antar-aksi, dan cooldown diacak alami di tiap gelombang.
              </p>
            </div>
          </div>

          <div className="space-y-4 p-4 sm:p-5">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <span className="label-base">Like per Gelombang (Min – Max)</span>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="burst-likes-min"
                    className="mb-1 block text-[11px] font-medium text-zinc-500"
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
                    className="input-base font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label
                    htmlFor="burst-likes-max"
                    className="mb-1 block text-[11px] font-medium text-zinc-500"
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
                    className="input-base font-mono tabular-nums"
                  />
                </div>
              </div>
            </div>

            <div>
              <span className="label-base">
                Komentar per Gelombang (Min – Max)
              </span>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="burst-comments-min"
                    className="mb-1 block text-[11px] font-medium text-zinc-500"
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
                    className="input-base font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label
                    htmlFor="burst-comments-max"
                    className="mb-1 block text-[11px] font-medium text-zinc-500"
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
                    className="input-base font-mono tabular-nums"
                  />
                </div>
              </div>
            </div>

            <div>
              <span className="label-base">
                Jeda Antar-Aksi dalam Detik (Min – Max)
              </span>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="action-delay-min"
                    className="mb-1 block text-[11px] font-medium text-zinc-500"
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
                    className="input-base font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label
                    htmlFor="action-delay-max"
                    className="mb-1 block text-[11px] font-medium text-zinc-500"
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
                    className="input-base font-mono tabular-nums"
                  />
                </div>
              </div>
            </div>

            <div>
              <span className="label-base">
                Istirahat Antar-Gelombang dalam Menit (Min – Max)
              </span>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="cooldown-min"
                    className="mb-1 block text-[11px] font-medium text-zinc-500"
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
                    className="input-base font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cooldown-max"
                    className="mb-1 block text-[11px] font-medium text-zinc-500"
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
                    className="input-base font-mono tabular-nums"
                  />
                </div>
              </div>
            </div>
          </div>

          {rhythmRisk.isTooFast && (
            <div className="flex items-start gap-2.5 rounded-xl bg-amber-50/70 p-3.5 text-xs text-amber-900">
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0 text-amber-600"
                strokeWidth={1.65}
              />
              <div className="space-y-1">
                <p className="font-semibold">
                  Ritme terlalu cepat berisiko memicu checkpoint Facebook:
                </p>
                <ul className="list-disc space-y-0.5 pl-4 text-amber-800">
                  {rhythmRisk.reasons.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
                <p className="text-[11px] text-amber-700">
                  Tetap bisa disimpan, namun disarankan jeda minimal{" "}
                  <span className="font-mono tabular-nums">8</span> detik dan
                  istirahat minimal{" "}
                  <span className="font-mono tabular-nums">2</span> menit.
                </p>
              </div>
            </div>
          )}
          </div>
        </section>

        {/* Peluang Komentar AI */}
        <section className="card-surface divide-y divide-zinc-100">
          <div className="p-4 sm:p-5">
            <h2 className="text-sm font-semibold text-zinc-950">
              Peluang Komentar AI
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              Seberapa sering postingan yang disukai juga dikomentari AI (
              <span className="font-mono tabular-nums">0%</span> untuk mode Like
              saja).
            </p>
          </div>

          <div className="p-4 sm:p-5">
            <div className="max-w-md">
            <label htmlFor="comment-prob" className="label-base">
              Probabilitas Komentar (
              <span className="font-mono tabular-nums">
                {commentProbability}%
              </span>
              )
            </label>
            <div className="flex items-center gap-3">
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
                className="h-1.5 w-full cursor-pointer accent-[#0a0a0a]"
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
                className="input-base !w-20 text-center font-mono tabular-nums"
              />
            </div>
            </div>
          </div>
        </section>

        {/* Filter Jenis Postingan */}
        <section className="card-surface divide-y divide-zinc-100">
          <div className="p-4 sm:p-5">
            <h2 className="text-sm font-semibold text-zinc-950">
              Filter Jenis Postingan
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              Pilih jenis postingan beranda yang akan dilewati sebelum worker melakukan Like atau Komentar.
            </p>
          </div>

          <div className="flex items-center justify-between gap-4 p-4 sm:p-5">
            <div className="min-w-0">
              <div className="text-sm font-medium text-zinc-950">
                Lewati Bersponsor / Iklan
              </div>
              <p className="mt-0.5 text-xs text-zinc-500">
                Sponsored, iklan, kemitraan berbayar.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={skipSponsored}
              aria-label="Lewati Bersponsor / Iklan"
              disabled={loading}
              onClick={() => setSkipSponsored((prev) => !prev)}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
                skipSponsored ? "bg-[#0a0a0a]" : "bg-zinc-200"
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                  skipSponsored ? "translate-x-6" : "translate-x-1"
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between gap-4 p-4 sm:p-5">
            <div className="min-w-0">
              <div className="text-sm font-medium text-zinc-950">
                Lewati Postingan Grup
              </div>
              <p className="mt-0.5 text-xs text-zinc-500">
                Postingan dari <span className="font-mono">/groups/...</span>.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={skipGroups}
              aria-label="Lewati Postingan Grup"
              disabled={loading}
              onClick={() => setSkipGroups((prev) => !prev)}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
                skipGroups ? "bg-[#0a0a0a]" : "bg-zinc-200"
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                  skipGroups ? "translate-x-6" : "translate-x-1"
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between gap-4 p-4 sm:p-5">
            <div className="min-w-0">
              <div className="text-sm font-medium text-zinc-950">
                Lewati Halaman &amp; Disarankan
              </div>
              <p className="mt-0.5 text-xs text-zinc-500">
                Fanspage, <em>Follow/Ikuti</em>, <em>Suggested for you</em>.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={skipPages}
              aria-label="Lewati Halaman & Disarankan"
              disabled={loading}
              onClick={() => setSkipPages((prev) => !prev)}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
                skipPages ? "bg-[#0a0a0a]" : "bg-zinc-200"
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                  skipPages ? "translate-x-6" : "translate-x-1"
                }`}
              />
            </button>
          </div>
        </section>

        {/* Blacklist Keywords */}
        <section className="card-surface divide-y divide-zinc-100">
          <div className="p-4 sm:p-5">
            <h2 className="text-sm font-semibold text-zinc-950">
              Kata Kunci Blacklist
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              Postingan yang mengandung kata kunci ini otomatis dilewati.
            </p>
          </div>

          <div className="space-y-3.5 p-4 sm:p-5">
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
              placeholder="Pisahkan dengan koma, misal: berita duka, lelang"
              className="input-base"
            />
            <button
              type="button"
              onClick={handleAddKeyword}
              disabled={loading || !newKeyword.trim()}
              className="btn-secondary shrink-0"
            >
              <Plus className="h-4 w-4 text-zinc-600" strokeWidth={1.65} />
              <span>Tambah</span>
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {keywords.length === 0 ? (
              <span className="text-xs text-zinc-400">
                Belum ada kata kunci blacklist.
              </span>
            ) : (
              keywords.map((kw) => (
                <span
                  key={kw}
                  className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-zinc-50 py-1 pl-2.5 pr-1.5 text-xs font-medium text-zinc-800"
                >
                  <span>{kw}</span>
                  <button
                    type="button"
                    onClick={() => handleRemoveKeyword(kw)}
                    className="rounded-full p-0.5 text-zinc-400 transition-colors hover:bg-zinc-200 hover:text-zinc-900"
                    aria-label={`Hapus ${kw}`}
                  >
                    <X className="h-3 w-3" strokeWidth={1.75} />
                  </button>
                </span>
              ))
            )}
          </div>
          </div>
        </section>

        {/* Telegram Alert */}
        <section className="card-surface divide-y divide-zinc-100">
          <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
            <div className="flex items-start gap-2.5">
              <Bell
                className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500"
                strokeWidth={1.65}
              />
              <div>
                <h2 className="text-sm font-semibold text-zinc-950">
                  Alert Telegram (Opsional)
                </h2>
                <p className="mt-0.5 text-xs text-zinc-500">
                  Kirim peringatan instan bila akun terdeteksi Checkpoint atau logout.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleTestTelegram()}
              disabled={loading || testingTg}
              className="btn-secondary self-start text-xs sm:self-auto"
            >
              {testingTg ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.65} />
              ) : (
                <Send className="h-3.5 w-3.5 text-zinc-600" strokeWidth={1.65} />
              )}
              <span>{testingTg ? "Mengirim..." : "Uji Telegram"}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2 sm:p-5">
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label htmlFor="tg-token" className="label-base !mb-0">
                  Telegram Bot Token
                </label>
                {hasTelegramBotToken && !clearTelegramBotToken && (
                  <button
                    type="button"
                    onClick={() => setClearTelegramBotToken(true)}
                    className="text-[11px] font-medium text-zinc-500 underline hover:text-zinc-950"
                  >
                    Kosongkan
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
                      ? "Tersimpan (kosongkan jika tidak diganti)"
                      : "123456789:ABCdefGHI..."
                }
                className="input-base font-mono text-xs"
              />
              <p className="helper-text">
                Token dari @BotFather, disimpan aman di server.
              </p>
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
                placeholder="987654321 atau -100123456789"
                className="input-base font-mono text-xs"
              />
              <p className="helper-text">
                ID chat pribadi atau grup tujuan notifikasi alert.
              </p>
            </div>
          </div>
        </section>

        <div className="flex justify-end">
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
                <span>Simpan Aturan</span>
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
