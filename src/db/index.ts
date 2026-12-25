import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { eq } from "drizzle-orm";
import * as schema from "./schema";

const DEFAULT_SYSTEM_PROMPT =
  "Kamu adalah teman Facebook pribadi yang ramah, santai, dan natural dalam Bahasa Indonesia sehari-hari. Buat satu komentar singkat (1 kalimat, maksimal 18 kata) yang relevan dengan isi postingan teman. Jangan terdengar seperti bot atau AI, jangan gunakan hashtag, jangan gunakan tanda kutip pembuka/penutup, dan jangan berlebihan.";

const DEFAULT_BLACKLIST = JSON.stringify([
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
]);

function resolveDbPath(): string {
  const rawUrl = (process.env.DATABASE_URL || "./data/app.db").trim();
  const normalized = rawUrl.startsWith("file:") ? rawUrl.slice(5) : rawUrl;
  return path.isAbsolute(normalized)
    ? normalized
    : path.resolve(process.cwd(), normalized);
}

declare global {
  // eslint-disable-next-line no-var
  var __fesnukSqlite: Database.Database | undefined;
  // eslint-disable-next-line no-var
  var __fesnukDb: BetterSQLite3Database<typeof schema> | undefined;
  // eslint-disable-next-line no-var
  var __fesnukBootstrapped: boolean | undefined;
}

const DEFAULT_AUTO_POST_CATEGORIES_SQL = schema.DEFAULT_AUTO_POST_CATEGORIES_JSON.replace(
  /'/g,
  "''"
);

const SETTINGS_MIGRATION_COLUMNS: ReadonlyArray<{
  name: string;
  definition: string;
}> = [
  { name: "burst_likes_min", definition: "INTEGER NOT NULL DEFAULT 2" },
  { name: "burst_likes_max", definition: "INTEGER NOT NULL DEFAULT 5" },
  { name: "burst_comments_min", definition: "INTEGER NOT NULL DEFAULT 1" },
  { name: "burst_comments_max", definition: "INTEGER NOT NULL DEFAULT 2" },
  { name: "action_delay_min_sec", definition: "INTEGER NOT NULL DEFAULT 10" },
  { name: "action_delay_max_sec", definition: "INTEGER NOT NULL DEFAULT 25" },
  { name: "cooldown_min_minutes", definition: "INTEGER NOT NULL DEFAULT 3" },
  { name: "cooldown_max_minutes", definition: "INTEGER NOT NULL DEFAULT 8" },
  { name: "next_run_at", definition: "TEXT" },
  { name: "auto_post_enabled", definition: "INTEGER NOT NULL DEFAULT 0" },
  {
    name: "auto_post_location",
    definition: "TEXT NOT NULL DEFAULT 'Pusakanagara, Subang'",
  },
  {
    name: "auto_post_categories",
    definition: `TEXT NOT NULL DEFAULT '${DEFAULT_AUTO_POST_CATEGORIES_SQL}'`,
  },
  {
    name: "auto_post_caption_style",
    definition: "TEXT NOT NULL DEFAULT 'santai_warga'",
  },
  {
    name: "auto_post_image_style",
    definition: "TEXT NOT NULL DEFAULT 'hp_candid'",
  },
  { name: "auto_post_group_urls", definition: "TEXT" },
  {
    name: "auto_post_cooldown_min_hours",
    definition: "INTEGER NOT NULL DEFAULT 3",
  },
  {
    name: "auto_post_cooldown_max_hours",
    definition: "INTEGER NOT NULL DEFAULT 5",
  },
  {
    name: "auto_post_image_provider",
    definition: "TEXT NOT NULL DEFAULT 'pollinations'",
  },
  { name: "auto_post_image_api_key", definition: "TEXT" },
  { name: "auto_post_image_base_url", definition: "TEXT" },
  {
    name: "auto_post_image_model",
    definition: "TEXT NOT NULL DEFAULT 'gpt-image-1'",
  },
  { name: "auto_post_next_run_at", definition: "INTEGER" },
  { name: "auto_post_trigger_now", definition: "INTEGER NOT NULL DEFAULT 0" },
  { name: "skip_sponsored", definition: "INTEGER NOT NULL DEFAULT 1" },
  { name: "skip_groups", definition: "INTEGER NOT NULL DEFAULT 0" },
  { name: "skip_pages", definition: "INTEGER NOT NULL DEFAULT 0" },
  { name: "auto_reply_enabled", definition: "INTEGER NOT NULL DEFAULT 0" },
  {
    name: "auto_reply_source",
    definition: "TEXT NOT NULL DEFAULT 'autopost_only'",
  },
  {
    name: "auto_reply_max_post_age_hours",
    definition: "INTEGER NOT NULL DEFAULT 48",
  },
  {
    name: "auto_reply_poll_min_minutes",
    definition: "INTEGER NOT NULL DEFAULT 15",
  },
  {
    name: "auto_reply_poll_max_minutes",
    definition: "INTEGER NOT NULL DEFAULT 35",
  },
  {
    name: "auto_reply_delay_min_minutes",
    definition: "INTEGER NOT NULL DEFAULT 3",
  },
  {
    name: "auto_reply_delay_max_minutes",
    definition: "INTEGER NOT NULL DEFAULT 18",
  },
  {
    name: "auto_reply_max_per_hour",
    definition: "INTEGER NOT NULL DEFAULT 12",
  },
  {
    name: "auto_reply_max_per_day",
    definition: "INTEGER NOT NULL DEFAULT 40",
  },
  {
    name: "auto_reply_like_only_chance",
    definition: "INTEGER NOT NULL DEFAULT 20",
  },
  {
    name: "auto_reply_active_start_hour",
    definition: "INTEGER NOT NULL DEFAULT 7",
  },
  {
    name: "auto_reply_active_end_hour",
    definition: "INTEGER NOT NULL DEFAULT 23",
  },
];

const AUTO_POST_HISTORY_MIGRATION_COLUMNS: ReadonlyArray<{
  name: string;
  definition: string;
}> = [{ name: "post_url", definition: "TEXT" }];

function ensureTableColumns(
  sqlite: Database.Database,
  tableName: string,
  columns: ReadonlyArray<{ name: string; definition: string }>
): void {
  const existingCols = sqlite
    .prepare(`PRAGMA table_info(${tableName})`)
    .all() as Array<{ name: string }>;
  const existingSet = new Set(existingCols.map((col) => col.name));

  for (const col of columns) {
    if (!existingSet.has(col.name)) {
      sqlite.exec(
        `ALTER TABLE ${tableName} ADD COLUMN ${col.name} ${col.definition}`
      );
    }
  }
}

function ensureSettingsColumns(sqlite: Database.Database): void {
  ensureTableColumns(sqlite, "settings", SETTINGS_MIGRATION_COLUMNS);
}

function ensureAutoPostHistoryColumns(sqlite: Database.Database): void {
  ensureTableColumns(
    sqlite,
    "auto_post_history",
    AUTO_POST_HISTORY_MIGRATION_COLUMNS
  );
}

function bootstrapSchemaAndDefaults(sqlite: Database.Database): void {
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("busy_timeout = 5000");
  sqlite.pragma("synchronous = NORMAL");
  sqlite.pragma("foreign_keys = ON");

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      name TEXT NOT NULL DEFAULT 'Akun Facebook Personal',
      cookies_encrypted TEXT,
      proxy_url TEXT,
      fb_language TEXT NOT NULL DEFAULT 'id',
      status TEXT NOT NULL DEFAULT 'STOPPED',
      last_error TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      is_enabled INTEGER NOT NULL DEFAULT 0,
      max_likes_per_day INTEGER NOT NULL DEFAULT 25,
      max_comments_per_day INTEGER NOT NULL DEFAULT 8,
      comment_probability INTEGER NOT NULL DEFAULT 30,
      active_start_hour INTEGER NOT NULL DEFAULT 7,
      active_end_hour INTEGER NOT NULL DEFAULT 22,
      min_delay_sec INTEGER NOT NULL DEFAULT 25,
      max_delay_sec INTEGER NOT NULL DEFAULT 75,
      burst_likes_min INTEGER NOT NULL DEFAULT 2,
      burst_likes_max INTEGER NOT NULL DEFAULT 5,
      burst_comments_min INTEGER NOT NULL DEFAULT 1,
      burst_comments_max INTEGER NOT NULL DEFAULT 2,
      action_delay_min_sec INTEGER NOT NULL DEFAULT 10,
      action_delay_max_sec INTEGER NOT NULL DEFAULT 25,
      cooldown_min_minutes INTEGER NOT NULL DEFAULT 3,
      cooldown_max_minutes INTEGER NOT NULL DEFAULT 8,
      next_run_at TEXT,
      blacklist_keywords TEXT NOT NULL DEFAULT '[]',
      telegram_bot_token TEXT,
      telegram_chat_id TEXT,
      auto_post_enabled INTEGER NOT NULL DEFAULT 0,
      auto_post_location TEXT NOT NULL DEFAULT 'Pusakanagara, Subang',
      auto_post_categories TEXT NOT NULL DEFAULT '${DEFAULT_AUTO_POST_CATEGORIES_SQL}',
      auto_post_caption_style TEXT NOT NULL DEFAULT 'santai_warga',
      auto_post_image_style TEXT NOT NULL DEFAULT 'hp_candid',
      auto_post_group_urls TEXT,
      auto_post_cooldown_min_hours INTEGER NOT NULL DEFAULT 3,
      auto_post_cooldown_max_hours INTEGER NOT NULL DEFAULT 5,
      auto_post_image_provider TEXT NOT NULL DEFAULT 'pollinations',
      auto_post_image_api_key TEXT,
      auto_post_image_base_url TEXT,
      auto_post_image_model TEXT NOT NULL DEFAULT 'gpt-image-1',
      auto_post_next_run_at INTEGER,
      auto_post_trigger_now INTEGER NOT NULL DEFAULT 0,
      skip_sponsored INTEGER NOT NULL DEFAULT 1,
      skip_groups INTEGER NOT NULL DEFAULT 0,
      skip_pages INTEGER NOT NULL DEFAULT 0,
      auto_reply_enabled INTEGER NOT NULL DEFAULT 0,
      auto_reply_source TEXT NOT NULL DEFAULT 'autopost_only',
      auto_reply_max_post_age_hours INTEGER NOT NULL DEFAULT 48,
      auto_reply_poll_min_minutes INTEGER NOT NULL DEFAULT 15,
      auto_reply_poll_max_minutes INTEGER NOT NULL DEFAULT 35,
      auto_reply_delay_min_minutes INTEGER NOT NULL DEFAULT 3,
      auto_reply_delay_max_minutes INTEGER NOT NULL DEFAULT 18,
      auto_reply_max_per_hour INTEGER NOT NULL DEFAULT 12,
      auto_reply_max_per_day INTEGER NOT NULL DEFAULT 40,
      auto_reply_like_only_chance INTEGER NOT NULL DEFAULT 20,
      auto_reply_active_start_hour INTEGER NOT NULL DEFAULT 7,
      auto_reply_active_end_hour INTEGER NOT NULL DEFAULT 23
    );

    CREATE TABLE IF NOT EXISTS llm_configs (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'deepseek',
      model TEXT NOT NULL DEFAULT 'deepseek-chat',
      base_url TEXT,
      api_key_encrypted TEXT,
      system_prompt TEXT NOT NULL,
      temperature REAL NOT NULL DEFAULT 0.7,
      is_active INTEGER NOT NULL DEFAULT 0,
      is_fallback INTEGER NOT NULL DEFAULT 0,
      fallback_action TEXT NOT NULL DEFAULT 'like_only'
    );

    CREATE TABLE IF NOT EXISTS interacted_posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      post_url TEXT NOT NULL UNIQUE,
      post_snippet TEXT,
      action TEXT NOT NULL,
      comment_text TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_interacted_posts_created_at
      ON interacted_posts(created_at);

    CREATE TABLE IF NOT EXISTS activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      level TEXT NOT NULL DEFAULT 'INFO',
      message TEXT NOT NULL,
      post_url TEXT,
      screenshot_path TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_activity_logs_created_at
      ON activity_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_activity_logs_level
      ON activity_logs(level);

    CREATE TABLE IF NOT EXISTS auto_post_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      location TEXT NOT NULL,
      topic TEXT NOT NULL,
      caption TEXT NOT NULL,
      image_prompt TEXT NOT NULL,
      image_filename TEXT,
      post_url TEXT,
      status TEXT NOT NULL,
      error_message TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_auto_post_history_created_at
      ON auto_post_history(created_at DESC);

    CREATE TABLE IF NOT EXISTS replied_comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      auto_post_id INTEGER,
      post_url TEXT NOT NULL,
      post_caption TEXT,
      comment_fingerprint TEXT NOT NULL UNIQUE,
      author_name TEXT NOT NULL,
      comment_text TEXT NOT NULL,
      reply_text TEXT,
      detected_lang TEXT NOT NULL DEFAULT 'auto',
      status TEXT NOT NULL,
      scheduled_reply_at TEXT,
      replied_at TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_replied_comments_status_scheduled
      ON replied_comments(status, scheduled_reply_at);
    CREATE INDEX IF NOT EXISTS idx_replied_comments_replied_at
      ON replied_comments(replied_at);
    CREATE INDEX IF NOT EXISTS idx_replied_comments_post_url
      ON replied_comments(post_url);
  `);

  ensureSettingsColumns(sqlite);
  ensureAutoPostHistoryColumns(sqlite);

  const now = new Date().toISOString();

  const accountCount = sqlite
    .prepare("SELECT COUNT(*) as count FROM accounts")
    .get() as { count: number };
  if (accountCount.count === 0) {
    sqlite
      .prepare(
        `INSERT INTO accounts (name, fb_language, status, updated_at)
         VALUES (?, 'id', 'STOPPED', ?)`
      )
      .run("Akun Facebook Personal", now);
  }

  const settingsCount = sqlite
    .prepare("SELECT COUNT(*) as count FROM settings")
    .get() as { count: number };
  if (settingsCount.count === 0) {
    sqlite
      .prepare(
        `INSERT INTO settings (
          is_enabled, max_likes_per_day, max_comments_per_day,
          comment_probability, active_start_hour, active_end_hour,
          min_delay_sec, max_delay_sec,
          burst_likes_min, burst_likes_max,
          burst_comments_min, burst_comments_max,
          action_delay_min_sec, action_delay_max_sec,
          cooldown_min_minutes, cooldown_max_minutes,
          blacklist_keywords
        ) VALUES (0, 25, 8, 30, 7, 22, 25, 75, 2, 5, 1, 2, 10, 25, 3, 8, ?)`
      )
      .run(DEFAULT_BLACKLIST);
  }

  const llmCount = sqlite
    .prepare("SELECT COUNT(*) as count FROM llm_configs")
    .get() as { count: number };
  if (llmCount.count === 0) {
    sqlite
      .prepare(
        `INSERT INTO llm_configs (
          provider, model, base_url, system_prompt, temperature,
          is_active, is_fallback, fallback_action
        ) VALUES ('deepseek', 'deepseek-chat', 'https://api.deepseek.com/v1', ?, 0.7, 1, 0, 'like_only')`
      )
      .run(DEFAULT_SYSTEM_PROMPT);

    sqlite
      .prepare(
        `INSERT INTO llm_configs (
          provider, model, base_url, system_prompt, temperature,
          is_active, is_fallback, fallback_action
        ) VALUES ('gemini', 'gemini-2.0-flash', NULL, ?, 0.7, 0, 1, 'like_only')`
      )
      .run(DEFAULT_SYSTEM_PROMPT);
  }
}

export function getSqlite(): Database.Database {
  if (!globalThis.__fesnukSqlite) {
    const dbPath = resolveDbPath();
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    globalThis.__fesnukSqlite = new Database(dbPath);
  }
  if (!globalThis.__fesnukBootstrapped) {
    bootstrapSchemaAndDefaults(globalThis.__fesnukSqlite);
    globalThis.__fesnukBootstrapped = true;
  }
  return globalThis.__fesnukSqlite;
}

export function getDb(): BetterSQLite3Database<typeof schema> {
  if (!globalThis.__fesnukDb) {
    globalThis.__fesnukDb = drizzle(getSqlite(), { schema });
  }
  return globalThis.__fesnukDb;
}

export const db = new Proxy({} as BetterSQLite3Database<typeof schema>, {
  get(_target, prop, receiver) {
    const instance = getDb();
    const value = Reflect.get(instance, prop, receiver);
    return typeof value === "function" ? value.bind(instance) : value;
  },
});

export function getPrimaryAccount(): schema.AccountRow {
  const database = getDb();
  const existing = database.select().from(schema.accounts).limit(1).get();
  if (existing) return existing;

  const now = new Date().toISOString();
  database
    .insert(schema.accounts)
    .values({
      name: "Akun Facebook Personal",
      fbLanguage: "id",
      status: "STOPPED",
      updatedAt: now,
    })
    .run();
  return database.select().from(schema.accounts).limit(1).get()!;
}

export function getAppSettings(): schema.SettingsRow {
  const database = getDb();
  const existing = database.select().from(schema.settings).limit(1).get();
  if (existing) return existing;

  database
    .insert(schema.settings)
    .values({
      isEnabled: false,
      maxLikesPerDay: 25,
      maxCommentsPerDay: 8,
      commentProbability: 30,
      activeStartHour: 7,
      activeEndHour: 22,
      minDelaySec: 25,
      maxDelaySec: 75,
      burstLikesMin: 2,
      burstLikesMax: 5,
      burstCommentsMin: 1,
      burstCommentsMax: 2,
      actionDelayMinSec: 10,
      actionDelayMaxSec: 25,
      cooldownMinMinutes: 3,
      cooldownMaxMinutes: 8,
      nextRunAt: null,
      blacklistKeywords: DEFAULT_BLACKLIST,
      autoPostEnabled: false,
      autoPostLocation: "Pusakanagara, Subang",
      autoPostCategories: schema.DEFAULT_AUTO_POST_CATEGORIES_JSON,
      autoPostCaptionStyle: "santai_warga",
      autoPostImageStyle: "hp_candid",
      autoPostGroupUrls: null,
      autoPostCooldownMinHours: 3,
      autoPostCooldownMaxHours: 5,
      autoPostImageProvider: "pollinations",
      autoPostImageApiKey: null,
      autoPostImageBaseUrl: null,
      autoPostImageModel: "gpt-image-1",
      autoPostNextRunAt: null,
      autoPostTriggerNow: false,
      skipSponsored: true,
      skipGroups: false,
      skipPages: false,
      autoReplyEnabled: false,
      autoReplySource: "autopost_only",
      autoReplyMaxPostAgeHours: 48,
      autoReplyPollMinMinutes: 15,
      autoReplyPollMaxMinutes: 35,
      autoReplyDelayMinMinutes: 3,
      autoReplyDelayMaxMinutes: 18,
      autoReplyMaxPerHour: 12,
      autoReplyMaxPerDay: 40,
      autoReplyLikeOnlyChance: 20,
      autoReplyActiveStartHour: 7,
      autoReplyActiveEndHour: 23,
    })
    .run();
  return database.select().from(schema.settings).limit(1).get()!;
}

export function appendActivityLog(params: {
  level?: schema.LogLevel;
  message: string;
  postUrl?: string | null;
  screenshotPath?: string | null;
}): schema.ActivityLogRow {
  const database = getDb();
  const createdAt = new Date().toISOString();
  const result = database
    .insert(schema.activityLogs)
    .values({
      level: params.level ?? "INFO",
      message: params.message,
      postUrl: params.postUrl ?? null,
      screenshotPath: params.screenshotPath ?? null,
      createdAt,
    })
    .run();

  return database
    .select()
    .from(schema.activityLogs)
    .where(eq(schema.activityLogs.id, Number(result.lastInsertRowid)))
    .get()!;
}
