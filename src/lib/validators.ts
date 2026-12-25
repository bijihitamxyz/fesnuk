import { z } from "zod";
import {
  ACCOUNT_LANGUAGES,
  AUTO_POST_CAPTION_STYLES,
  AUTO_POST_IMAGE_PROVIDERS,
  AUTO_POST_IMAGE_STYLES,
  AUTO_REPLY_SOURCES,
  FALLBACK_ACTIONS,
  LLM_PROVIDERS,
  LOG_LEVELS,
} from "@/db/schema";
import { normalizeCategoryKeywords } from "@/lib/autopost-config";

export const loginSchema = z.object({
  password: z.string().min(1, "Password wajib diisi."),
});

export const workerControlSchema = z.object({
  action: z.enum(["start", "stop"]),
});

export const accountUpdateSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Nama profil akun wajib diisi.")
    .max(100, "Nama profil maksimal 100 karakter.")
    .default("Akun Facebook Personal"),
  cookiesJson: z.string().optional().default(""),
  clearCookies: z.boolean().optional().default(false),
  proxyUrl: z
    .string()
    .trim()
    .optional()
    .nullable()
    .transform((val) => (val ? val : null))
    .refine(
      (val) => {
        if (!val) return true;
        try {
          const parsed = new URL(val);
          return ["http:", "https:", "socks5:", "socks4:"].includes(
            parsed.protocol
          );
        } catch {
          return false;
        }
      },
      {
        message:
          "Format Proxy URL tidak valid. Gunakan contoh: http://user:pass@host:port atau socks5://host:port",
      }
    ),
  fbLanguage: z.enum(ACCOUNT_LANGUAGES),
});

export const rulesUpdateSchema = z
  .object({
    maxLikesPerDay: z.coerce
      .number()
      .int()
      .min(0, "Minimal 0 like per hari.")
      .max(500, "Maksimal 500 like per hari.")
      .optional(),
    maxCommentsPerDay: z.coerce
      .number()
      .int()
      .min(0, "Minimal 0 komentar per hari.")
      .max(200, "Maksimal 200 komentar per hari.")
      .optional(),
    commentProbability: z.coerce
      .number()
      .int()
      .min(0, "Persentase minimal 0%.")
      .max(100, "Persentase maksimal 100%."),
    activeStartHour: z.coerce
      .number()
      .int()
      .min(0, "Jam mulai minimal 0.")
      .max(23, "Jam mulai maksimal 23.")
      .optional(),
    activeEndHour: z.coerce
      .number()
      .int()
      .min(0, "Jam selesai minimal 0.")
      .max(23, "Jam selesai maksimal 23.")
      .optional(),
    minDelaySec: z.coerce
      .number()
      .int()
      .min(0, "Jeda minimum tidak boleh negatif.")
      .max(3600, "Jeda minimum maksimal 3600 detik.")
      .optional(),
    maxDelaySec: z.coerce
      .number()
      .int()
      .min(0, "Jeda maksimum tidak boleh negatif.")
      .max(7200, "Jeda maksimum maksimal 7200 detik.")
      .optional(),
    burstLikesMin: z.coerce
      .number()
      .int("Like per gelombang (Min) harus bilangan bulat.")
      .min(0, "Like per gelombang (Min) tidak boleh negatif.")
      .max(500, "Like per gelombang (Min) maksimal 500."),
    burstLikesMax: z.coerce
      .number()
      .int("Like per gelombang (Max) harus bilangan bulat.")
      .min(0, "Like per gelombang (Max) tidak boleh negatif.")
      .max(500, "Like per gelombang (Max) maksimal 500."),
    burstCommentsMin: z.coerce
      .number()
      .int("Komentar per gelombang (Min) harus bilangan bulat.")
      .min(0, "Komentar per gelombang (Min) tidak boleh negatif.")
      .max(200, "Komentar per gelombang (Min) maksimal 200."),
    burstCommentsMax: z.coerce
      .number()
      .int("Komentar per gelombang (Max) harus bilangan bulat.")
      .min(0, "Komentar per gelombang (Max) tidak boleh negatif.")
      .max(200, "Komentar per gelombang (Max) maksimal 200."),
    actionDelayMinSec: z.coerce
      .number()
      .int("Jeda antar-aksi (Min) harus bilangan bulat.")
      .min(0, "Jeda antar-aksi (Min) tidak boleh negatif.")
      .max(3600, "Jeda antar-aksi (Min) maksimal 3600 detik."),
    actionDelayMaxSec: z.coerce
      .number()
      .int("Jeda antar-aksi (Max) harus bilangan bulat.")
      .min(0, "Jeda antar-aksi (Max) tidak boleh negatif.")
      .max(7200, "Jeda antar-aksi (Max) maksimal 7200 detik."),
    cooldownMinMinutes: z.coerce
      .number()
      .int("Istirahat antar-gelombang (Min) harus bilangan bulat.")
      .min(0, "Istirahat antar-gelombang (Min) tidak boleh negatif.")
      .max(1440, "Istirahat antar-gelombang (Min) maksimal 1440 menit."),
    cooldownMaxMinutes: z.coerce
      .number()
      .int("Istirahat antar-gelombang (Max) harus bilangan bulat.")
      .min(0, "Istirahat antar-gelombang (Max) tidak boleh negatif.")
      .max(1440, "Istirahat antar-gelombang (Max) maksimal 1440 menit."),
    blacklistKeywords: z
      .array(z.string().trim().min(1))
      .max(300, "Maksimal 300 kata kunci blacklist."),
    skipSponsored: z
      .union([z.boolean(), z.literal(0), z.literal(1)])
      .transform((v) => Boolean(v))
      .optional(),
    skipGroups: z
      .union([z.boolean(), z.literal(0), z.literal(1)])
      .transform((v) => Boolean(v))
      .optional(),
    skipPages: z
      .union([z.boolean(), z.literal(0), z.literal(1)])
      .transform((v) => Boolean(v))
      .optional(),
    telegramBotToken: z
      .string()
      .trim()
      .optional()
      .nullable()
      .transform((v) => (v ? v : null)),
    clearTelegramBotToken: z.boolean().optional().default(false),
    telegramChatId: z
      .string()
      .trim()
      .optional()
      .nullable()
      .transform((v) => (v ? v : null)),
  })
  .superRefine((data, ctx) => {
    if (
      data.minDelaySec !== undefined &&
      data.maxDelaySec !== undefined &&
      data.maxDelaySec < data.minDelaySec
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Jeda maksimum harus lebih besar atau sama dengan jeda minimum.",
        path: ["maxDelaySec"],
      });
    }
    if (data.burstLikesMax < data.burstLikesMin) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Like per gelombang (Max) harus lebih besar atau sama dengan Min.",
        path: ["burstLikesMax"],
      });
    }
    if (data.burstCommentsMax < data.burstCommentsMin) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Komentar per gelombang (Max) harus lebih besar atau sama dengan Min.",
        path: ["burstCommentsMax"],
      });
    }
    if (data.actionDelayMaxSec < data.actionDelayMinSec) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Jeda antar-aksi maksimum harus lebih besar atau sama dengan minimum.",
        path: ["actionDelayMaxSec"],
      });
    }
    if (data.cooldownMaxMinutes < data.cooldownMinMinutes) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Istirahat antar-gelombang maksimum harus lebih besar atau sama dengan minimum.",
        path: ["cooldownMaxMinutes"],
      });
    }
  });

const singleLlmProviderItemSchema = z.object({
  id: z.number().int().positive().optional(),
  provider: z.enum(LLM_PROVIDERS),
  model: z.string().trim().min(1, "Nama model wajib diisi.").max(140),
  baseUrl: z
    .string()
    .trim()
    .optional()
    .nullable()
    .transform((v) => (v ? v : null))
    .refine(
      (val) => {
        if (!val) return true;
        try {
          const u = new URL(val);
          return u.protocol === "http:" || u.protocol === "https:";
        } catch {
          return false;
        }
      },
      { message: "Base URL harus diawali http:// atau https://" }
    ),
  apiKey: z.string().optional().nullable(),
  clearApiKey: z.boolean().optional().default(false),
  systemPrompt: z
    .string()
    .trim()
    .min(10, "System prompt minimal 10 karakter.")
    .max(4000, "System prompt maksimal 4000 karakter."),
  temperature: z.coerce.number().min(0).max(2),
});

export const llmSettingsSaveSchema = z.object({
  primary: singleLlmProviderItemSchema.extend({
    fallbackAction: z.enum(FALLBACK_ACTIONS),
  }),
  fallback: singleLlmProviderItemSchema.optional(),
});

export const llmTestConnectionSchema = z.object({
  configId: z.number().int().positive().optional(),
  role: z.enum(["primary", "fallback"]).optional().default("primary"),
  provider: z.enum(LLM_PROVIDERS),
  model: z.string().trim().min(1, "Nama model wajib diisi.").max(140),
  baseUrl: z
    .string()
    .trim()
    .optional()
    .nullable()
    .transform((v) => (v ? v : null)),
  apiKey: z.string().optional().nullable(),
  systemPrompt: z
    .string()
    .trim()
    .min(5, "System prompt wajib diisi.")
    .max(4000),
  temperature: z.coerce.number().min(0).max(2).default(0.7),
});

export const logsQuerySchema = z.object({
  level: z.enum(["ALL", ...LOG_LEVELS]).default("ALL"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const loginSessionStartSchema = z.object({
  proxyUrl: z
    .string()
    .trim()
    .optional()
    .nullable()
    .transform((val) => (val ? val : null))
    .refine(
      (val) => {
        if (!val) return true;
        try {
          const parsed = new URL(val);
          return ["http:", "https:", "socks5:", "socks4:"].includes(
            parsed.protocol
          );
        } catch {
          return false;
        }
      },
      {
        message:
          "Format Proxy URL tidak valid. Gunakan contoh: http://user:pass@host:port atau socks5://host:port",
      }
    ),
  fbLanguage: z
    .preprocess(
      (val) => (typeof val === "string" ? val.trim().toLowerCase() : val),
      z.enum(ACCOUNT_LANGUAGES)
    )
    .optional(),
});

const rawLoginActionUnion = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("click"),
    xRatio: z.coerce.number().min(0).max(1),
    yRatio: z.coerce.number().min(0).max(1),
  }),
  z.object({
    type: z.literal("type"),
    text: z
      .string()
      .min(1, "Teks ketikan tidak boleh kosong.")
      .max(500, "Teks ketikan maksimal 500 karakter."),
  }),
  z.object({
    type: z.literal("key"),
    key: z.enum(["Enter", "Backspace", "Tab", "Escape"]),
  }),
  z.object({
    type: z.literal("scroll"),
    deltaY: z.coerce.number().min(-2500).max(2500),
  }),
  z.object({
    type: z.literal("reload"),
  }),
  z.object({
    type: z.literal("force_save"),
  }),
]);

export const loginSessionActionSchema = z.preprocess((raw) => {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (!obj.type && typeof obj.action === "string") {
      return { ...obj, type: obj.action };
    }
  }
  return raw;
}, rawLoginActionUnion);

export type LoginSessionActionInput = z.infer<typeof rawLoginActionUnion>;

export const autoPostCategoryItemSchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(1, "ID kategori tidak boleh kosong.")
      .max(64, "ID kategori maksimal 64 karakter."),
    label: z
      .string()
      .trim()
      .min(1, "Nama kategori wajib diisi.")
      .max(60, "Nama kategori maksimal 60 karakter."),
    keywords: z
      .string()
      .trim()
      .max(200, "Kata kunci kategori maksimal 200 karakter.")
      .optional()
      .default(""),
    enabled: z.boolean(),
  })
  .transform((item) => ({
    id: item.id,
    label: item.label,
    keywords: normalizeCategoryKeywords(item.keywords, item.label).slice(
      0,
      200
    ),
    enabled: item.enabled,
  }));

const autoReplySettingsShape = {
  autoReplyEnabled: z.boolean(),
  autoReplySource: z.enum(AUTO_REPLY_SOURCES),
  autoReplyMaxPostAgeHours: z.coerce
    .number()
    .int("Batas umur postingan harus bilangan bulat (jam).")
    .min(1, "Batas umur postingan minimal 1 jam.")
    .max(336, "Batas umur postingan maksimal 336 jam."),
  autoReplyPollMinMinutes: z.coerce
    .number()
    .int("Interval polling minimum harus bilangan bulat (menit).")
    .min(1, "Interval polling minimum minimal 1 menit.")
    .max(720, "Interval polling minimum maksimal 720 menit."),
  autoReplyPollMaxMinutes: z.coerce
    .number()
    .int("Interval polling maksimum harus bilangan bulat (menit).")
    .min(1, "Interval polling maksimum minimal 1 menit.")
    .max(1440, "Interval polling maksimum maksimal 1440 menit."),
  autoReplyDelayMinMinutes: z.coerce
    .number()
    .int("Tunda balas minimum harus bilangan bulat (menit).")
    .min(0, "Tunda balas minimum tidak boleh negatif.")
    .max(360, "Tunda balas minimum maksimal 360 menit."),
  autoReplyDelayMaxMinutes: z.coerce
    .number()
    .int("Tunda balas maksimum harus bilangan bulat (menit).")
    .min(0, "Tunda balas maksimum tidak boleh negatif.")
    .max(720, "Tunda balas maksimum maksimal 720 menit."),
  autoReplyMaxPerHour: z.coerce
    .number()
    .int("Kuota per jam harus bilangan bulat.")
    .min(1, "Kuota per jam minimal 1.")
    .max(100, "Kuota per jam maksimal 100."),
  autoReplyMaxPerDay: z.coerce
    .number()
    .int("Kuota harian harus bilangan bulat.")
    .min(1, "Kuota harian minimal 1.")
    .max(500, "Kuota harian maksimal 500."),
  autoReplyLikeOnlyChance: z.coerce
    .number()
    .int("Peluang Like-only harus bilangan bulat (%).")
    .min(0, "Peluang Like-only minimal 0%.")
    .max(100, "Peluang Like-only maksimal 100%."),
  autoReplyActiveStartHour: z.coerce
    .number()
    .int("Jam mulai aktif WIB harus bilangan bulat (0–23).")
    .min(0, "Jam mulai aktif minimal 0.")
    .max(23, "Jam mulai aktif maksimal 23."),
  autoReplyActiveEndHour: z.coerce
    .number()
    .int("Jam selesai aktif WIB harus bilangan bulat (0–23).")
    .min(0, "Jam selesai aktif minimal 0.")
    .max(23, "Jam selesai aktif maksimal 23."),
};

function refineAutoReplyCrossFields(
  data: Partial<{
    autoReplyPollMinMinutes: number;
    autoReplyPollMaxMinutes: number;
    autoReplyDelayMinMinutes: number;
    autoReplyDelayMaxMinutes: number;
    autoReplyMaxPerHour: number;
    autoReplyMaxPerDay: number;
  }>,
  ctx: z.RefinementCtx
) {
  if (
    data.autoReplyPollMinMinutes !== undefined &&
    data.autoReplyPollMaxMinutes !== undefined &&
    data.autoReplyPollMaxMinutes < data.autoReplyPollMinMinutes
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        "Interval polling maksimum harus lebih besar atau sama dengan minimum.",
      path: ["autoReplyPollMaxMinutes"],
    });
  }
  if (
    data.autoReplyDelayMinMinutes !== undefined &&
    data.autoReplyDelayMaxMinutes !== undefined &&
    data.autoReplyDelayMaxMinutes < data.autoReplyDelayMinMinutes
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        "Tunda balas maksimum harus lebih besar atau sama dengan minimum.",
      path: ["autoReplyDelayMaxMinutes"],
    });
  }
  if (
    data.autoReplyMaxPerHour !== undefined &&
    data.autoReplyMaxPerDay !== undefined &&
    data.autoReplyMaxPerDay < data.autoReplyMaxPerHour
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        "Kuota harian harus lebih besar atau sama dengan kuota per jam.",
      path: ["autoReplyMaxPerDay"],
    });
  }
}

export const autoReplySettingsUpdateSchema = z
  .object(autoReplySettingsShape)
  .superRefine(refineAutoReplyCrossFields);

export const autoReplySettingsPartialSchema = z
  .object(autoReplySettingsShape)
  .partial()
  .superRefine(refineAutoReplyCrossFields);

export const autoPostSettingsUpdateSchema = z
  .object({
    autoPostEnabled: z.boolean(),
    autoPostLocation: z
      .string()
      .trim()
      .min(2, "Lokasi target minimal 2 karakter.")
      .max(160, "Lokasi target maksimal 160 karakter."),
    autoPostCategories: z
      .preprocess((val) => {
        if (typeof val === "string") {
          const trimmed = val.trim();
          if (!trimmed) return undefined;
          try {
            return JSON.parse(trimmed);
          } catch {
            return val;
          }
        }
        return val;
      }, z.array(autoPostCategoryItemSchema).min(1, "Minimal 1 kategori tersedia.").max(30, "Maksimal 30 kategori scrape."))
      .optional(),
    autoPostCaptionStyle: z.enum(AUTO_POST_CAPTION_STYLES).optional(),
    autoPostImageStyle: z.enum(AUTO_POST_IMAGE_STYLES).optional(),
    autoPostGroupUrls: z
      .string()
      .optional()
      .nullable()
      .transform((val) => {
        if (!val) return null;
        const lines = val
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);
        return lines.length > 0 ? lines.join("\n") : null;
      }),
    autoPostCooldownMinHours: z.coerce
      .number()
      .int("Jeda minimum harus bilangan bulat (jam).")
      .min(1, "Jeda minimum minimal 1 jam.")
      .max(48, "Jeda minimum maksimal 48 jam."),
    autoPostCooldownMaxHours: z.coerce
      .number()
      .int("Jeda maksimum harus bilangan bulat (jam).")
      .min(1, "Jeda maksimum minimal 1 jam.")
      .max(72, "Jeda maksimum maksimal 72 jam."),
    autoPostImageProvider: z.enum(AUTO_POST_IMAGE_PROVIDERS),
    autoPostImageApiKey: z.string().optional().nullable(),
    clearImageApiKey: z.boolean().optional().default(false),
    autoPostImageBaseUrl: z
      .string()
      .trim()
      .optional()
      .nullable()
      .transform((val) => (val ? val : null))
      .refine(
        (val) => {
          if (!val) return true;
          try {
            const u = new URL(val);
            return u.protocol === "http:" || u.protocol === "https:";
          } catch {
            return false;
          }
        },
        { message: "URL endpoint gambar kustom harus diawali http:// atau https://." }
      ),
    autoPostImageModel: z
      .string()
      .trim()
      .max(160, "Nama model generator foto maksimal 160 karakter.")
      .optional()
      .nullable()
      .transform((val) => (val && val.length > 0 ? val : "gpt-image-1")),
    autoReplyEnabled: autoReplySettingsShape.autoReplyEnabled.optional(),
    autoReplySource: autoReplySettingsShape.autoReplySource.optional(),
    autoReplyMaxPostAgeHours:
      autoReplySettingsShape.autoReplyMaxPostAgeHours.optional(),
    autoReplyPollMinMinutes:
      autoReplySettingsShape.autoReplyPollMinMinutes.optional(),
    autoReplyPollMaxMinutes:
      autoReplySettingsShape.autoReplyPollMaxMinutes.optional(),
    autoReplyDelayMinMinutes:
      autoReplySettingsShape.autoReplyDelayMinMinutes.optional(),
    autoReplyDelayMaxMinutes:
      autoReplySettingsShape.autoReplyDelayMaxMinutes.optional(),
    autoReplyMaxPerHour: autoReplySettingsShape.autoReplyMaxPerHour.optional(),
    autoReplyMaxPerDay: autoReplySettingsShape.autoReplyMaxPerDay.optional(),
    autoReplyLikeOnlyChance:
      autoReplySettingsShape.autoReplyLikeOnlyChance.optional(),
    autoReplyActiveStartHour:
      autoReplySettingsShape.autoReplyActiveStartHour.optional(),
    autoReplyActiveEndHour:
      autoReplySettingsShape.autoReplyActiveEndHour.optional(),
  })
  .superRefine((data, ctx) => {
    if (data.autoPostCooldownMaxHours < data.autoPostCooldownMinHours) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Jeda maksimum harus lebih besar atau sama dengan jeda minimum.",
        path: ["autoPostCooldownMaxHours"],
      });
    }

    refineAutoReplyCrossFields(data, ctx);

    if (data.autoPostGroupUrls) {
      const lines = data.autoPostGroupUrls.split("\n");
      if (lines.length > 15) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Maksimal 15 URL grup lokal.",
          path: ["autoPostGroupUrls"],
        });
      }
      for (const line of lines) {
        try {
          const parsed = new URL(line);
          if (
            (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
            !parsed.hostname.toLowerCase().includes("facebook.com")
          ) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `URL grup tidak valid (harus tautan facebook.com): ${line}`,
              path: ["autoPostGroupUrls"],
            });
            break;
          }
        } catch {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Format URL grup tidak valid: ${line}`,
            path: ["autoPostGroupUrls"],
          });
          break;
        }
      }
    }
  });

export const autoPostImageModelsRequestSchema = z.object({
  provider: z.enum(AUTO_POST_IMAGE_PROVIDERS),
  endpointUrl: z
    .string()
    .trim()
    .optional()
    .nullable()
    .transform((val) => (val ? val : null)),
  apiKey: z.string().optional().nullable(),
  ignoreSavedKey: z.boolean().optional().default(false),
});

export const autoPostTestImageApiRequestSchema = z.object({
  provider: z.enum(AUTO_POST_IMAGE_PROVIDERS),
  endpointUrl: z
    .string()
    .trim()
    .optional()
    .nullable()
    .transform((val) => (val ? val : null)),
  apiKey: z.string().optional().nullable(),
  model: z
    .string()
    .trim()
    .max(160, "Nama model maksimal 160 karakter.")
    .optional()
    .nullable()
    .transform((val) => (val ? val : null)),
  ignoreSavedKey: z.boolean().optional().default(false),
});
