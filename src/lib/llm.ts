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

export type DetectedPostLanguage = "en" | "id" | "auto";

export type GenerateCommentResult =
  | {
      status: "COMMENT";
      commentText: string;
      provider: LlmProvider;
      model: string;
      usedFallback: boolean;
      warning?: string;
      detectedLang?: DetectedPostLanguage;
    }
  | {
      status: "LIKE_ONLY";
      reason: string;
    }
  | {
      status: "SKIP";
      reason: string;
    };

export interface GenerateCommentReplyInput {
  postCaption?: string | null;
  commentAuthor?: string | null;
  commentText: string;
  recentReplies?: ReadonlyArray<string>;
}

export type GenerateCommentReplyResult =
  | {
      status: "REPLY";
      replyText: string;
      provider: LlmProvider;
      model: string;
      usedFallback: boolean;
      warning?: string;
      detectedLang: DetectedPostLanguage;
    }
  | {
      status: "LIKE_ONLY";
      reason: string;
      detectedLang: DetectedPostLanguage;
    }
  | {
      status: "SKIP";
      reason: string;
      detectedLang: DetectedPostLanguage;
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

const FB_UI_EXACT_NOISE_RE =
  /^(?:like|suka|love|haha|wow|sad|angry|care|comment|comments|komentar|komentari|share|shares|bagikan|send|kirim|follow|following|ikuti|mengikuti|see more|lihat selengkapnya|lihat lainnya|see translation|lihat terjemahan|see original|lihat yang asli|rate this translation|beri nilai terjemahan ini|hide translation|sembunyikan terjemahan|all reactions:?|semua tanggapan:?|most relevant|paling relevan|top comments|komentar teratas|write a comment(?:\.\.\.|…)?|tulis komentar(?:\.\.\.|…)?|sponsored|bersponsor|suggested for you|disarankan untuk anda|original audio|audio asli)$/i;

const FB_UI_MULTI_ACTION_TOKEN_RE =
  /\b(?:like|suka|comment|comments|komentari|komentar|share|shares|bagikan|send|kirim|follow|following|ikuti|mengikuti|see\s+more|lihat\s+selengkapnya|lihat\s+lainnya|see\s+translation|lihat\s+terjemahan|see\s+original|lihat\s+yang\s+asli)\b/gi;

const FB_UI_COUNT_TOKEN_RE =
  /\b\d+(?:[.,]\d+)?\s*(?:[kmb]|rb|ribu|jt|juta)?\+?\s*(?:likes?|suka|comments?|komentar|shares?|bagikan|kali\s+dibagikan|views?|tayangan|ditonton|reactions?|tanggapan|plays?)\b/gi;

const FB_UI_PURE_NUMBER_RE =
  /^\d+(?:[.,]\d+)?\s*(?:[kmb]|rb|ribu|jt|juta)?\+?$/i;

const FB_UI_TIMESTAMP_LINE_RE =
  /^(?:just\s+now|baru\s+saja|yesterday(?:\s+at\s+\d{1,2}[:.]\d{2}(?:\s*[ap]m)?)?|kemarin(?:\s+pukul\s+\d{1,2}[:.]\d{2})?|\d{1,3}\s*(?:s|m|h|d|w|y|sec|secs|second|seconds|min|mins|minute|minutes|hr|hrs|hour|hours|day|days|wk|wks|week|weeks|mo|mos|month|months|yr|yrs|year|years|dtk|detik|mnt|menit|jam|hr|hari|mgg|minggu|bln|bulan|thn|tahun)(?:\s+(?:ago|yang\s+lalu))?|\d{1,2}\s+(?:jan|feb|mar|apr|may|mei|jun|jul|aug|agu|agt|sep|oct|okt|nov|dec|des)[a-z]*(?:\s+\d{4})?(?:\s+(?:at|pukul)\s+\d{1,2}[:.]\d{2}(?:\s*[ap]m)?)?|(?:jan|feb|mar|apr|may|mei|jun|jul|aug|agu|agt|sep|oct|okt|nov|dec|des)[a-z]*\s+\d{1,2}(?:,?\s+\d{4})?(?:\s+(?:at|pukul)\s+\d{1,2}[:.]\d{2}(?:\s*[ap]m)?)?|\d{1,2}[:.]\d{2}(?:\s*[ap]m)?)$/i;

const FB_UI_LEADING_TIMESTAMP_RE =
  /^(?:just\s+now|baru\s+saja|\d{1,3}\s*(?:s|m|h|d|w|y|mins?|hrs?|days?|wks?|yrs?|mnt|menit|jam|hr|hari|mgg|minggu|bln|bulan|thn|tahun)(?:\s+(?:ago|yang\s+lalu))?)\s*[·•]\s*/i;

const EN_COMMON_WORDS = new Set([
  "the", "be", "to", "of", "and", "in", "that", "have", "has", "had",
  "for", "not", "with", "you", "your", "yours", "this", "these", "those",
  "but", "his", "her", "hers", "she", "he", "they", "them", "their", "theirs",
  "we", "our", "ours", "my", "mine", "it", "its", "from", "by", "about",
  "into", "through", "during", "before", "after", "above", "below", "between",
  "under", "again", "then", "once", "here", "there", "when", "where", "why",
  "how", "all", "both", "each", "few", "more", "most", "other", "some", "such",
  "only", "own", "same", "than", "too", "very", "can", "could", "will", "would",
  "shall", "should", "may", "might", "must", "just", "now", "also", "because",
  "while", "if", "or", "as", "at", "on", "up", "out", "off", "over", "are",
  "was", "were", "is", "am", "been", "being", "do", "does", "did", "doing",
  "done", "get", "got", "getting", "make", "made", "making", "know", "knew",
  "known", "think", "thought", "take", "took", "taking", "come", "came",
  "coming", "want", "wanted", "look", "looking", "use", "used", "using",
  "find", "found", "give", "gave", "tell", "told", "work", "working", "worked",
  "try", "tried", "trying", "ask", "need", "needed", "feel", "feeling", "felt",
  "leave", "left", "keep", "let", "seem", "help", "talk", "talking", "show",
  "hear", "heard", "believe", "bring", "happen", "happened", "write", "written",
  "remember", "love", "loved", "loving", "wait", "waiting", "stay", "going",
  "good", "great", "best", "better", "new", "first", "last", "long", "little",
  "big", "old", "right", "different", "small", "next", "early", "important",
  "bad", "able", "happy", "nice", "awesome", "amazing", "beautiful", "wonderful",
  "today", "tomorrow", "yesterday", "morning", "evening", "tonight", "night",
  "week", "month", "year", "day", "days", "time", "people", "life", "world",
  "way", "thing", "things", "friends", "friend", "family", "home", "house",
  "coffee", "thanks", "thank", "please", "sorry", "really", "actually",
  "always", "never", "still", "already", "finally", "ever", "much", "many",
  "every", "everyone", "everything", "someone", "something", "nothing",
  "anyone", "anything", "what", "which", "who", "whose", "soon", "so",
  "i'm", "i've", "i'll", "i'd", "you're", "you've", "you'll", "you'd",
  "he's", "she's", "it's", "we're", "we've", "we'll", "they're", "they've",
  "they'll", "that's", "there's", "here's", "what's", "who's", "let's",
  "don't", "doesn't", "didn't", "isn't", "aren't", "wasn't", "weren't",
  "won't", "wouldn't", "can't", "couldn't", "shouldn't", "haven't", "hasn't",
  "hadn't", "ain't", "gonna", "wanna", "gotta", "y'all",
]);

const ID_COMMON_WORDS = new Set([
  "yang", "yg", "dan", "di", "ke", "dari", "untuk", "utk", "dengan", "dgn",
  "pada", "ini", "itu", "tidak", "tdk", "tak", "bukan", "bisa", "ada",
  "sudah", "udah", "udh", "belum", "blm", "masih", "lagi", "lg", "juga", "jg",
  "sama", "kalau", "kalo", "kl", "tapi", "tp", "tetapi", "namun", "karena",
  "karna", "krn", "saya", "aku", "gw", "gue", "kamu", "km", "lu", "loe",
  "anda", "kita", "kami", "mereka", "dia", "nya", "semua", "banyak", "baru",
  "mau", "harus", "jadi", "jd", "buat", "hanya", "cuma", "cuman", "saja", "aja",
  "banget", "bgt", "gak", "ga", "gk", "nggak", "ngga", "enggak", "engga",
  "dong", "sih", "deh", "nih", "tuh", "kok", "yuk", "emang", "emg", "memang",
  "kayak", "kaya", "kyk", "gimana", "bagaimana", "kenapa", "knp", "apa",
  "siapa", "kapan", "dimana", "sekarang", "skrg", "dulu", "nanti", "selalu",
  "pernah", "sampai", "sampe", "biar", "malah", "padahal", "apalagi", "seperti",
  "oleh", "atau", "agar", "supaya", "sehingga", "meski", "meskipun", "walaupun",
  "mungkin", "pasti", "tentu", "cukup", "sangat", "terlalu", "lebih", "paling",
  "sendiri", "bersama", "tentang", "antara", "setelah", "sebelum", "selama",
  "ketika", "saat", "saatnya", "waktu", "hari", "pagi", "siang", "sore",
  "malam", "malem", "besok", "kemarin", "minggu", "bulan", "tahun", "semoga",
  "selamat", "makasih", "terima", "kasih", "terimakasih", "alhamdulillah",
  "masyaallah", "insyaallah", "semangat", "mantap", "mantul", "keren", "enak",
  "seru", "santai", "ngopi", "kerja", "kerjaan", "makan", "minum", "jalan",
  "pulang", "tidur", "bangun", "beli", "jual", "harga", "murah", "mahal",
  "teman", "temen", "orang", "org", "rumah", "keluarga", "anak", "istri",
  "suami", "ayah", "bapak", "ibu", "kakak", "adik", "mbak", "abang",
  "akhirnya", "sambil", "capek", "cape", "hujan", "panas", "dingin", "macet",
  "lancar", "gampang", "susah", "ribet", "lumayan", "kocak", "lucu", "sedih",
  "senang", "seneng", "bahagia", "syukur", "nikmat", "rezeki", "berkah",
  "aamiin", "amin", "bagus", "baik", "bener", "beneran", "terus", "trus",
  "jangan", "jgn", "punya", "sukses", "sehat", "wkwk", "wkwkwk",
]);

/**
 * Strips common Facebook UI chrome (action buttons, translation links,
 * follow badges, reaction/comment counters, and timestamps) from scraped post text.
 */
export function cleanPostTextForLlm(raw: string): string {
  const normalized = raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\u200B-\u200D\uFEFF]/g, "");

  const keptLines: string[] = [];

  for (const rawLine of normalized.split("\n")) {
    let line = rawLine.trim();
    if (!line) continue;

    // Strip leading short timestamp + middle-dot separator (e.g., "2h · Hello...")
    line = line.replace(FB_UI_LEADING_TIMESTAMP_RE, "").trim();

    // Strip dot-separated follow/translation badges (e.g., "Author · Follow")
    line = line
      .replace(
        /\s*[·•]\s*(?:follow|following|ikuti|mengikuti|see\s+translation|lihat\s+terjemahan|see\s+original|lihat\s+yang\s+asli)\b/gi,
        ""
      )
      .trim();

    // Strip trailing inline "See more" / "Lihat selengkapnya" / "See translation"
    line = line
      .replace(
        /(?:…|\.\.\.)?\s*(?:see\s+more|lihat\s+selengkapnya|lihat\s+lainnya|see\s+translation|lihat\s+terjemahan|see\s+original|lihat\s+yang\s+asli|rate\s+this\s+translation|beri\s+nilai\s+terjemahan\s+ini)\s*$/gi,
        ""
      )
      .trim();

    // Strip trailing flattened action bar (e.g., "... Like Comment Share")
    line = line
      .replace(
        /\s+(?:like|suka)\s+(?:comment|komentari|komentar)\s+(?:share|bagikan)\s*$/i,
        ""
      )
      .trim();

    // Trim dangling separator dots at line edges
    line = line.replace(/^[·•\s]+|[·•\s]+$/g, "").trim();
    if (!line) continue;

    // Drop pure separators/punctuation
    if (/^[·•|,\-–—._\s]+$/.test(line)) continue;

    // Drop exact single UI label lines
    if (FB_UI_EXACT_NOISE_RE.test(line)) continue;

    // Drop pure reaction/counter numbers (e.g., "124", "1.2K", "3,5 rb")
    if (FB_UI_PURE_NUMBER_RE.test(line)) continue;

    // Drop standalone timestamps
    if (FB_UI_TIMESTAMP_LINE_RE.test(line)) continue;

    // Drop lines composed exclusively of reaction/comment/share counters (e.g., "15 comments · 3 shares")
    const withoutCounts = line
      .replace(FB_UI_COUNT_TOKEN_RE, "")
      .replace(/[·•,|/\\\s]+/g, "");
    if (!withoutCounts) continue;

    // Drop lines composed exclusively of UI action tokens (e.g., "Like · Comment · Share")
    const withoutActions = line
      .replace(FB_UI_MULTI_ACTION_TOKEN_RE, "")
      .replace(/[·•,|/\\\s]+/g, "");
    if (!withoutActions) continue;

    line = line.replace(/[ \t]{2,}/g, " ");
    keptLines.push(line);
  }

  return keptLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Detects whether cleaned post text is predominantly English, Indonesian, or ambiguous/other.
 * Ignores URLs, numbers, and emojis.
 */
export function detectPostLanguage(text: string): DetectedPostLanguage {
  const withoutUrls = text
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\bwww\.\S+/gi, " ");

  // Guard against predominantly non-Latin scripts (Arabic, CJK, Cyrillic, Thai, etc.)
  const allLetters = withoutUrls.match(/\p{L}/gu) ?? [];
  if (allLetters.length === 0) {
    return "auto";
  }
  const latinLetters = withoutUrls.match(/[a-zA-Z]/g) ?? [];
  if (latinLetters.length / allLetters.length < 0.5) {
    return "auto";
  }

  const normalized = withoutUrls
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'");

  // Extract alphabetic words only (numbers and emojis are ignored)
  const words = normalized.match(/[a-z]+(?:'[a-z]+)?/g) ?? [];
  if (words.length === 0) {
    return "auto";
  }

  let enScore = 0;
  let idScore = 0;

  for (const word of words) {
    if (EN_COMMON_WORDS.has(word)) {
      enScore += 1;
    } else if (ID_COMMON_WORDS.has(word)) {
      idScore += 1;
    }
  }

  if (enScore >= 2 && enScore >= idScore * 2 && enScore - idScore >= 2) {
    return "en";
  }
  if (idScore >= 2 && idScore >= enScore * 2 && idScore - enScore >= 2) {
    return "id";
  }

  return "auto";
}

export function buildCommentUserPrompt(
  postText: string,
  lang: DetectedPostLanguage = "auto"
): string {
  if (lang === "en") {
    return `Post:\n"""\n${postText}\n"""\n\nTARGET LANGUAGE: ENGLISH ONLY. Reply in casual everyday English following the system instructions. Do NOT write Indonesian.`;
  }
  if (lang === "id") {
    return `Post:\n"""\n${postText}\n"""\n\nTARGET LANGUAGE: INDONESIAN ONLY. Reply in casual everyday Indonesian following the system instructions.`;
  }
  return `Post:\n"""\n${postText}\n"""\n\nDetect the main language of the post above and reply in that exact language following the system instructions. Do NOT default to Indonesian if the post is written in English or another language.`;
}

async function callGeminiApi(
  config: RuntimeLlmConfig,
  postText: string,
  lang: DetectedPostLanguage = "auto"
): Promise<string> {
  const rawText = await requestGeminiRaw(
    config,
    buildCommentUserPrompt(postText, lang)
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
  postText: string,
  lang: DetectedPostLanguage = "auto"
): Promise<string> {
  const rawText = await requestOpenAiCompatibleRaw(
    config,
    buildCommentUserPrompt(postText, lang)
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
  postText: string,
  lang: DetectedPostLanguage = "auto"
): Promise<string> {
  if (config.provider === "gemini") {
    return callGeminiApi(config, postText, lang);
  }
  return callOpenAiCompatibleApi(config, postText, lang);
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
  const sanitizedPost = cleanPostTextForLlm(postText);
  if (!sanitizedPost) {
    return {
      status: "LIKE_ONLY",
      reason: "Postingan tidak memiliki teks yang cukup untuk dikomentari.",
    };
  }

  const detectedLang = detectPostLanguage(sanitizedPost);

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
    const commentText = await invokeProvider(
      runtimePrimary,
      sanitizedPost,
      detectedLang
    );
    return {
      status: "COMMENT",
      commentText,
      provider: activeRow.provider,
      model: activeRow.model,
      usedFallback: false,
      detectedLang,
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
        const commentText = await invokeProvider(
          runtimeFallback,
          sanitizedPost,
          detectedLang
        );
        return {
          status: "COMMENT",
          commentText,
          provider: fallbackRow.provider,
          model: fallbackRow.model,
          usedFallback: true,
          warning: `Provider utama gagal (${primaryMsg}); berhasil menggunakan fallback ${fallbackRow.provider}/${fallbackRow.model}.`,
          detectedLang,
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

export function cleanGeneratedReply(raw: string): string {
  let cleaned = cleanGeneratedComment(raw);
  cleaned = cleaned
    .replace(/^(?:balasan|reply|jawaban)\s*:\s*/i, "")
    .replace(/\s*#[\p{L}\p{N}_]+/gu, "")
    .replace(/!{2,}/g, "!")
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

  if (cleaned.length > 220) {
    cleaned = `${cleaned.slice(0, 217).trim()}...`;
  }

  return cleaned;
}

export function buildCommentReplyPrompts(params: {
  postCaption: string;
  commentAuthor: string;
  commentText: string;
  recentReplies: ReadonlyArray<string>;
  detectedLang: DetectedPostLanguage;
}): { systemPrompt: string; userPrompt: string } {
  const languageDirective =
    params.detectedLang === "en"
      ? "LANGUAGE LOCK: ENGLISH ONLY. Reply strictly in casual everyday English matching the commenter. Do NOT write Indonesian."
      : params.detectedLang === "id"
        ? "KUNCI BAHASA: BAHASA INDONESIA SAJA. Balas dengan bahasa Indonesia santai sehari-hari yang natural sesuai gaya pengomentar."
        : "LANGUAGE LOCK: Detect the exact language used in the commenter's comment and reply strictly in that same language. Do NOT default to Indonesian if the commenter wrote in English or another language.";

  const systemPrompt = [
    "Kamu adalah pemilik postingan Facebook pribadi yang membalas komentar teman dengan santai, akrab, dan natural lewat HP.",
    "ATURAN KETAT BALASAN:",
    "- Tulis TEPAT 1 balasan pendek yang natural: 4–14 kata saja (1 kalimat singkat).",
    '- DILARANG KERAS gaya Customer Service / bot / AI seperti: "Terima kasih atas komentarnya", "Halo kak", "Makasih sudah mampir", "Tentu saja", "Semoga membantu", "Thank you for your comment", atau sapaan formal.',
    "- DILARANG tanda seru berlebihan (hindari tanda seru, maksimal 1 jika sangat wajar), DILARANG hashtag (#), DILARANG tanda kutip pembuka/penutup, dan DILARANG awalan seperti 'Balasan:' atau 'Reply:'.",
    "- Balas langsung nyambung dengan isi komentar pengomentar dan konteks postingan; jangan mengulang pola atau kosakata dari daftar balasan terbaru sebelumnya.",
    `- ${languageDirective}`,
    "- Kembalikan HANYA teks balasan murni tanpa penjelasan tambahan.",
  ].join("\n");

  const recentSlice = params.recentReplies
    .map((r) => r.trim())
    .filter(Boolean)
    .slice(0, 5);

  const recentBlock =
    recentSlice.length > 0
      ? recentSlice.map((r, i) => `${i + 1}. ${r}`).join("\n")
      : "(Belum ada balasan terbaru)";

  const footerLock =
    params.detectedLang === "en"
      ? "TARGET LANGUAGE: ENGLISH ONLY (4-14 words, casual human reply, no quotes, no hashtags)."
      : params.detectedLang === "id"
        ? "TARGET BAHASA: BAHASA INDONESIA SAJA (4-14 kata, santai natural seperti teman, tanpa kutip, tanpa hashtag)."
        : "TARGET LANGUAGE: MATCH COMMENTER'S EXACT LANGUAGE (4-14 words, casual human reply, no quotes, no hashtags).";

  const userPrompt = [
    "1) Caption Postingan:",
    `"""`,
    params.postCaption || "(Postingan foto/status tanpa teks caption)",
    `"""`,
    "",
    `2) Komentar Target (dari ${params.commentAuthor || "Teman"}):`,
    `"""`,
    params.commentText,
    `"""`,
    "",
    "3) Balasan Terbaru Sebelumnya (maks 5 — HINDARI pengulangan gaya/frasa yang sama):",
    recentBlock,
    "",
    footerLock,
  ].join("\n");

  return { systemPrompt, userPrompt };
}

/**
 * Generates a short, natural reply (4–14 words) to a specific commenter on our post.
 * Detects target language strictly from the commenter's commentText, sends 3-layer context,
 * and supports the same fallback provider / fallback action chain as generateComment.
 */
export async function generateCommentReply(
  input: GenerateCommentReplyInput
): Promise<GenerateCommentReplyResult> {
  const cleanedComment = cleanPostTextForLlm(input.commentText || "");
  if (!cleanedComment) {
    return {
      status: "LIKE_ONLY",
      reason: "Komentar pengomentar kosong setelah dibersihkan.",
      detectedLang: "auto",
    };
  }

  // Strictly detect language from commenter's commentText, NOT from postCaption
  const detectedLang = detectPostLanguage(cleanedComment);
  const cleanedCaption = cleanPostTextForLlm(input.postCaption || "").slice(
    0,
    500
  );
  const cleanAuthor =
    (input.commentAuthor || "").replace(/\s+/g, " ").trim().slice(0, 80) ||
    "Teman";
  const recentReplies = (input.recentReplies ?? [])
    .map((item) => item.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, 5);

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
      detectedLang,
    };
  }

  const { systemPrompt, userPrompt } = buildCommentReplyPrompts({
    postCaption: cleanedCaption,
    commentAuthor: cleanAuthor,
    commentText: cleanedComment,
    recentReplies,
    detectedLang,
  });

  const callOpts = {
    maxTokens: 120,
    timeoutMs: REQUEST_TIMEOUT_MS,
  };

  try {
    const runtimePrimary: RuntimeLlmConfig = {
      ...hydrateConfigFromRow(activeRow),
      systemPrompt,
    };
    const rawReply = await invokeProviderRaw(
      runtimePrimary,
      userPrompt,
      callOpts
    );
    const replyText = cleanGeneratedReply(rawReply);
    if (!replyText) {
      throw new Error("Respons LLM balasan komentar kosong setelah dibersihkan.");
    }
    return {
      status: "REPLY",
      replyText,
      provider: activeRow.provider,
      model: activeRow.model,
      usedFallback: false,
      detectedLang,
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
          detectedLang,
        };
      }

      try {
        const runtimeFallback: RuntimeLlmConfig = {
          ...hydrateConfigFromRow(fallbackRow),
          systemPrompt,
        };
        const rawFallbackReply = await invokeProviderRaw(
          runtimeFallback,
          userPrompt,
          callOpts
        );
        const replyText = cleanGeneratedReply(rawFallbackReply);
        if (!replyText) {
          throw new Error(
            "Respons LLM fallback balasan komentar kosong setelah dibersihkan."
          );
        }
        return {
          status: "REPLY",
          replyText,
          provider: fallbackRow.provider,
          model: fallbackRow.model,
          usedFallback: true,
          warning: `Provider utama gagal (${primaryMsg}); berhasil menggunakan fallback ${fallbackRow.provider}/${fallbackRow.model}.`,
          detectedLang,
        };
      } catch (fallbackErr) {
        const fbMsg =
          fallbackErr instanceof Error
            ? fallbackErr.message
            : String(fallbackErr);
        return {
          status: "LIKE_ONLY",
          reason: `LLM utama gagal (${primaryMsg}) dan fallback juga gagal (${fbMsg}). Beralih ke Like saja.`,
          detectedLang,
        };
      }
    }

    if (activeRow.fallbackAction === "skip") {
      return {
        status: "SKIP",
        reason: `LLM utama gagal (${primaryMsg}). Menjalankan aksi fallback: skip.`,
        detectedLang,
      };
    }

    return {
      status: "LIKE_ONLY",
      reason: `LLM utama gagal (${primaryMsg}). Menjalankan aksi fallback: like_only.`,
      detectedLang,
    };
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
