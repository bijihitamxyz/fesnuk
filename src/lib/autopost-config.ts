import {
  AUTO_POST_CAPTION_STYLES,
  AUTO_POST_IMAGE_STYLES,
  DEFAULT_AUTO_POST_CATEGORIES,
  type AutoPostCaptionStyle,
  type AutoPostCategory,
  type AutoPostImageStyle,
} from "@/db/schema";

const DEFAULT_CATEGORY_ID_SET = new Set<string>(
  DEFAULT_AUTO_POST_CATEGORIES.map((item) => item.id)
);

export const AUTO_POST_CAPTION_STYLE_OPTIONS: ReadonlyArray<{
  value: AutoPostCaptionStyle;
  label: string;
}> = [
  { value: "santai_warga", label: "Obrolan Warga Santai" },
  { value: "celetukan_singkat", label: "Celetukan Singkat" },
  { value: "nanya_rekomendasi", label: "Nanya Rekomendasi" },
];

export const AUTO_POST_IMAGE_STYLE_OPTIONS: ReadonlyArray<{
  value: AutoPostImageStyle;
  label: string;
}> = [
  { value: "hp_candid", label: "Foto HP Candid (Natural)" },
  { value: "suasana_lokal", label: "Suasana Jalanan / Lokal" },
  { value: "kuliner_closeup", label: "Close-up Kuliner Asli" },
];

export const AUTO_POST_IMAGE_STYLE_DIRECTIVES: Record<
  AutoPostImageStyle,
  string
> = {
  hp_candid:
    "candid smartphone photo taken in everyday Indonesia, natural unpolished lighting, realistic slightly imperfect composition, authentic local atmosphere, no studio lighting, no 3D render look, no text",
  suasana_lokal:
    "authentic Indonesian street or village evening/daytime atmosphere, real local stalls, motorbikes or warm street lights in background, documentary candid photography, natural colors, no text",
  kuliner_closeup:
    "authentic close-up smartphone food photo of Indonesian street food on a simple local plate or table, natural ambient lighting, appetizing real-life look, not overly polished commercial ad, no text",
};

export function cloneDefaultAutoPostCategories(): AutoPostCategory[] {
  return DEFAULT_AUTO_POST_CATEGORIES.map((item) => ({ ...item }));
}

export function isDefaultAutoPostCategoryId(id: string): boolean {
  return DEFAULT_CATEGORY_ID_SET.has(id);
}

export function normalizeCategoryKeywords(
  rawKeywords: string | null | undefined,
  fallbackLabel: string
): string {
  const source = (rawKeywords && rawKeywords.trim()) || fallbackLabel;
  return source
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function createCustomCategoryId(
  label: string,
  existingIds: Iterable<string>
): string {
  const used = new Set<string>(existingIds);
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);

  const base = `custom_${slug || "topik"}`;
  if (!used.has(base)) return base;

  let suffix = 2;
  while (used.has(`${base}_${suffix}`)) {
    suffix += 1;
  }
  return `${base}_${suffix}`;
}

/**
 * Safely parses stored JSON categories with fallback to defaults for legacy/corrupt data.
 */
export function parseAutoPostCategories(
  raw: string | AutoPostCategory[] | null | undefined
): AutoPostCategory[] {
  if (!raw) {
    return cloneDefaultAutoPostCategories();
  }

  let parsed: unknown = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) {
      return cloneDefaultAutoPostCategories();
    }
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return cloneDefaultAutoPostCategories();
    }
  }

  if (!Array.isArray(parsed)) {
    return cloneDefaultAutoPostCategories();
  }

  const seenIds = new Set<string>();
  const normalized: AutoPostCategory[] = [];

  for (const item of parsed) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const rawId = typeof record.id === "string" ? record.id.trim() : "";
    const rawLabel =
      typeof record.label === "string" ? record.label.trim() : "";
    if (!rawId || !rawLabel) continue;
    if (seenIds.has(rawId)) continue;

    seenIds.add(rawId);
    const rawKeywords =
      typeof record.keywords === "string" ? record.keywords.trim() : "";
    normalized.push({
      id: rawId.slice(0, 64),
      label: rawLabel.slice(0, 60),
      keywords: normalizeCategoryKeywords(rawKeywords, rawLabel).slice(0, 200),
      enabled: Boolean(record.enabled),
    });
  }

  if (normalized.length === 0) {
    return cloneDefaultAutoPostCategories();
  }

  return normalized;
}

export function normalizeAutoPostCaptionStyle(
  raw: unknown
): AutoPostCaptionStyle {
  if (
    typeof raw === "string" &&
    (AUTO_POST_CAPTION_STYLES as readonly string[]).includes(raw)
  ) {
    return raw as AutoPostCaptionStyle;
  }
  return "santai_warga";
}

export function normalizeAutoPostImageStyle(raw: unknown): AutoPostImageStyle {
  if (
    typeof raw === "string" &&
    (AUTO_POST_IMAGE_STYLES as readonly string[]).includes(raw)
  ) {
    return raw as AutoPostImageStyle;
  }
  return "hp_candid";
}
