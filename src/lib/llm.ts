import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  llmConfigs,
  type FallbackAction,
  type LlmConfigRow,
  type LlmProvider,
} from "@/db/schema";
import { decryptSecret } from "@/lib/crypto";

export interface ProviderPreset {
  id: LlmProvider;
  label: string;
  defaultBaseUrl: string;
  requiresApiKey: boolean;
  recommendedModels: string[];
}

export const LLM_PROVIDER_PRESETS: Record<LlmProvider, ProviderPreset> = {
  deepseek: {
    id: "deepseek",
    label: "DeepSeek",
    defaultBaseUrl: "https://api.deepseek.com/v1",
    requiresApiKey: true,
    recommendedModels: ["deepseek-chat", "deepseek-reasoner"],
  },
  gemini: {
    id: "gemini",
    label: "Google Gemini",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    requiresApiKey: true,
    recommendedModels: [
      "gemini-2.5-flash",
      "gemini-2.0-flash",
      "gemini-1.5-flash",
    ],
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    defaultBaseUrl: "https://api.openai.com/v1",
    requiresApiKey: true,
    recommendedModels: ["gpt-4o-mini", "gpt-4.1-mini", "gpt-4o"],
  },
  openrouter: {
    id: "openrouter",
    label: "OpenRouter",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    requiresApiKey: true,
    recommendedModels: [
      "deepseek/deepseek-chat",
      "google/gemini-2.0-flash-001",
      "meta-llama/llama-3.3-70b-instruct",
    ],
  },
  groq: {
    id: "groq",
    label: "Groq",
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    requiresApiKey: true,
    recommendedModels: [
      "llama-3.3-70b-versatile",
      "llama-3.1-8b-instant",
      "gemma2-9b-it",
    ],
  },
  custom: {
    id: "custom",
    label: "Custom / Ollama",
    defaultBaseUrl: "http://127.0.0.1:11434/v1",
    requiresApiKey: false,
    recommendedModels: ["llama3.2:3b", "qwen2.5:7b", "mistral:7b"],
  },
};

export interface RuntimeLlmConfig {
  provider: LlmProvider;
  model: string;
  baseUrl?: string | null;
  apiKey?: string | null;
  systemPrompt: string;
  temperature: number;
}

export type GenerateCommentResult =
  | {
      status: "COMMENT";
      commentText: string;
      provider: LlmProvider;
      model: string;
      usedFallback: boolean;
      warning?: string;
    }
  | {
      status: "LIKE_ONLY";
      reason: string;
    }
  | {
      status: "SKIP";
      reason: string;
    };

export interface TestLlmConnectionInput {
  configId?: number;
  role?: "primary" | "fallback";
  provider: LlmProvider;
  model: string;
  baseUrl?: string | null;
  apiKey?: string | null;
  systemPrompt: string;
  temperature: number;
}

export interface TestLlmConnectionResult {
  ok: boolean;
  latencyMs: number;
  provider: LlmProvider;
  model: string;
  sampleComment?: string;
  error?: string;
}

const REQUEST_TIMEOUT_MS = 25_000;

export interface StructuredLlmRequest {
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}

export interface StructuredLlmResponse {
  text: string;
  provider: LlmProvider;
  model: string;
  usedFallback: boolean;
  warning?: string;
}

function normalizeBaseUrl(provider: LlmProvider, customUrl?: string | null): string {
  const trimmed = customUrl?.trim();
  const base = trimmed || LLM_PROVIDER_PRESETS[provider].defaultBaseUrl;
  return base.replace(/\/+$/, "");
}

function cleanGeneratedComment(raw: string): string {
  let cleaned = raw
    // Strip <think>...</think> reasoning blocks from DeepSeek-R1 / QwQ / Ollama
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .trim();

  // Remove wrapping single or double quotes
  cleaned = cleaned.replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").trim();

  // Collapse multi-line outputs into a clean single line
  cleaned = cleaned
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ");

  // Remove accidental prefixes like "Komentar:"
  cleaned = cleaned.replace(/^(komentar|comment)\s*:\s*/i, "").trim();

  if (cleaned.length > 280) {
    cleaned = `${cleaned.slice(0, 277).trim()}...`;
  }

  return cleaned;
}

async function requestGeminiRaw(
  config: RuntimeLlmConfig,
  userPrompt: string,
  options?: { maxTokens?: number; timeoutMs?: number }
): Promise<string> {
  const apiKey = config.apiKey?.trim();
  if (!apiKey) {
    throw new Error("API Key Google Gemini belum diisi.");
  }

  const baseUrl = normalizeBaseUrl("gemini", config.baseUrl);
  const modelName = config.model.trim().replace(/^models\//, "");
  const endpoint = `${baseUrl}/models/${encodeURIComponent(modelName)}:generateContent`;

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: config.systemPrompt }],
      },
      contents: [
        {
          role: "user",
          parts: [{ text: userPrompt }],
        },
      ],
      generationConfig: {
        temperature: config.temperature,
        maxOutputTokens: options?.maxTokens ?? 150,
      },
    }),
    signal: AbortSignal.timeout(options?.timeoutMs ?? REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    const errBody = await response.text().catch(() => "");
    throw new Error(
      `Gemini HTTP ${response.status}: ${errBody.slice(0, 220) || response.statusText}`
    );
  }

  const data = (await response.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
      finishReason?: string;
    }>;
  };

  const rawText =
    data.candidates?.[0]?.content?.parts
      ?.map((p) => p.text ?? "")
      .join("")
      .trim() ?? "";

  if (!rawText) {
    throw new Error(
      `Respons Gemini kosong (finishReason: ${data.candidates?.[0]?.finishReason ?? "unknown"}).`
    );
  }

  return rawText;
}

async function callGeminiApi(
  config: RuntimeLlmConfig,
  postText: string
): Promise<string> {
  const rawText = await requestGeminiRaw(
    config,
    `Berikut adalah teks postingan beranda Facebook teman:\n\n"""\n${postText}\n"""\n\nTuliskan 1 komentar singkat yang natural sesuai instruksi sistem:`
  );

  const cleaned = cleanGeneratedComment(rawText);
  if (!cleaned) {
    throw new Error("Respons Gemini kosong setelah dibersihkan.");
  }

  return cleaned;
}

async function requestOpenAiCompatibleRaw(
  config: RuntimeLlmConfig,
  userPrompt: string,
  options?: { maxTokens?: number; timeoutMs?: number }
): Promise<string> {
  const preset = LLM_PROVIDER_PRESETS[config.provider];
  const apiKey = config.apiKey?.trim();

  if (preset.requiresApiKey && !apiKey) {
    throw new Error(`API Key untuk provider ${preset.label} belum diisi.`);
  }

  const baseUrl = normalizeBaseUrl(config.provider, config.baseUrl);
  const endpoint = baseUrl.endsWith("/chat/completions")
    ? baseUrl
    : `${baseUrl}/chat/completions`;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };

  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  } else if (config.provider === "custom") {
    headers.Authorization = "Bearer ollama";
  }

  if (config.provider === "openrouter") {
    headers["HTTP-Referer"] = "http://localhost:3000";
    headers["X-Title"] = "FB Auto-Interaksi Personal";
  }

  const response = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: config.model.trim(),
      temperature: config.temperature,
      max_tokens: options?.maxTokens ?? 180,
      messages: [
        {
          role: "system",
          content: config.systemPrompt,
        },
        {
          role: "user",
          content: userPrompt,
        },
      ],
    }),
    signal: AbortSignal.timeout(options?.timeoutMs ?? REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    const errBody = await response.text().catch(() => "");
    throw new Error(
      `${preset.label} HTTP ${response.status}: ${errBody.slice(0, 220) || response.statusText}`
    );
  }

  const data = (await response.json()) as {
    choices?: Array<{
      message?: { content?: string | null };
    }>;
  };

  const rawText = data.choices?.[0]?.message?.content?.trim() ?? "";
  if (!rawText) {
    throw new Error(`Respons ${preset.label} kosong.`);
  }

  return rawText;
}

async function callOpenAiCompatibleApi(
  config: RuntimeLlmConfig,
  postText: string
): Promise<string> {
  const rawText = await requestOpenAiCompatibleRaw(
    config,
    `Berikut adalah teks postingan beranda Facebook teman:\n\n"""\n${postText}\n"""\n\nTuliskan 1 komentar singkat yang natural sesuai instruksi sistem:`
  );

  const cleaned = cleanGeneratedComment(rawText);
  if (!cleaned) {
    throw new Error("Respons LLM kosong atau tidak menghasilkan komentar.");
  }

  return cleaned;
}

async function invokeProviderRaw(
  config: RuntimeLlmConfig,
  userPrompt: string,
  options?: { maxTokens?: number; timeoutMs?: number }
): Promise<string> {
  if (config.provider === "gemini") {
    return requestGeminiRaw(config, userPrompt, options);
  }
  return requestOpenAiCompatibleRaw(config, userPrompt, options);
}

async function invokeProvider(
  config: RuntimeLlmConfig,
  postText: string
): Promise<string> {
  if (config.provider === "gemini") {
    return callGeminiApi(config, postText);
  }
  return callOpenAiCompatibleApi(config, postText);
}

function hydrateConfigFromRow(row: LlmConfigRow): RuntimeLlmConfig {
  let decryptedKey: string | null = null;
  if (row.apiKeyEncrypted) {
    decryptedKey = decryptSecret(row.apiKeyEncrypted);
  }

  return {
    provider: row.provider,
    model: row.model,
    baseUrl: row.baseUrl,
    apiKey: decryptedKey,
    systemPrompt: row.systemPrompt,
    temperature: row.temperature,
  };
}

function resolveTerminalFallback(
  action: FallbackAction,
  reason: string
): GenerateCommentResult {
  if (action === "skip") {
    return { status: "SKIP", reason };
  }
  return { status: "LIKE_ONLY", reason };
}

/**
 * Generates a natural AI comment from the active LLM configuration in SQLite.
 * Automatically executes configured fallback strategy on timeout or HTTP 401/429/5xx errors.
 */
export async function generateComment(
  postText: string
): Promise<GenerateCommentResult> {
  const sanitizedPost = postText.trim();
  if (!sanitizedPost) {
    return {
      status: "LIKE_ONLY",
      reason: "Postingan tidak memiliki teks yang cukup untuk dikomentari.",
    };
  }

  const db = getDb();
  const activeRow = db
    .select()
    .from(llmConfigs)
    .where(eq(llmConfigs.isActive, true))
    .limit(1)
    .get();

  if (!activeRow) {
    return {
      status: "LIKE_ONLY",
      reason: "Belum ada konfigurasi LLM utama (isActive = true) di database.",
    };
  }

  try {
    const runtimePrimary = hydrateConfigFromRow(activeRow);
    const commentText = await invokeProvider(runtimePrimary, sanitizedPost);
    return {
      status: "COMMENT",
      commentText,
      provider: activeRow.provider,
      model: activeRow.model,
      usedFallback: false,
    };
  } catch (primaryErr) {
    const primaryMsg =
      primaryErr instanceof Error ? primaryErr.message : String(primaryErr);

    if (activeRow.fallbackAction === "use_fallback_provider") {
      const fallbackRow = db
        .select()
        .from(llmConfigs)
        .where(eq(llmConfigs.isFallback, true))
        .limit(1)
        .get();

      if (!fallbackRow || fallbackRow.id === activeRow.id) {
        return {
          status: "LIKE_ONLY",
          reason: `LLM utama gagal (${primaryMsg}) dan provider fallback belum dikonfigurasi. Beralih ke Like saja.`,
        };
      }

      try {
        const runtimeFallback = hydrateConfigFromRow(fallbackRow);
        const commentText = await invokeProvider(runtimeFallback, sanitizedPost);
        return {
          status: "COMMENT",
          commentText,
          provider: fallbackRow.provider,
          model: fallbackRow.model,
          usedFallback: true,
          warning: `Provider utama gagal (${primaryMsg}); berhasil menggunakan fallback ${fallbackRow.provider}/${fallbackRow.model}.`,
        };
      } catch (fallbackErr) {
        const fbMsg =
          fallbackErr instanceof Error
            ? fallbackErr.message
            : String(fallbackErr);
        return {
          status: "LIKE_ONLY",
          reason: `LLM utama gagal (${primaryMsg}) dan fallback juga gagal (${fbMsg}). Beralih ke Like saja.`,
        };
      }
    }

    return resolveTerminalFallback(
      activeRow.fallbackAction,
      `LLM utama gagal (${primaryMsg}). Menjalankan aksi fallback: ${activeRow.fallbackAction}.`
    );
  }
}

/**
 * Invokes the configured active LLM (with automatic fallback provider if enabled)
 * for structured tasks such as Auto-Post topic selection & JSON generation.
 */
export async function generateStructuredLlmText(
  request: StructuredLlmRequest
): Promise<StructuredLlmResponse> {
  const db = getDb();
  const activeRow = db
    .select()
    .from(llmConfigs)
    .where(eq(llmConfigs.isActive, true))
    .limit(1)
    .get();

  if (!activeRow) {
    throw new Error(
      "Belum ada konfigurasi AI / LLM utama (isActive = true) di database."
    );
  }

  const primaryRuntime: RuntimeLlmConfig = {
    ...hydrateConfigFromRow(activeRow),
    systemPrompt: request.systemPrompt,
    temperature: request.temperature ?? activeRow.temperature,
  };

  const callOpts = {
    maxTokens: request.maxTokens ?? 700,
    timeoutMs: request.timeoutMs ?? 40_000,
  };

  try {
    const text = await invokeProviderRaw(
      primaryRuntime,
      request.userPrompt,
      callOpts
    );
    return {
      text,
      provider: activeRow.provider,
      model: activeRow.model,
      usedFallback: false,
    };
  } catch (primaryErr) {
    const primaryMsg =
      primaryErr instanceof Error ? primaryErr.message : String(primaryErr);

    if (activeRow.fallbackAction === "use_fallback_provider") {
      const fallbackRow = db
        .select()
        .from(llmConfigs)
        .where(eq(llmConfigs.isFallback, true))
        .limit(1)
        .get();

      if (fallbackRow && fallbackRow.id !== activeRow.id) {
        const fallbackRuntime: RuntimeLlmConfig = {
          ...hydrateConfigFromRow(fallbackRow),
          systemPrompt: request.systemPrompt,
          temperature: request.temperature ?? fallbackRow.temperature,
        };
        const text = await invokeProviderRaw(
          fallbackRuntime,
          request.userPrompt,
          callOpts
        );
        return {
          text,
          provider: fallbackRow.provider,
          model: fallbackRow.model,
          usedFallback: true,
          warning: `Provider utama gagal (${primaryMsg}); berhasil menggunakan fallback ${fallbackRow.provider}/${fallbackRow.model}.`,
        };
      }
    }

    throw new Error(`LLM utama (${activeRow.provider}/${activeRow.model}) gagal: ${primaryMsg}`);
  }
}

/**
 * Tests LLM connection from dashboard using either a newly typed API key
 * or an existing encrypted API key stored in SQLite.
 */
export async function testLlmConnection(
  input: TestLlmConnectionInput
): Promise<TestLlmConnectionResult> {
  const startedAt = Date.now();

  try {
    let resolvedApiKey = input.apiKey?.trim() || null;

    // Allow testing already-saved configuration when password input is left empty/masked
    if (!resolvedApiKey || resolvedApiKey.includes("•")) {
      resolvedApiKey = null;
      const db = getDb();
      let existingRow: LlmConfigRow | undefined;

      if (input.configId) {
        existingRow = db
          .select()
          .from(llmConfigs)
          .where(eq(llmConfigs.id, input.configId))
          .get();
      } else if (input.role === "fallback") {
        existingRow = db
          .select()
          .from(llmConfigs)
          .where(eq(llmConfigs.isFallback, true))
          .get();
      } else {
        existingRow = db
          .select()
          .from(llmConfigs)
          .where(eq(llmConfigs.isActive, true))
          .get();
      }

      if (existingRow?.apiKeyEncrypted) {
        resolvedApiKey = decryptSecret(existingRow.apiKeyEncrypted);
      }
    }

    const samplePost =
      "Alhamdulillah akhirnya kerjaan minggu ini beres juga. Saatnya santai sore sambil ngopi hangat di teras rumah.";

    const comment = await invokeProvider(
      {
        provider: input.provider,
        model: input.model,
        baseUrl: input.baseUrl,
        apiKey: resolvedApiKey,
        systemPrompt: input.systemPrompt,
        temperature: input.temperature,
      },
      samplePost
    );

    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
      provider: input.provider,
      model: input.model,
      sampleComment: comment,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      provider: input.provider,
      model: input.model,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
