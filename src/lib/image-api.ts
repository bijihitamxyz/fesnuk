import type { AutoPostImageProvider } from "@/db/schema";

export const DEFAULT_OPENAI_IMAGE_BASE_URL = "https://api.openai.com/v1";
export const DEFAULT_AUTO_POST_IMAGE_MODEL = "gpt-image-1";

export const IMAGE_MODEL_PRIORITY_KEYWORDS = [
  "image",
  "flux",
  "dall-e",
  "dalle",
  "imagen",
  "ideogram",
  "recraft",
  "seedream",
  "midjourney",
  "stable-diffusion",
] as const;

export interface NormalizedImageApiUrls {
  baseUrl: string;
  modelsUrl: string;
  generationsUrl: string;
}

export interface SortedModelEntry {
  id: string;
  isImageModel: boolean;
}

export function isPromptTemplateUrl(rawUrl: string | null | undefined): boolean {
  return Boolean(rawUrl && rawUrl.includes("{prompt}"));
}

/**
 * Normalizes OpenAI / Custom OpenAI-compatible image endpoint URLs so both
 * `<base>/models` and `<base>/images/generations` resolve consistently.
 *
 * Examples:
 * - `https://api.inferway.ai/v1` -> base `https://api.inferway.ai/v1`
 * - `https://api.inferway.ai/v1/` -> base `https://api.inferway.ai/v1`
 * - `https://api.inferway.ai/v1/images/generations` -> base `https://api.inferway.ai/v1`
 * - `https://api.inferway.ai/v1/models` -> base `https://api.inferway.ai/v1`
 */
export function normalizeImageApiUrls(
  provider: Exclude<AutoPostImageProvider, "pollinations">,
  endpointUrl?: string | null
): NormalizedImageApiUrls {
  if (provider === "openai") {
    return {
      baseUrl: DEFAULT_OPENAI_IMAGE_BASE_URL,
      modelsUrl: `${DEFAULT_OPENAI_IMAGE_BASE_URL}/models`,
      generationsUrl: `${DEFAULT_OPENAI_IMAGE_BASE_URL}/images/generations`,
    };
  }

  const raw = endpointUrl?.trim();
  if (!raw) {
    throw new Error("URL Endpoint gambar kustom wajib diisi.");
  }

  if (isPromptTemplateUrl(raw)) {
    throw new Error(
      "URL bertipe template {prompt} bukan endpoint OpenAI-compatible."
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(
      "Format URL endpoint tidak valid. Contoh: https://api.inferway.ai/v1"
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("URL endpoint harus diawali http:// atau https://.");
  }

  let pathname = parsed.pathname.replace(/\/+$/, "");
  if (/\/images\/generations$/i.test(pathname)) {
    pathname = pathname.replace(/\/images\/generations$/i, "");
  } else if (/\/models$/i.test(pathname)) {
    pathname = pathname.replace(/\/models$/i, "");
  }
  pathname = pathname.replace(/\/+$/, "");

  const baseUrl = `${parsed.origin}${pathname}`;
  return {
    baseUrl,
    modelsUrl: `${baseUrl}/models`,
    generationsUrl: `${baseUrl}/images/generations`,
  };
}

export function isPrioritizedImageModel(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  if (IMAGE_MODEL_PRIORITY_KEYWORDS.some((kw) => lower.includes(kw))) {
    return true;
  }
  // Match `sd`, `sdxl`, `sd3`, `sd-3.5`, `stabilityai/sdxl-turbo`, etc.
  return /(?:^|[^a-z0-9])sd(?:$|[^a-z]|xl|turbo|\d)/i.test(lower);
}

export function sortImageModels(rawIds: Iterable<string>): {
  models: string[];
  imageModels: string[];
  otherModels: string[];
  entries: SortedModelEntry[];
} {
  const uniqueSet = new Set<string>();
  for (const item of rawIds) {
    const trimmed = item.trim();
    if (trimmed) {
      uniqueSet.add(trimmed);
    }
  }

  const imageModels: string[] = [];
  const otherModels: string[] = [];

  for (const id of uniqueSet) {
    if (isPrioritizedImageModel(id)) {
      imageModels.push(id);
    } else {
      otherModels.push(id);
    }
  }

  const compareAlpha = (a: string, b: string) =>
    a.localeCompare(b, "en", { sensitivity: "base" });

  imageModels.sort(compareAlpha);
  otherModels.sort(compareAlpha);

  const models = [...imageModels, ...otherModels];
  const entries: SortedModelEntry[] = [
    ...imageModels.map((id) => ({ id, isImageModel: true })),
    ...otherModels.map((id) => ({ id, isImageModel: false })),
  ];

  return { models, imageModels, otherModels, entries };
}

export function extractModelIdsFromPayload(payload: unknown): string[] {
  const collect = (arr: unknown[]): string[] => {
    const ids: string[] = [];
    for (const item of arr) {
      if (typeof item === "string") {
        if (item.trim()) ids.push(item.trim());
      } else if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        const candidate =
          typeof rec.id === "string"
            ? rec.id
            : typeof rec.name === "string"
              ? rec.name
              : typeof rec.model === "string"
                ? rec.model
                : null;
        if (candidate && candidate.trim()) {
          ids.push(candidate.trim());
        }
      }
    }
    return ids;
  };

  if (Array.isArray(payload)) {
    return collect(payload);
  }

  if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    if (Array.isArray(obj.data)) {
      return collect(obj.data);
    }
    if (Array.isArray(obj.models)) {
      return collect(obj.models);
    }
  }

  return [];
}

export function extractRemoteApiError(
  status: number,
  statusText: string,
  rawBody: string
): string {
  const trimmed = rawBody.trim();
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (
        parsed.error &&
        typeof parsed.error === "object" &&
        typeof (parsed.error as Record<string, unknown>).message === "string"
      ) {
        const msg = ((parsed.error as Record<string, unknown>).message as string).trim();
        if (msg) return `HTTP ${status}: ${msg}`;
      }
      if (typeof parsed.error === "string" && parsed.error.trim()) {
        return `HTTP ${status}: ${parsed.error.trim()}`;
      }
      if (typeof parsed.message === "string" && parsed.message.trim()) {
        return `HTTP ${status}: ${parsed.message.trim()}`;
      }
      if (typeof parsed.detail === "string" && parsed.detail.trim()) {
        return `HTTP ${status}: ${parsed.detail.trim()}`;
      }
    } catch {
      // Plain text error response
    }
    return `HTTP ${status}: ${trimmed.slice(0, 260)}`;
  }

  return `HTTP ${status}${statusText ? ` (${statusText})` : ""}`;
}

export function formatFetchFailure(err: unknown, timeoutSeconds: number): string {
  if (err instanceof Error) {
    if (err.name === "TimeoutError" || err.name === "AbortError") {
      return `Timeout setelah ${timeoutSeconds} detik saat menghubungi endpoint.`;
    }
    return err.message;
  }
  return "Gagal menghubungi endpoint API.";
}
