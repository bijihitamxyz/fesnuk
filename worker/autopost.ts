import fs from "node:fs";
import path from "node:path";
import type { Page } from "playwright";
import { and, desc, eq, gte } from "drizzle-orm";
import { z } from "zod";
import { appendActivityLog, getDb } from "@/db";
import {
  autoPostHistory,
  settings,
  type AccountLanguage,
  type AutoPostImageProvider,
  type SettingsRow,
} from "@/db/schema";
import { decryptSecret } from "@/lib/crypto";
import { generateStructuredLlmText } from "@/lib/llm";
import {
  captureWorkerScreenshot,
  publishFacebookPhotoPost,
  randomInt,
  scrapeFacebookSearchOrGroupPosts,
  sleep,
  type ScrapedFacebookCandidate,
} from "./facebook";

const AUTOPOST_IMAGES_DIR = path.resolve(
  process.cwd(),
  "data",
  "autopost-images"
);
const MIN_VALID_IMAGE_BYTES = 10 * 1024; // > 10 KB
const MAX_LOCAL_GROUPS_PER_WAVE = 4;
const TARGET_CANDIDATE_COUNT = 15;
const HISTORY_DEDUPE_DAYS = 7;

export interface AutoPostLlmPayload {
  topic: string;
  caption: string;
  imagePrompt: string;
}

export interface AutoPostWaveResult {
  ok: boolean;
  checkpointDetected: boolean;
  status: "POSTED" | "FAILED";
  topic: string;
  imageFilename: string | null;
  errorMessage: string | null;
  nextRunAtMs: number | null;
  cooldownMinutes: number | null;
}

const autoPostLlmPayloadSchema = z.object({
  topic: z.string().trim().min(3).max(200),
  caption: z.string().trim().min(10).max(1200),
  imagePrompt: z.string().trim().min(10).max(900),
});

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCharCode(code) : "";
    })
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Pure parser for Google News RSS XML items.
 */
export function parseGoogleNewsRssItems(
  xml: string,
  limit = 10
): ScrapedFacebookCandidate[] {
  const results: ScrapedFacebookCandidate[] = [];
  const seen = new Set<string>();
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;

  while ((match = itemRe.exec(xml)) !== null && results.length < limit) {
    const block = match[1];
    const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(block);
    const sourceMatch = /<source\b[^>]*>([\s\S]*?)<\/source>/i.exec(block);
    const pubDateMatch = /<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i.exec(block);

    const title = titleMatch ? decodeXmlEntities(titleMatch[1]) : "";
    if (!title || title.length < 10) continue;

    const key = title.toLowerCase().slice(0, 80);
    if (seen.has(key)) continue;
    seen.add(key);

    const sourceName = sourceMatch ? decodeXmlEntities(sourceMatch[1]) : "";
    const pubDate = pubDateMatch ? decodeXmlEntities(pubDateMatch[1]) : "";
    const hintParts = [sourceName, pubDate].filter(Boolean);

    results.push({
      source: "Google News RSS",
      text: title,
      engagementHint: hintParts.length > 0 ? hintParts.join(" · ") : null,
    });
  }

  return results;
}

/**
 * Parses newline-separated local Facebook group URLs.
 */
export function parseLocalGroupUrls(
  rawText: string | null | undefined,
  maxGroups = MAX_LOCAL_GROUPS_PER_WAVE
): string[] {
  if (!rawText) return [];
  const seen = new Set<string>();
  const urls: string[] = [];

  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        parsed.hostname.toLowerCase().includes("facebook.com")
      ) {
        const normalized = parsed.toString();
        if (!seen.has(normalized)) {
          seen.add(normalized);
          urls.push(normalized);
          if (urls.length >= maxGroups) break;
        }
      }
    } catch {
      // Ignore malformed lines gracefully
    }
  }

  return urls;
}

/**
 * Pure parser & sanitizer for the LLM JSON response.
 */
export function parseAutoPostLlmJson(rawText: string): AutoPostLlmPayload {
  let cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .trim();

  // Strip markdown code fences if present
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenceMatch && fenceMatch[1]) {
    cleaned = fenceMatch[1].trim();
  }

  // Extract first JSON object boundaries
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    throw new Error("Respons LLM tidak mengandung objek JSON yang valid.");
  }

  const jsonSlice = cleaned.slice(firstBrace, lastBrace + 1);
  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(jsonSlice);
  } catch (err) {
    throw new Error(
      `Gagal mem-parsing JSON dari LLM: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  const validated = autoPostLlmPayloadSchema.safeParse(parsedRaw);
  if (!validated.success) {
    throw new Error(
      `Struktur JSON LLM tidak lengkap: ${validated.error.issues[0]?.message || "field tidak valid"}`
    );
  }

  // Clean wrapping quotes and strip excessive hashtags from caption
  let caption = validated.data.caption
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
    .replace(/(?:\s*#[a-zA-Z0-9_]+){2,}$/g, "")
    .trim();

  if (caption.length < 10) {
    caption = validated.data.caption.trim();
  }

  return {
    topic: validated.data.topic.replace(/\s+/g, " ").trim(),
    caption,
    imagePrompt: validated.data.imagePrompt.replace(/\s+/g, " ").trim(),
  };
}

/**
 * Inspects binary magic bytes to verify a downloaded buffer is a genuine image.
 */
export function detectImageExtension(
  buffer: Buffer
): ".jpg" | ".png" | ".webp" | null {
  if (buffer.byteLength < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return ".jpg";
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return ".png";
  }

  // WebP: "RIFF" .... "WEBP"
  if (
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return ".webp";
  }

  return null;
}

/**
 * Computes the next random Auto-Post wave timestamp in milliseconds.
 */
export function computeAutoPostNextRunAtMs(
  minHours: number,
  maxHours: number,
  nowMs = Date.now(),
  rollInt: (min: number, max: number) => number = randomInt
): { nextRunAtMs: number; cooldownMinutes: number } {
  const safeMinHours = Math.max(1, Math.floor(minHours));
  const safeMaxHours = Math.max(safeMinHours, Math.floor(maxHours));
  const cooldownMinutes = rollInt(safeMinHours * 60, safeMaxHours * 60);
  return {
    nextRunAtMs: nowMs + cooldownMinutes * 60_000,
    cooldownMinutes,
  };
}

async function fetchGoogleNewsCandidates(
  location: string,
  limit = 10
): Promise<ScrapedFacebookCandidate[]> {
  const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(location)}&hl=id&gl=ID&ceid=ID:id`;
  const response = await fetch(rssUrl, {
    method: "GET",
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
      Accept: "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
    },
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    throw new Error(`Google News RSS HTTP ${response.status}`);
  }

  const xml = await response.text();
  return parseGoogleNewsRssItems(xml, limit);
}

async function downloadImageFromUrl(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = 60_000
): Promise<Buffer> {
  const response = await fetch(url, {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(
      `Unduh gambar gagal (HTTP ${response.status}): ${errText.slice(0, 160) || response.statusText}`
    );
  }

  const arrayBuffer = await response.arrayBuffer();
  return Buffer.from(arrayBuffer);
}

async function generateImageViaOpenAiCompatible(params: {
  endpoint: string;
  apiKey: string | null;
  imagePrompt: string;
  model: string;
}): Promise<Buffer> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (params.apiKey) {
    headers.Authorization = `Bearer ${params.apiKey}`;
  }

  const response = await fetch(params.endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: params.model,
      prompt: params.imagePrompt,
      n: 1,
      size: "1024x1024",
      response_format: "b64_json",
    }),
    signal: AbortSignal.timeout(65_000),
  });

  if (!response.ok) {
    const errBody = await response.text().catch(() => "");
    throw new Error(
      `Image API HTTP ${response.status}: ${errBody.slice(0, 220) || response.statusText}`
    );
  }

  const data = (await response.json()) as {
    data?: Array<{ b64_json?: string; url?: string }>;
  };

  const first = data.data?.[0];
  if (first?.b64_json) {
    return Buffer.from(first.b64_json, "base64");
  }
  if (first?.url) {
    return downloadImageFromUrl(first.url, {}, 45_000);
  }

  throw new Error("Respons Image API tidak mengandung b64_json ataupun url gambar.");
}

async function generateAndSaveAutoPostImage(params: {
  imagePrompt: string;
  provider: AutoPostImageProvider;
  encryptedApiKey: string | null;
  customBaseUrl: string | null;
}): Promise<{ filename: string; fullPath: string; bytes: number }> {
  const decryptedKey = params.encryptedApiKey
    ? decryptSecret(params.encryptedApiKey)
    : null;

  let buffer: Buffer;

  if (params.provider === "openai") {
    if (!decryptedKey) {
      throw new Error("API Key OpenAI untuk generator foto belum diisi.");
    }
    buffer = await generateImageViaOpenAiCompatible({
      endpoint: "https://api.openai.com/v1/images/generations",
      apiKey: decryptedKey,
      imagePrompt: params.imagePrompt,
      model: "dall-e-3",
    });
  } else if (params.provider === "custom") {
    const baseUrl = params.customBaseUrl?.trim();
    if (!baseUrl) {
      throw new Error("Endpoint URL gambar kustom (BYOK) belum diisi.");
    }

    if (baseUrl.includes("{prompt}")) {
      const targetUrl = baseUrl.replace(
        /\{prompt\}/g,
        encodeURIComponent(params.imagePrompt)
      );
      const headers: Record<string, string> = {};
      if (decryptedKey) {
        headers.Authorization = `Bearer ${decryptedKey}`;
      }
      buffer = await downloadImageFromUrl(targetUrl, headers, 65_000);
    } else {
      const normalized = baseUrl.replace(/\/+$/, "");
      const endpoint = normalized.endsWith("/images/generations")
        ? normalized
        : `${normalized}/images/generations`;
      buffer = await generateImageViaOpenAiCompatible({
        endpoint,
        apiKey: decryptedKey,
        imagePrompt: params.imagePrompt,
        model: "dall-e-3",
      });
    }
  } else {
    // Default: Pollinations.ai (Gratis)
    const pollinationsUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(params.imagePrompt)}?width=1024&height=1024&nologo=true`;
    let lastErr: unknown = null;
    let downloaded: Buffer | null = null;

    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        downloaded = await downloadImageFromUrl(
          pollinationsUrl,
          {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
            Accept: "image/jpeg,image/png,image/webp,image/*;q=0.9,*/*;q=0.8",
          },
          60_000
        );
        break;
      } catch (err) {
        lastErr = err;
        if (attempt < 2) {
          await sleep(2500);
        }
      }
    }

    if (!downloaded) {
      throw lastErr instanceof Error
        ? lastErr
        : new Error("Gagal mengunduh gambar dari Pollinations.ai.");
    }
    buffer = downloaded;
  }

  const detectedExt = detectImageExtension(buffer);
  if (!detectedExt) {
    throw new Error(
      `File yang diunduh bukan gambar valid (ukuran ${buffer.byteLength} byte, header tidak dikenali).`
    );
  }

  if (buffer.byteLength <= MIN_VALID_IMAGE_BYTES) {
    throw new Error(
      `Ukuran gambar terlalu kecil (${buffer.byteLength} byte <= 10 KB), dianggap rusak/tidak valid.`
    );
  }

  fs.mkdirSync(AUTOPOST_IMAGES_DIR, { recursive: true });
  const filename = `${Date.now()}${detectedExt}`;
  const fullPath = path.join(AUTOPOST_IMAGES_DIR, filename);
  fs.writeFileSync(fullPath, buffer);

  return {
    filename,
    fullPath,
    bytes: buffer.byteLength,
  };
}

function getRecentPostedTopics(days = HISTORY_DEDUPE_DAYS): string[] {
  const db = getDb();
  const sinceIso = new Date(
    Date.now() - days * 24 * 60 * 60 * 1000
  ).toISOString();

  const rows = db
    .select({ topic: autoPostHistory.topic })
    .from(autoPostHistory)
    .where(
      and(
        eq(autoPostHistory.status, "POSTED"),
        gte(autoPostHistory.createdAt, sinceIso)
      )
    )
    .orderBy(desc(autoPostHistory.id))
    .limit(50)
    .all();

  return rows
    .map((r) => r.topic.trim())
    .filter(Boolean);
}

function recordAutoPostHistory(entry: {
  location: string;
  topic: string;
  caption: string;
  imagePrompt: string;
  imageFilename: string | null;
  status: "POSTED" | "FAILED";
  errorMessage: string | null;
}): void {
  const db = getDb();
  db.insert(autoPostHistory)
    .values({
      location: entry.location,
      topic: entry.topic,
      caption: entry.caption,
      imagePrompt: entry.imagePrompt,
      imageFilename: entry.imageFilename,
      status: entry.status,
      errorMessage: entry.errorMessage,
      createdAt: new Date().toISOString(),
    })
    .run();
}

function setAutoPostNextRunAtInDb(
  settingsId: number,
  nextRunAtMs: number | null
): void {
  const db = getDb();
  db.update(settings)
    .set({ autoPostNextRunAt: nextRunAtMs })
    .where(eq(settings.id, settingsId))
    .run();
}

function buildAutoPostSystemPrompt(): string {
  return [
    "Kamu adalah kurator konten lokal & penulis status Facebook untuk warga daerah Indonesia.",
    "Tugasmu: dari daftar kandidat info/postingan lokal terbaru, pilih SATU (1) topik yang paling ramai, relevan bagi warga lokal, segar, dan AMAN.",
    "ATURAN KEAMANAN KETAT — TOLAK KERAS topik yang berkaitan dengan:",
    "- berita duka, meninggal dunia, kecelakaan fatal/korban jiwa, bunuh diri, atau kekerasan berat;",
    "- SARA, ujaran kebencian, atau penghinaan kelompok;",
    "- hoaks, rumor tanpa dasar, penipuan, judi online, pinjol;",
    "- politik provokatif, kampanye partisan, atau konflik sensitif.",
    "ATURAN ANTI-DUPLIKASI:",
    "- JANGAN pilih topik yang sama atau terlalu mirip dengan daftar topik yang sudah pernah diposting dalam 7 hari terakhir.",
    "ATURAN PENULISAN CAPTION:",
    "- Bahasa Indonesia santai khas warga lokal yang hangat, akrab, dan natural (bukan bahasa formal berita, bukan gaya kaku AI).",
    "- Panjang 1 sampai 3 kalimat singkat yang secara alami memancing warga sekitar ikut berkomentar atau berbagi pengalaman.",
    "- Tanpa hashtag berlebihan (lebih baik tanpa hashtag sama sekali) dan tanpa tanda kutip pembuka/penutup.",
    "ATURAN IMAGE PROMPT:",
    "- Tulis dalam Bahasa Inggris, deskripsi visual bergaya foto candid suasana lokal Indonesia atau ilustrasi editorial realistis yang sangat cocok dengan topik.",
    "- Sertakan pencahayaan alami dan detail lingkungan Indonesia, serta tegaskan tanpa teks, tanpa huruf, tanpa watermark (no text, no words, no watermark).",
    'FORMAT OUTPUT WAJIB: kembalikan HANYA JSON murni valid tanpa markdown fence dan tanpa teks tambahan:',
    '{"topic":"Ringkasan topik singkat (maks 10 kata)","caption":"Caption natural 1-3 kalimat","imagePrompt":"Detailed realistic English visual prompt without any text"}',
  ].join("\n");
}

function buildAutoPostUserPrompt(params: {
  location: string;
  recentTopics: string[];
  candidates: ScrapedFacebookCandidate[];
}): string {
  const recentBlock =
    params.recentTopics.length > 0
      ? params.recentTopics.map((t, i) => `${i + 1}. ${t}`).join("\n")
      : "(Belum ada riwayat topik dalam 7 hari terakhir)";

  const candidateBlock = params.candidates
    .map((c, i) => {
      const hint = c.engagementHint ? ` | Interaksi/Meta: ${c.engagementHint}` : "";
      return `${i + 1}. [${c.source}${hint}] ${c.text}`;
    })
    .join("\n");

  return [
    `Lokasi Target: ${params.location}`,
    "",
    "Topik yang SUDAH diposting 7 hari terakhir (WAJIB HINDARI):",
    recentBlock,
    "",
    "Kandidat informasi & postingan terbaru:",
    candidateBlock,
    "",
    "Pilih 1 topik lokal paling menarik & aman, lalu kembalikan JSON murni sesuai format.",
  ].join("\n");
}

/**
 * Executes a full 1-post Auto-Post wave on an already-authenticated Playwright Page:
 * Scrape (FB Search + Local Groups + Google News RSS) -> Filter & LLM JSON ->
 * Generate 1 Photo (>10KB) -> Publish Photo + Caption on Facebook -> Log & Random Cooldown.
 */
export async function runAutoPostWave(params: {
  page: Page;
  appSettings: SettingsRow;
  language: AccountLanguage;
  triggerSource: string;
  onCheckpoint: (page: Page, reason: string) => Promise<void>;
}): Promise<AutoPostWaveResult> {
  const { page, appSettings, language, triggerSource, onCheckpoint } = params;
  const location = appSettings.autoPostLocation.trim() || "Pusakanagara, Subang";

  let generatedTopic = "(Belum terpilih)";
  let generatedCaption = "";
  let generatedImagePrompt = "";
  let savedImageFilename: string | null = null;

  try {
    appendActivityLog({
      level: "INFO",
      message: `Auto-Post: Memulai gelombang konten lokal untuk "${location}" (${triggerSource}).`,
    });

    // 2a. Scrape local data: Facebook Search + Optional Local Groups + Google News RSS
    const candidates: ScrapedFacebookCandidate[] = [];
    const seenKeys = new Set<string>();

    const addCandidates = (items: ScrapedFacebookCandidate[]): void => {
      for (const item of items) {
        const key = item.text.toLowerCase().slice(0, 80);
        if (!key || seenKeys.has(key)) continue;
        seenKeys.add(key);
        candidates.push(item);
        if (candidates.length >= TARGET_CANDIDATE_COUNT) break;
      }
    };

    // Start Google News RSS fetch concurrently while scraping FB search
    const rssPromise = fetchGoogleNewsCandidates(location, 10).catch((err) => {
      appendActivityLog({
        level: "WARN",
        message: `Auto-Post: Google News RSS gagal diambil (${err instanceof Error ? err.message : String(err)}), lanjut dengan hasil Facebook.`,
      });
      return [] as ScrapedFacebookCandidate[];
    });

    // Scrape Facebook Search Posts
    const fbSearchUrl = `https://www.facebook.com/search/posts?q=${encodeURIComponent(location)}`;
    try {
      const searchRes = await scrapeFacebookSearchOrGroupPosts(
        page,
        fbSearchUrl,
        "FB Pencarian",
        8
      );
      if (searchRes.checkpointDetected) {
        await onCheckpoint(
          page,
          searchRes.checkpointReason ||
            "Checkpoint terdeteksi saat scraping pencarian Facebook."
        );
        return {
          ok: false,
          checkpointDetected: true,
          status: "FAILED",
          topic: "(Checkpoint)",
          imageFilename: null,
          errorMessage: searchRes.checkpointReason || "Checkpoint terdeteksi.",
          nextRunAtMs: null,
          cooldownMinutes: null,
        };
      }
      addCandidates(searchRes.candidates);
    } catch (err) {
      appendActivityLog({
        level: "WARN",
        message: `Auto-Post: Scraping FB Search menemui kendala (${err instanceof Error ? err.message : String(err)}).`,
      });
    }

    // Scrape optional local Facebook groups
    const groupUrls = parseLocalGroupUrls(appSettings.autoPostGroupUrls);
    for (let idx = 0; idx < groupUrls.length && candidates.length < 12; idx++) {
      const groupUrl = groupUrls[idx];
      try {
        const groupRes = await scrapeFacebookSearchOrGroupPosts(
          page,
          groupUrl,
          `FB Grup #${idx + 1}`,
          6
        );
        if (groupRes.checkpointDetected) {
          await onCheckpoint(
            page,
            groupRes.checkpointReason ||
              `Checkpoint terdeteksi saat scraping grup lokal (${groupUrl}).`
          );
          return {
            ok: false,
            checkpointDetected: true,
            status: "FAILED",
            topic: "(Checkpoint)",
            imageFilename: null,
            errorMessage: groupRes.checkpointReason || "Checkpoint terdeteksi.",
            nextRunAtMs: null,
            cooldownMinutes: null,
          };
        }
        addCandidates(groupRes.candidates);
      } catch (err) {
        appendActivityLog({
          level: "WARN",
          message: `Auto-Post: Gagal membaca grup lokal ${groupUrl} (${err instanceof Error ? err.message : String(err)}).`,
        });
      }
    }

    // Merge Google News RSS candidates up to 15 total
    const rssItems = await rssPromise;
    addCandidates(rssItems);

    if (candidates.length === 0) {
      throw new Error(
        `Tidak ada kandidat teks/berita lokal yang berhasil dikumpulkan untuk "${location}" (FB Search, Grup, maupun Google News RSS kosong).`
      );
    }

    appendActivityLog({
      level: "INFO",
      message: `Auto-Post: Berhasil mengumpulkan ${candidates.length} kandidat konten lokal. Mengirim ke AI untuk kurasi topik & caption...`,
    });

    // 2b. Anti-duplicate 7 days + LLM curation & JSON generation
    const recentTopics = getRecentPostedTopics(HISTORY_DEDUPE_DAYS);
    const llmResponse = await generateStructuredLlmText({
      systemPrompt: buildAutoPostSystemPrompt(),
      userPrompt: buildAutoPostUserPrompt({
        location,
        recentTopics,
        candidates: candidates.slice(0, TARGET_CANDIDATE_COUNT),
      }),
      maxTokens: 700,
      temperature: 0.75,
      timeoutMs: 45_000,
    });

    if (llmResponse.usedFallback && llmResponse.warning) {
      appendActivityLog({
        level: "WARN",
        message: `Auto-Post LLM: ${llmResponse.warning}`,
      });
    }

    const curated = parseAutoPostLlmJson(llmResponse.text);
    generatedTopic = curated.topic;
    generatedCaption = curated.caption;
    generatedImagePrompt = curated.imagePrompt;

    appendActivityLog({
      level: "INFO",
      message: `Auto-Post: Topik terpilih "${generatedTopic}" (${llmResponse.provider}/${llmResponse.model}). Membuat 1 foto...`,
    });

    // 2c. Generate 1 photo & validate > 10 KB
    const imageResult = await generateAndSaveAutoPostImage({
      imagePrompt: generatedImagePrompt,
      provider: appSettings.autoPostImageProvider,
      encryptedApiKey: appSettings.autoPostImageApiKey,
      customBaseUrl: appSettings.autoPostImageBaseUrl,
    });
    savedImageFilename = imageResult.filename;

    appendActivityLog({
      level: "INFO",
      message: `Auto-Post: Foto tersimpan (${imageResult.filename}, ${Math.round(imageResult.bytes / 1024)} KB). Membuka beranda Facebook untuk posting...`,
    });

    // 2d. Direct publish photo + caption to Facebook
    const publishRes = await publishFacebookPhotoPost(page, {
      imagePath: imageResult.fullPath,
      caption: generatedCaption,
      language,
    });

    if (publishRes.checkpointDetected) {
      await onCheckpoint(
        page,
        publishRes.reason ||
          "Checkpoint terdeteksi saat mempublikasikan Auto-Post."
      );
      recordAutoPostHistory({
        location,
        topic: generatedTopic,
        caption: generatedCaption,
        imagePrompt: generatedImagePrompt,
        imageFilename: savedImageFilename,
        status: "FAILED",
        errorMessage: publishRes.reason || "Checkpoint terdeteksi.",
      });
      return {
        ok: false,
        checkpointDetected: true,
        status: "FAILED",
        topic: generatedTopic,
        imageFilename: savedImageFilename,
        errorMessage: publishRes.reason || "Checkpoint terdeteksi.",
        nextRunAtMs: null,
        cooldownMinutes: null,
      };
    }

    if (!publishRes.ok) {
      throw new Error(
        publishRes.reason || "Gagal mempublikasikan postingan foto ke Facebook."
      );
    }

    // 2e. Log success & schedule random cooldown (minHours..maxHours in minutes)
    recordAutoPostHistory({
      location,
      topic: generatedTopic,
      caption: generatedCaption,
      imagePrompt: generatedImagePrompt,
      imageFilename: savedImageFilename,
      status: "POSTED",
      errorMessage: null,
    });

    let nextRunAtMs: number | null = null;
    let cooldownMinutes: number | null = null;
    if (appSettings.autoPostEnabled) {
      const nextSchedule = computeAutoPostNextRunAtMs(
        appSettings.autoPostCooldownMinHours,
        appSettings.autoPostCooldownMaxHours
      );
      nextRunAtMs = nextSchedule.nextRunAtMs;
      cooldownMinutes = nextSchedule.cooldownMinutes;
      setAutoPostNextRunAtInDb(appSettings.id, nextRunAtMs);
    } else {
      setAutoPostNextRunAtInDb(appSettings.id, null);
    }

    const cooldownInfo =
      cooldownMinutes !== null
        ? ` Gelombang Auto-Post berikutnya dalam ±${cooldownMinutes} menit.`
        : " (Mode tes 1x; Auto-Post terjadwal nonaktif).";

    appendActivityLog({
      level: "INFO",
      message: `Auto-Post BERHASIL dipublikasikan: "${generatedTopic}" (${location}).${cooldownInfo}`,
    });

    return {
      ok: true,
      checkpointDetected: false,
      status: "POSTED",
      topic: generatedTopic,
      imageFilename: savedImageFilename,
      errorMessage: null,
      nextRunAtMs,
      cooldownMinutes,
    };
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    const screenshotPath = await captureWorkerScreenshot(
      page,
      "autopost-error"
    );

    recordAutoPostHistory({
      location,
      topic: generatedTopic,
      caption: generatedCaption,
      imagePrompt: generatedImagePrompt,
      imageFilename: savedImageFilename,
      status: "FAILED",
      errorMessage,
    });

    // Safe retry cooldown (30–60 minutes) when scheduled auto-post is active
    let nextRunAtMs: number | null = null;
    let cooldownMinutes: number | null = null;
    if (appSettings.autoPostEnabled) {
      cooldownMinutes = randomInt(30, 60);
      nextRunAtMs = Date.now() + cooldownMinutes * 60_000;
      setAutoPostNextRunAtInDb(appSettings.id, nextRunAtMs);
    }

    appendActivityLog({
      level: "ERROR",
      message: `Auto-Post GAGAL (${location}): ${errorMessage}${cooldownMinutes !== null ? ` | Cooldown aman ${cooldownMinutes} menit.` : ""}`,
      screenshotPath,
    });

    return {
      ok: false,
      checkpointDetected: false,
      status: "FAILED",
      topic: generatedTopic,
      imageFilename: savedImageFilename,
      errorMessage,
      nextRunAtMs,
      cooldownMinutes,
    };
  }
}
