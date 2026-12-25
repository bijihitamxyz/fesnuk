import { sqliteTable, integer, text, real } from "drizzle-orm/sqlite-core";

export const ACCOUNT_LANGUAGES = ["id", "en"] as const;
export type AccountLanguage = (typeof ACCOUNT_LANGUAGES)[number];

export const ACCOUNT_STATUSES = [
  "IDLE",
  "RUNNING",
  "STOPPED",
  "CHECKPOINT",
  "ERROR",
] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

export const LLM_PROVIDERS = [
  "deepseek",
  "gemini",
  "openai",
  "openrouter",
  "groq",
  "custom",
] as const;
export type LlmProvider = (typeof LLM_PROVIDERS)[number];

export const FALLBACK_ACTIONS = [
  "use_fallback_provider",
  "like_only",
  "skip",
] as const;
export type FallbackAction = (typeof FALLBACK_ACTIONS)[number];

export const INTERACTION_ACTIONS = [
  "LIKE",
  "LIKE_AND_COMMENT",
  "SKIPPED",
] as const;
export type InteractionAction = (typeof INTERACTION_ACTIONS)[number];

export const LOG_LEVELS = ["INFO", "WARN", "ERROR", "CHECKPOINT"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export const AUTO_POST_IMAGE_PROVIDERS = [
  "pollinations",
  "openai",
  "custom",
] as const;
export type AutoPostImageProvider = (typeof AUTO_POST_IMAGE_PROVIDERS)[number];

export const AUTO_POST_CAPTION_STYLES = [
  "santai_warga",
  "celetukan_singkat",
  "nanya_rekomendasi",
] as const;
export type AutoPostCaptionStyle = (typeof AUTO_POST_CAPTION_STYLES)[number];

export const AUTO_POST_IMAGE_STYLES = [
  "hp_candid",
  "suasana_lokal",
  "kuliner_closeup",
] as const;
export type AutoPostImageStyle = (typeof AUTO_POST_IMAGE_STYLES)[number];

export interface AutoPostCategory {
  id: string;
  label: string;
  keywords: string;
  enabled: boolean;
}

export const DEFAULT_AUTO_POST_CATEGORIES: ReadonlyArray<AutoPostCategory> = [
  {
    id: "kuliner",
    label: "Kuliner & Jajanan",
    keywords: "kuliner jajanan warung makan bakso seblak kopi",
    enabled: true,
  },
  {
    id: "hiburan",
    label: "Pasar Malam & Hiburan",
    keywords: "pasar malam orsel hiburan organ tunggal acara",
    enabled: true,
  },
  {
    id: "info_warga",
    label: "Info Warga & Cuaca",
    keywords: "info warga jalan hujan macet suasana",
    enabled: true,
  },
  {
    id: "wisata",
    label: "Wisata & Nongkrong",
    keywords: "wisata nongkrong pantai tempat santai",
    enabled: false,
  },
  {
    id: "umkm",
    label: "UMKM & Pasar",
    keywords: "pasar jualan murah promo lokal",
    enabled: false,
  },
];

export const DEFAULT_AUTO_POST_CATEGORIES_JSON = JSON.stringify(
  DEFAULT_AUTO_POST_CATEGORIES
);

export const AUTO_POST_STATUSES = ["POSTED", "FAILED"] as const;
export type AutoPostStatus = (typeof AUTO_POST_STATUSES)[number];

export const AUTO_REPLY_SOURCES = [
  "autopost_only",
  "autopost_and_profile",
] as const;
export type AutoReplySource = (typeof AUTO_REPLY_SOURCES)[number];

export const REPLIED_COMMENT_LANGS = ["en", "id", "auto"] as const;
export type RepliedCommentLang = (typeof REPLIED_COMMENT_LANGS)[number];

export const REPLIED_COMMENT_STATUSES = [
  "QUEUED",
  "REPLIED",
  "LIKED_ONLY",
  "SKIPPED",
  "FAILED",
] as const;
export type RepliedCommentStatus = (typeof REPLIED_COMMENT_STATUSES)[number];

export const accounts = sqliteTable("accounts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull().default("Akun Facebook Personal"),
  cookiesEncrypted: text("cookies_encrypted"),
  proxyUrl: text("proxy_url"),
  fbLanguage: text("fb_language", { enum: ACCOUNT_LANGUAGES })
    .notNull()
    .default("id"),
  status: text("status", { enum: ACCOUNT_STATUSES })
    .notNull()
    .default("STOPPED"),
  lastError: text("last_error"),
  updatedAt: text("updated_at").notNull(),
});

export const settings = sqliteTable("settings", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  isEnabled: integer("is_enabled", { mode: "boolean" })
    .notNull()
    .default(false),
  maxLikesPerDay: integer("max_likes_per_day").notNull().default(25),
  maxCommentsPerDay: integer("max_comments_per_day").notNull().default(8),
  commentProbability: integer("comment_probability").notNull().default(30),
  activeStartHour: integer("active_start_hour").notNull().default(7),
  activeEndHour: integer("active_end_hour").notNull().default(22),
  minDelaySec: integer("min_delay_sec").notNull().default(25),
  maxDelaySec: integer("max_delay_sec").notNull().default(75),
  burstLikesMin: integer("burst_likes_min").notNull().default(2),
  burstLikesMax: integer("burst_likes_max").notNull().default(5),
  burstCommentsMin: integer("burst_comments_min").notNull().default(1),
  burstCommentsMax: integer("burst_comments_max").notNull().default(2),
  actionDelayMinSec: integer("action_delay_min_sec").notNull().default(10),
  actionDelayMaxSec: integer("action_delay_max_sec").notNull().default(25),
  cooldownMinMinutes: integer("cooldown_min_minutes").notNull().default(3),
  cooldownMaxMinutes: integer("cooldown_max_minutes").notNull().default(8),
  nextRunAt: text("next_run_at"),
  blacklistKeywords: text("blacklist_keywords")
    .notNull()
    .default(
      JSON.stringify([
        "berita duka",
        "innalillahi",
        "turut berduka",
        "meninggal dunia",
        "rip",
        "open bo",
        "slot gacor",
        "judi",
        "pinjol",
        "politik",
        "kampanye",
      ])
    ),
  telegramBotToken: text("telegram_bot_token"),
  telegramChatId: text("telegram_chat_id"),
  autoPostEnabled: integer("auto_post_enabled", { mode: "boolean" })
    .notNull()
    .default(false),
  autoPostLocation: text("auto_post_location")
    .notNull()
    .default("Pusakanagara, Subang"),
  autoPostCategories: text("auto_post_categories")
    .notNull()
    .default(DEFAULT_AUTO_POST_CATEGORIES_JSON),
  autoPostCaptionStyle: text("auto_post_caption_style", {
    enum: AUTO_POST_CAPTION_STYLES,
  })
    .notNull()
    .default("santai_warga"),
  autoPostImageStyle: text("auto_post_image_style", {
    enum: AUTO_POST_IMAGE_STYLES,
  })
    .notNull()
    .default("hp_candid"),
  autoPostGroupUrls: text("auto_post_group_urls"),
  autoPostCooldownMinHours: integer("auto_post_cooldown_min_hours")
    .notNull()
    .default(3),
  autoPostCooldownMaxHours: integer("auto_post_cooldown_max_hours")
    .notNull()
    .default(5),
  autoPostImageProvider: text("auto_post_image_provider", {
    enum: AUTO_POST_IMAGE_PROVIDERS,
  })
    .notNull()
    .default("pollinations"),
  autoPostImageApiKey: text("auto_post_image_api_key"),
  autoPostImageBaseUrl: text("auto_post_image_base_url"),
  autoPostImageModel: text("auto_post_image_model")
    .notNull()
    .default("gpt-image-1"),
  autoPostNextRunAt: integer("auto_post_next_run_at"),
  autoPostTriggerNow: integer("auto_post_trigger_now", { mode: "boolean" })
    .notNull()
    .default(false),
  skipSponsored: integer("skip_sponsored", { mode: "boolean" })
    .notNull()
    .default(true),
  skipGroups: integer("skip_groups", { mode: "boolean" })
    .notNull()
    .default(false),
  skipPages: integer("skip_pages", { mode: "boolean" })
    .notNull()
    .default(false),
  autoReplyEnabled: integer("auto_reply_enabled", { mode: "boolean" })
    .notNull()
    .default(false),
  autoReplySource: text("auto_reply_source", { enum: AUTO_REPLY_SOURCES })
    .notNull()
    .default("autopost_only"),
  autoReplyMaxPostAgeHours: integer("auto_reply_max_post_age_hours")
    .notNull()
    .default(48),
  autoReplyPollMinMinutes: integer("auto_reply_poll_min_minutes")
    .notNull()
    .default(15),
  autoReplyPollMaxMinutes: integer("auto_reply_poll_max_minutes")
    .notNull()
    .default(35),
  autoReplyDelayMinMinutes: integer("auto_reply_delay_min_minutes")
    .notNull()
    .default(3),
  autoReplyDelayMaxMinutes: integer("auto_reply_delay_max_minutes")
    .notNull()
    .default(18),
  autoReplyMaxPerHour: integer("auto_reply_max_per_hour")
    .notNull()
    .default(12),
  autoReplyMaxPerDay: integer("auto_reply_max_per_day")
    .notNull()
    .default(40),
  autoReplyLikeOnlyChance: integer("auto_reply_like_only_chance")
    .notNull()
    .default(20),
  autoReplyActiveStartHour: integer("auto_reply_active_start_hour")
    .notNull()
    .default(7),
  autoReplyActiveEndHour: integer("auto_reply_active_end_hour")
    .notNull()
    .default(23),
});

export const llmConfigs = sqliteTable("llm_configs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  provider: text("provider", { enum: LLM_PROVIDERS })
    .notNull()
    .default("deepseek"),
  model: text("model").notNull().default("deepseek-chat"),
  baseUrl: text("base_url"),
  apiKeyEncrypted: text("api_key_encrypted"),
  systemPrompt: text("system_prompt")
    .notNull()
    .default(
      "Kamu adalah teman Facebook pribadi yang ramah, santai, dan natural dalam Bahasa Indonesia sehari-hari. Buat satu komentar singkat (1 kalimat, maksimal 18 kata) yang relevan dengan isi postingan teman. Jangan terdengar seperti bot atau AI, jangan gunakan hashtag, jangan gunakan tanda kutip pembuka/penutup, dan jangan berlebihan."
    ),
  temperature: real("temperature").notNull().default(0.7),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(false),
  isFallback: integer("is_fallback", { mode: "boolean" })
    .notNull()
    .default(false),
  fallbackAction: text("fallback_action", { enum: FALLBACK_ACTIONS })
    .notNull()
    .default("like_only"),
});

export const interactedPosts = sqliteTable("interacted_posts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  postUrl: text("post_url").notNull().unique(),
  postSnippet: text("post_snippet"),
  action: text("action", { enum: INTERACTION_ACTIONS }).notNull(),
  commentText: text("comment_text"),
  createdAt: text("created_at").notNull(),
});

export const activityLogs = sqliteTable("activity_logs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  level: text("level", { enum: LOG_LEVELS }).notNull().default("INFO"),
  message: text("message").notNull(),
  postUrl: text("post_url"),
  screenshotPath: text("screenshot_path"),
  createdAt: text("created_at").notNull(),
});

export const autoPostHistory = sqliteTable("auto_post_history", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  location: text("location").notNull(),
  topic: text("topic").notNull(),
  caption: text("caption").notNull(),
  imagePrompt: text("image_prompt").notNull(),
  imageFilename: text("image_filename"),
  postUrl: text("post_url"),
  status: text("status", { enum: AUTO_POST_STATUSES }).notNull(),
  errorMessage: text("error_message"),
  createdAt: text("created_at").notNull(),
});

export const repliedComments = sqliteTable("replied_comments", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  autoPostId: integer("auto_post_id"),
  postUrl: text("post_url").notNull(),
  postCaption: text("post_caption"),
  commentFingerprint: text("comment_fingerprint").notNull().unique(),
  authorName: text("author_name").notNull(),
  commentText: text("comment_text").notNull(),
  replyText: text("reply_text"),
  detectedLang: text("detected_lang", { enum: REPLIED_COMMENT_LANGS })
    .notNull()
    .default("auto"),
  status: text("status", { enum: REPLIED_COMMENT_STATUSES }).notNull(),
  scheduledReplyAt: text("scheduled_reply_at"),
  repliedAt: text("replied_at"),
  errorMessage: text("error_message"),
  createdAt: text("created_at").notNull(),
});

export type AccountRow = typeof accounts.$inferSelect;
export type NewAccountRow = typeof accounts.$inferInsert;
export type SettingsRow = typeof settings.$inferSelect;
export type LlmConfigRow = typeof llmConfigs.$inferSelect;
export type InteractedPostRow = typeof interactedPosts.$inferSelect;
export type ActivityLogRow = typeof activityLogs.$inferSelect;
export type AutoPostHistoryRow = typeof autoPostHistory.$inferSelect;
export type RepliedCommentRow = typeof repliedComments.$inferSelect;
export type NewRepliedCommentRow = typeof repliedComments.$inferInsert;
