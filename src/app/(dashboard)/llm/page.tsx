"use client";

import { useEffect, useState, type FormEvent } from "react";
import {
  AlertCircle,
  CheckCircle2,
  FlaskConical,
  Loader2,
  Save,
  ShieldCheck,
} from "lucide-react";
import type { FallbackAction, LlmProvider } from "@/db/schema";

interface ProviderPresetDto {
  id: LlmProvider;
  label: string;
  defaultBaseUrl: string;
  requiresApiKey: boolean;
  recommendedModels: string[];
}

interface SafeLlmConfigDto {
  id: number;
  provider: LlmProvider;
  model: string;
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  systemPrompt: string;
  temperature: number;
  isActive: boolean;
  isFallback: boolean;
  fallbackAction: FallbackAction;
}

interface TestConnectionResponse {
  ok: boolean;
  latencyMs?: number;
  provider?: string;
  model?: string;
  sampleComment?: string;
  error?: string;
}

const PROVIDER_ORDER: LlmProvider[] = [
  "deepseek",
  "gemini",
  "openai",
  "openrouter",
  "groq",
  "custom",
];

export default function LlmSettingsPage() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [presets, setPresets] = useState<Record<
    LlmProvider,
    ProviderPresetDto
  > | null>(null);

  // Primary Provider State
  const [primaryId, setPrimaryId] = useState<number | undefined>(undefined);
  const [provider, setProvider] = useState<LlmProvider>("deepseek");
  const [model, setModel] = useState("deepseek-chat");
  const [baseUrl, setBaseUrl] = useState("");
  const [showCustomEndpointOverride, setShowCustomEndpointOverride] =
    useState(false);
  const [apiKey, setApiKey] = useState("");
  const [hasPrimaryKey, setHasPrimaryKey] = useState(false);
  const [clearPrimaryKey, setClearPrimaryKey] = useState(false);
  const [systemPrompt, setSystemPrompt] = useState("");
  const [temperature, setTemperature] = useState(0.7);
  const [fallbackAction, setFallbackAction] =
    useState<FallbackAction>("like_only");

  // Fallback Provider State
  const [fallbackId, setFallbackId] = useState<number | undefined>(undefined);
  const [fbProvider, setFbProvider] = useState<LlmProvider>("gemini");
  const [fbModel, setFbModel] = useState("gemini-2.0-flash");
  const [fbBaseUrl, setFbBaseUrl] = useState("");
  const [fbApiKey, setFbApiKey] = useState("");
  const [hasFallbackKey, setHasFallbackKey] = useState(false);
  const [clearFallbackKey, setClearFallbackKey] = useState(false);
  const [fbTemperature, setFbTemperature] = useState(0.7);

  // Testing & Feedback State
  const [testingPrimary, setTestingPrimary] = useState(false);
  const [testingFallback, setTestingFallback] = useState(false);
  const [primaryTestResult, setPrimaryTestResult] =
    useState<TestConnectionResponse | null>(null);
  const [fallbackTestResult, setFallbackTestResult] =
    useState<TestConnectionResponse | null>(null);
  const [feedback, setFeedback] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  useEffect(() => {
    async function load() {
      try {
        const res = await fetch("/api/llm", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as {
          primary: SafeLlmConfigDto;
          fallback: SafeLlmConfigDto;
          presets: Record<LlmProvider, ProviderPresetDto>;
        };
        setPresets(data.presets);

        const p = data.primary;
        setPrimaryId(p.id);
        setProvider(p.provider);
        setModel(p.model);
        setBaseUrl(p.baseUrl || "");
        if (
          p.provider === "custom" ||
          (p.baseUrl &&
            p.baseUrl !== data.presets[p.provider]?.defaultBaseUrl)
        ) {
          setShowCustomEndpointOverride(true);
        }
        setHasPrimaryKey(p.hasApiKey);
        setSystemPrompt(p.systemPrompt);
        setTemperature(p.temperature);
        setFallbackAction(p.fallbackAction);

        const f = data.fallback;
        setFallbackId(f.id);
        setFbProvider(f.provider);
        setFbModel(f.model);
        setFbBaseUrl(f.baseUrl || "");
        setHasFallbackKey(f.hasApiKey);
        setFbTemperature(f.temperature);
      } finally {
        setLoading(false);
      }
    }
    void load();
  }, []);

  function handleSelectPrimaryProvider(next: LlmProvider) {
    setProvider(next);
    setPrimaryTestResult(null);
    const preset = presets?.[next];
    if (preset) {
      setModel(preset.recommendedModels[0] || "");
      if (next === "custom") {
        setBaseUrl(preset.defaultBaseUrl);
        setShowCustomEndpointOverride(true);
      } else {
        setBaseUrl("");
        setShowCustomEndpointOverride(false);
      }
    }
  }

  function handleSelectFallbackProvider(next: LlmProvider) {
    setFbProvider(next);
    setFallbackTestResult(null);
    const preset = presets?.[next];
    if (preset) {
      setFbModel(preset.recommendedModels[0] || "");
      setFbBaseUrl(next === "custom" ? preset.defaultBaseUrl : "");
    }
  }

  async function handleTestConnection(role: "primary" | "fallback") {
    if (role === "primary") {
      setTestingPrimary(true);
      setPrimaryTestResult(null);
    } else {
      setTestingFallback(true);
      setFallbackTestResult(null);
    }

    try {
      const payload =
        role === "primary"
          ? {
              configId: primaryId,
              role: "primary",
              provider,
              model,
              baseUrl:
                provider === "custom" || showCustomEndpointOverride
                  ? baseUrl.trim() || null
                  : null,
              apiKey: apiKey.trim() || null,
              systemPrompt,
              temperature,
            }
          : {
              configId: fallbackId,
              role: "fallback",
              provider: fbProvider,
              model: fbModel,
              baseUrl:
                fbProvider === "custom" ? fbBaseUrl.trim() || null : null,
              apiKey: fbApiKey.trim() || null,
              systemPrompt,
              temperature: fbTemperature,
            };

      const res = await fetch("/api/llm/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = (await res.json().catch(() => ({
        ok: false,
        error: "Respons tidak valid dari server.",
      }))) as TestConnectionResponse;

      if (role === "primary") {
        setPrimaryTestResult(data);
      } else {
        setFallbackTestResult(data);
      }
    } catch {
      const netErr: TestConnectionResponse = {
        ok: false,
        error: "Tidak dapat menghubungi endpoint uji koneksi.",
      };
      if (role === "primary") setPrimaryTestResult(netErr);
      else setFallbackTestResult(netErr);
    } finally {
      if (role === "primary") setTestingPrimary(false);
      else setTestingFallback(false);
    }
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setSaving(true);

    try {
      const res = await fetch("/api/llm", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          primary: {
            id: primaryId,
            provider,
            model,
            baseUrl:
              provider === "custom" || showCustomEndpointOverride
                ? baseUrl.trim() || null
                : null,
            apiKey: apiKey.trim() || null,
            clearApiKey: clearPrimaryKey,
            systemPrompt,
            temperature,
            fallbackAction,
          },
          fallback: {
            id: fallbackId,
            provider: fbProvider,
            model: fbModel,
            baseUrl: fbProvider === "custom" ? fbBaseUrl.trim() || null : null,
            apiKey: fbApiKey.trim() || null,
            clearApiKey: clearFallbackKey,
            systemPrompt,
            temperature: fbTemperature,
          },
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        primary?: SafeLlmConfigDto;
        fallback?: SafeLlmConfigDto;
      };

      if (!res.ok || !data.primary) {
        setFeedback({
          type: "err",
          text: data.error || "Gagal menyimpan pengaturan AI / LLM.",
        });
        return;
      }

      setHasPrimaryKey(data.primary.hasApiKey);
      setApiKey("");
      setClearPrimaryKey(false);

      if (data.fallback) {
        setHasFallbackKey(data.fallback.hasApiKey);
        setFbApiKey("");
        setClearFallbackKey(false);
      }

      setFeedback({
        type: "ok",
        text: "Konfigurasi AI / LLM berhasil dienkripsi (AES-256-GCM) dan disimpan.",
      });
    } catch {
      setFeedback({ type: "err", text: "Gagal menghubungi server." });
    } finally {
      setSaving(false);
    }
  }

  const currentPrimaryPreset = presets?.[provider];
  const currentFallbackPreset = presets?.[fbProvider];

  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-base font-semibold tracking-tight text-zinc-950 sm:text-lg">
          AI &amp; LLM
        </h1>
        <p className="mt-0.5 text-xs text-zinc-500">
          Konfigurasi provider AI utama, gaya komentar personal, dan fallback otomatis.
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
        {/* Primary LLM Card */}
        <section className="card-surface divide-y divide-zinc-100">
          <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
            <div>
              <h2 className="text-sm font-semibold text-zinc-950">
                Provider AI Utama
              </h2>
              <p className="mt-0.5 text-xs text-zinc-500">
                Mendukung OpenAI-compatible API dan Google Gemini REST API.
              </p>
            </div>

            <button
              type="button"
              onClick={() => void handleTestConnection("primary")}
              disabled={loading || testingPrimary}
              className="btn-secondary self-start text-xs sm:self-auto"
            >
              {testingPrimary ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.65} />
              ) : (
                <FlaskConical
                  className="h-3.5 w-3.5 text-zinc-600"
                  strokeWidth={1.65}
                />
              )}
              <span>{testingPrimary ? "Menguji..." : "Test Koneksi"}</span>
            </button>
          </div>

          <div className="space-y-4 p-4 sm:p-5">
            {primaryTestResult && (
            <div
              className={`rounded-xl px-3.5 py-3 text-xs ${
                primaryTestResult.ok
                  ? "bg-emerald-50/70 text-emerald-900"
                  : "bg-rose-50/70 text-rose-800"
              }`}
            >
              {primaryTestResult.ok ? (
                <div className="space-y-1">
                  <div className="font-semibold">
                    Valid (
                    <span className="font-mono tabular-nums">
                      {primaryTestResult.latencyMs} ms
                    </span>
                    ) ·{" "}
                    <span className="font-mono">{primaryTestResult.model}</span>
                  </div>
                  <div className="text-emerald-800">
                    Sampel komentar:{" "}
                    <span className="font-medium text-emerald-950">
                      &ldquo;{primaryTestResult.sampleComment}&rdquo;
                    </span>
                  </div>
                </div>
              ) : (
                <div className="font-medium">
                  Uji Koneksi Gagal: {primaryTestResult.error}
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="llm-provider" className="label-base">
                Provider AI
              </label>
              <select
                id="llm-provider"
                disabled={loading}
                value={provider}
                onChange={(e) =>
                  handleSelectPrimaryProvider(e.target.value as LlmProvider)
                }
                className="input-base"
              >
                {PROVIDER_ORDER.map((id) => (
                  <option key={id} value={id}>
                    {presets?.[id]?.label ?? id}
                  </option>
                ))}
              </select>
              <p className="helper-text">
                Pilih penyedia API untuk menghasilkan komentar otomatis.
              </p>
            </div>

            <div>
              <label htmlFor="llm-model" className="label-base">
                Model AI
              </label>
              <input
                id="llm-model"
                type="text"
                required
                disabled={loading}
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="Ketik ID model..."
                className="input-base font-mono text-xs"
              />
              {currentPrimaryPreset && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {currentPrimaryPreset.recommendedModels.map((presetModel) => (
                    <button
                      key={presetModel}
                      type="button"
                      onClick={() => setModel(presetModel)}
                      className={`rounded-full border px-2.5 py-0.5 font-mono text-[11px] transition-colors ${
                        model === presetModel
                          ? "border-[#0a0a0a] bg-[#0a0a0a] text-white"
                          : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300 hover:text-zinc-950"
                      }`}
                    >
                      {presetModel}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label htmlFor="llm-apikey" className="label-base !mb-0">
                  API Key{" "}
                  {provider === "custom" ? "(Opsional untuk Ollama)" : ""}
                </label>
                <div className="flex items-center gap-2">
                  {hasPrimaryKey && !clearPrimaryKey && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
                      <ShieldCheck className="h-3 w-3" strokeWidth={1.75} />
                      Tersimpan
                    </span>
                  )}
                  {hasPrimaryKey && !clearPrimaryKey && (
                    <button
                      type="button"
                      onClick={() => setClearPrimaryKey(true)}
                      className="text-[11px] text-zinc-500 underline hover:text-zinc-950"
                    >
                      Hapus
                    </button>
                  )}
                </div>
              </div>
              <input
                id="llm-apikey"
                type="password"
                disabled={loading}
                value={apiKey}
                onChange={(e) => {
                  setApiKey(e.target.value);
                  if (e.target.value) setClearPrimaryKey(false);
                }}
                placeholder={
                  clearPrimaryKey
                    ? "API Key akan dihapus saat disimpan"
                    : hasPrimaryKey
                      ? "•••••••••••••••• (kosongkan jika tidak diganti)"
                      : provider === "custom"
                        ? "Kosongkan untuk local Ollama"
                        : "sk-..."
                }
                className="input-base font-mono text-xs"
              />
              <p className="helper-text">
                API key disimpan terenkripsi AES-256-GCM di server.
              </p>
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label htmlFor="llm-temp" className="label-base !mb-0">
                  Temperature (
                  <span className="font-mono tabular-nums">
                    {temperature.toFixed(1)}
                  </span>
                  )
                </label>
                {provider !== "custom" && (
                  <button
                    type="button"
                    onClick={() =>
                      setShowCustomEndpointOverride((prev) => !prev)
                    }
                    className="text-[11px] text-zinc-500 underline hover:text-zinc-950"
                  >
                    {showCustomEndpointOverride
                      ? "Base URL Default"
                      : "Ubah Base URL"}
                  </button>
                )}
              </div>
              <div className="flex items-center gap-3 pt-1">
                <input
                  id="llm-temp"
                  type="range"
                  min={0}
                  max={1.5}
                  step={0.1}
                  disabled={loading}
                  value={temperature}
                  onChange={(e) => setTemperature(Number(e.target.value))}
                  className="h-1.5 w-full cursor-pointer accent-[#0a0a0a]"
                />
                <input
                  type="number"
                  min={0}
                  max={2}
                  step={0.1}
                  disabled={loading}
                  value={temperature}
                  onChange={(e) => setTemperature(Number(e.target.value))}
                  className="input-base !w-20 text-center font-mono tabular-nums"
                />
              </div>
              <p className="helper-text">
                Nilai lebih tinggi menghasilkan variasi komentar lebih kreatif.
              </p>
            </div>
          </div>

          {(provider === "custom" || showCustomEndpointOverride) && (
            <div>
              <label htmlFor="llm-baseurl" className="label-base">
                Base URL Endpoint
              </label>
              <input
                id="llm-baseurl"
                type="url"
                required={provider === "custom"}
                disabled={loading}
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={
                  currentPrimaryPreset?.defaultBaseUrl ||
                  "http://127.0.0.1:11434/v1"
                }
                className="input-base font-mono text-xs"
              />
              <p className="helper-text">
                Default:{" "}
                <code className="rounded bg-zinc-100 px-1 py-0.5 font-mono text-[11px] text-zinc-700">
                  {currentPrimaryPreset?.defaultBaseUrl}
                </code>
              </p>
            </div>
          )}

          </div>

          <div className="p-4 sm:p-5">
            <label htmlFor="llm-prompt" className="label-base">
              System Prompt (Gaya Komentar)
            </label>
            <textarea
              id="llm-prompt"
              rows={4}
              required
              disabled={loading}
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              className="input-base leading-relaxed"
            />
            <p className="helper-text">
              Instruksi nada, panjang kalimat, dan gaya bahasa komentar AI.
            </p>
          </div>
        </section>

        {/* Fallback Strategy & Backup Provider (Flat Card, Hairline Divider) */}
        <section className="card-surface divide-y divide-zinc-100">
          <div className="p-4 sm:p-5">
            <h2 className="text-sm font-semibold text-zinc-950">
              Strategi Fallback
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              Tindakan otomatis saat provider AI utama timeout atau error 429/5xx.
            </p>
          </div>

          <div className="p-4 sm:p-5">
            <label htmlFor="fallback-action" className="label-base">
              Tindakan Saat AI Utama Gagal
            </label>
            <select
              id="fallback-action"
              disabled={loading}
              value={fallbackAction}
              onChange={(e) =>
                setFallbackAction(e.target.value as FallbackAction)
              }
              className="input-base"
            >
              <option value="use_fallback_provider">
                Alihkan ke Provider Cadangan (Fallback Provider)
              </option>
              <option value="like_only">
                Berikan Like saja tanpa komentar (Like Only)
              </option>
              <option value="skip">
                Lewati postingan tanpa interaksi (Skip)
              </option>
            </select>
          </div>

          {fallbackAction === "use_fallback_provider" && (
            <div className="space-y-4 p-4 sm:p-5">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="text-xs font-semibold text-zinc-900">
                  Provider Cadangan (Fallback)
                </div>
                <button
                  type="button"
                  onClick={() => void handleTestConnection("fallback")}
                  disabled={loading || testingFallback}
                  className="btn-secondary self-start !px-3 !py-1.5 text-xs sm:self-auto"
                >
                  {testingFallback ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.65} />
                  ) : (
                    <FlaskConical
                      className="h-3.5 w-3.5 text-zinc-600"
                      strokeWidth={1.65}
                    />
                  )}
                  <span>
                    {testingFallback ? "Menguji..." : "Test Fallback"}
                  </span>
                </button>
              </div>

              {fallbackTestResult && (
                <div
                  className={`rounded-xl px-3.5 py-2.5 text-xs ${
                    fallbackTestResult.ok
                      ? "bg-emerald-50/70 text-emerald-900"
                      : "bg-rose-50/70 font-medium text-rose-800"
                  }`}
                >
                  {fallbackTestResult.ok ? (
                    <>
                      Fallback Valid (
                      <span className="font-mono tabular-nums">
                        {fallbackTestResult.latencyMs} ms
                      </span>
                      ): &ldquo;{fallbackTestResult.sampleComment}&rdquo;
                    </>
                  ) : (
                    <>Fallback Gagal: {fallbackTestResult.error}</>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="fb-provider" className="label-base">
                    Provider Cadangan
                  </label>
                  <select
                    id="fb-provider"
                    disabled={loading}
                    value={fbProvider}
                    onChange={(e) =>
                      handleSelectFallbackProvider(
                        e.target.value as LlmProvider
                      )
                    }
                    className="input-base"
                  >
                    {PROVIDER_ORDER.map((id) => (
                      <option key={id} value={id}>
                        {presets?.[id]?.label ?? id}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="fb-model" className="label-base">
                    Model Cadangan
                  </label>
                  <input
                    id="fb-model"
                    type="text"
                    required
                    disabled={loading}
                    value={fbModel}
                    onChange={(e) => setFbModel(e.target.value)}
                    className="input-base font-mono text-xs"
                  />
                  {currentFallbackPreset && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {currentFallbackPreset.recommendedModels.map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setFbModel(m)}
                          className={`rounded-full border px-2.5 py-0.5 font-mono text-[11px] transition-colors ${
                            fbModel === m
                              ? "border-[#0a0a0a] bg-[#0a0a0a] text-white"
                              : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300 hover:text-zinc-950"
                          }`}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label htmlFor="fb-apikey" className="label-base !mb-0">
                      API Key Cadangan
                    </label>
                    {hasFallbackKey && !clearFallbackKey && (
                      <button
                        type="button"
                        onClick={() => setClearFallbackKey(true)}
                        className="text-[11px] text-zinc-500 underline hover:text-zinc-950"
                      >
                        Hapus
                      </button>
                    )}
                  </div>
                  <input
                    id="fb-apikey"
                    type="password"
                    disabled={loading}
                    value={fbApiKey}
                    onChange={(e) => {
                      setFbApiKey(e.target.value);
                      if (e.target.value) setClearFallbackKey(false);
                    }}
                    placeholder={
                      clearFallbackKey
                        ? "API Key cadangan akan dihapus"
                        : hasFallbackKey
                          ? "•••••••••••••••• (tersimpan)"
                          : "Masukkan API key cadangan..."
                    }
                    className="input-base font-mono text-xs"
                  />
                </div>

                <div>
                  <label htmlFor="fb-temp" className="label-base">
                    Temperature Cadangan (
                    <span className="font-mono tabular-nums">
                      {fbTemperature.toFixed(1)}
                    </span>
                    )
                  </label>
                  <input
                    id="fb-temp"
                    type="number"
                    min={0}
                    max={2}
                    step={0.1}
                    disabled={loading}
                    value={fbTemperature}
                    onChange={(e) => setFbTemperature(Number(e.target.value))}
                    className="input-base font-mono tabular-nums"
                  />
                </div>
              </div>

              {fbProvider === "custom" && (
                <div>
                  <label htmlFor="fb-baseurl" className="label-base">
                    Base URL Cadangan (Custom / Ollama)
                  </label>
                  <input
                    id="fb-baseurl"
                    type="url"
                    required
                    disabled={loading}
                    value={fbBaseUrl}
                    onChange={(e) => setFbBaseUrl(e.target.value)}
                    placeholder="http://127.0.0.1:11434/v1"
                    className="input-base font-mono text-xs"
                  />
                </div>
              )}
            </div>
          )}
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
                <span>Simpan Konfigurasi AI</span>
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
