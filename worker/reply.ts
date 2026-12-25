import crypto from "node:crypto";
import type { Locator, Page } from "playwright";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, ne, or } from "drizzle-orm";
import { appendActivityLog, getDb } from "@/db";
import {
  autoPostHistory,
  repliedComments,
  type AccountRow,
  type RepliedCommentLang,
  type RepliedCommentRow,
  type SettingsRow,
} from "@/db/schema";
import {
  cleanPostTextForLlm,
  detectPostLanguage,
  generateCommentReply,
  type DetectedPostLanguage,
} from "@/lib/llm";
import { parseBlacklistKeywords } from "@/lib/quota";
import {
  captureWorkerScreenshot,
  cleanFacebookPostUrl,
  detectCheckpointOrRestriction,
  randomInt,
  scrapeRecentOwnProfilePosts,
  sleep,
} from "./facebook";

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const MAX_AUTOPOST_TARGETS_PER_SCAN = 15;
const MAX_TOP_LEVEL_COMMENTS_PER_POST = 40;
const STAGGER_MIN_SEC = 90;
const STAGGER_MAX_SEC = 240;

export interface WibDateParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  hour: number; // 0..23
  minute: number; // 0..59
  second: number; // 0..59
}

export interface AutoReplyQuotaStatus {
  usedThisHour: number;
  usedToday: number;
  hourlyLimit: number;
  dailyLimit: number;
  canReplyNow: boolean;
}

export interface ScannedTopLevelComment {
  authorName: string;
  authorHref: string | null;
  hasAuthorBadge: boolean;
  commentId: string | null;
  rawCommentText: string;
  isTagOnly: boolean;
}

export type CommentClassificationResult =
  | { kind: "IGNORE_SELF" }
  | { kind: "IGNORE_EMPTY" }
  | { kind: "SKIP"; reason: string; cleanedText: string; detectedLang: DetectedPostLanguage }
  | { kind: "LIKED_ONLY"; reason: string; cleanedText: string; detectedLang: DetectedPostLanguage }
  | { kind: "QUEUED"; cleanedText: string; detectedLang: DetectedPostLanguage };

export interface AutoReplyScanResult {
  scannedPosts: number;
  queuedCount: number;
  likedOnlyCount: number;
  skippedCount: number;
  checkpointDetected: boolean;
  checkpointReason?: string;
}

export interface AutoReplyDispatchResult {
  processed: boolean;
  outcome:
    | "IDLE"
    | "QUOTA_REACHED"
    | "OUTSIDE_ACTIVE_HOURS"
    | "REPLIED"
    | "LIKED_ONLY"
    | "SKIPPED"
    | "FAILED"
    | "CHECKPOINT";
  commentRowId?: number;
  staggeredRemainingCount: number;
  checkpointDetected: boolean;
  checkpointReason?: string;
}

const SPAM_URL_RE =
  /(?:https?:\/\/|www\.|\b(?:bit\.ly|tinyurl\.com|t\.me|wa\.me|linktr\.ee|s\.shopee|shp\.ee|tokopedia\.link|cutt\.ly)\/\S*|\b[a-z0-9-]{2,}\.(?:com|net|org|id|co\.id|xyz|site|online|shop|store|click|top|vip)(?:\/\S*)?)/i;

const SPAM_PHONE_RE = /(?:\+62|62|08)\d[\d\s\-().]{7,14}\d/;

const BUILTIN_SPAM_PHRASES: ReadonlyArray<string> = [
  "slot gacor",
  "judi online",
  "maxwin",
  "situs gacor",
  "open bo",
  "pinjol",
  "jual followers",
  "beli followers",
  "cek bio",
  "cek profil ku",
  "cek profilku",
  "hubungi wa",
  "chat wa",
  "klik link",
  "link di bio",
  "promo judi",
  "investasi bodong",
  "kredit cepat",
  "dana cair cepat",
];

const SHORT_FRIENDLY_REACTIONS = new Set([
  "wkwk",
  "wkwkwk",
  "wkwkwkwk",
  "wk",
  "haha",
  "hahaha",
  "hehe",
  "hehehe",
  "hihi",
  "xixi",
  "lol",
  "lmao",
  "rofl",
  "mantap",
  "mantul",
  "mantab",
  "keren",
  "keren banget",
  "keren abis",
  "nice",
  "cool",
  "awesome",
  "great",
  "good",
  "jos",
  "joss",
  "gass",
  "gas",
  "gaskeun",
  "sip",
  "siap",
  "oke",
  "ok",
  "okay",
  "setuju",
  "bener",
  "betul",
  "valid",
  "asik",
  "asyik",
  "seru",
  "cakep",
  "gokil",
  "lucu",
  "kocak",
  "ngakak",
  "amen",
  "amin",
  "aamiin",
  "masyaallah",
  "alhamdulillah",
  "subhanallah",
  "top",
  "terbaik",
  "the best",
  "love it",
  "love this",
]);

function normalizeTextSimple(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeAlphaNumeric(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extracts exact calendar & clock components in WIB (UTC+7, no DST).
 */
export function getWibParts(timestampMs: number): WibDateParts {
  const shifted = new Date(timestampMs + WIB_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
  };
}

function wibPartsToUtcMs(parts: WibDateParts): number {
  return (
    Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
      0
    ) - WIB_OFFSET_MS
  );
}

/**
 * Returns the ISO timestamp corresponding to 00:00:00 WIB on the day of `nowMs`.
 */
export function getStartOfWibDayIso(nowMs: number = Date.now()): string {
  const wib = getWibParts(nowMs);
  const startUtcMs = wibPartsToUtcMs({
    year: wib.year,
    month: wib.month,
    day: wib.day,
    hour: 0,
    minute: 0,
    second: 0,
  });
  return new Date(startUtcMs).toISOString();
}

/**
 * Checks whether a UTC timestamp falls inside [startHour, endHour) WIB.
 */
export function isWithinWibActiveHours(
  timestampMs: number,
  startHour: number,
  endHour: number
): boolean {
  const safeStart = Math.max(0, Math.min(23, Math.floor(startHour)));
  const safeEnd = Math.max(0, Math.min(23, Math.floor(endHour)));
  if (safeStart === safeEnd) {
    return true;
  }
  const { hour } = getWibParts(timestampMs);
  if (safeStart < safeEnd) {
    return hour >= safeStart && hour < safeEnd;
  }
  // Overnight window (e.g., 20..05)
  return hour >= safeStart || hour < safeEnd;
}

/**
 * Shifts an out-of-hours timestamp to the next random 07:15–09:30 WIB window
 * (or activeStartHour:15 .. min(23, activeStartHour+2):30 if activeStartHour > 9).
 */
export function shiftToNextWibMorningWindow(
  afterMs: number,
  activeStartHour = 7,
  rollInt: (min: number, max: number) => number = randomInt
): number {
  const safeStart = Math.max(0, Math.min(23, Math.floor(activeStartHour)));
  const windowStartMin =
    safeStart > 9 ? safeStart * 60 + 15 : 7 * 60 + 15; // 07:15 WIB default
  const windowEndMin =
    safeStart > 9
      ? Math.min(23 * 60 + 45, (safeStart + 2) * 60 + 30)
      : 9 * 60 + 30; // 09:30 WIB default

  const wib = getWibParts(afterMs);
  const pickedMinuteOfDay = rollInt(windowStartMin, windowEndMin);
  const pickedHour = Math.floor(pickedMinuteOfDay / 60);
  const pickedMinute = pickedMinuteOfDay % 60;
  const pickedSecond = rollInt(0, 59);

  const sameDayStartMs = wibPartsToUtcMs({
    year: wib.year,
    month: wib.month,
    day: wib.day,
    hour: Math.floor(windowStartMin / 60),
    minute: windowStartMin % 60,
    second: 0,
  });

  const dayOffset = afterMs < sameDayStartMs ? 0 : 1;
  const targetDayUtc = Date.UTC(
    wib.year,
    wib.month - 1,
    wib.day + dayOffset,
    pickedHour,
    pickedMinute,
    pickedSecond,
    0
  );
  return targetDayUtc - WIB_OFFSET_MS;
}

/**
 * Computes randomized scheduledReplyAt ISO timestamp within [delayMin..delayMax] minutes,
 * automatically shifting to the next 07:15–09:30 WIB window if it falls outside WIB active hours.
 */
export function computeScheduledReplyAtIso(params: {
  nowMs?: number;
  delayMinMinutes: number;
  delayMaxMinutes: number;
  activeStartHour: number;
  activeEndHour: number;
  rollInt?: (min: number, max: number) => number;
}): string {
  const nowMs = params.nowMs ?? Date.now();
  const roll = params.rollInt ?? randomInt;
  const safeMin = Math.max(1, Math.floor(params.delayMinMinutes));
  const safeMax = Math.max(safeMin, Math.floor(params.delayMaxMinutes));
  const delaySec = roll(safeMin * 60, safeMax * 60);
  let targetMs = nowMs + delaySec * 1000;

  if (
    !isWithinWibActiveHours(
      targetMs,
      params.activeStartHour,
      params.activeEndHour
    )
  ) {
    targetMs = shiftToNextWibMorningWindow(
      targetMs,
      params.activeStartHour,
      roll
    );
  }

  return new Date(targetMs).toISOString();
}

export function computeNextReplyPollAtMs(
  minMinutes: number,
  maxMinutes: number,
  nowMs: number = Date.now(),
  rollInt: (min: number, max: number) => number = randomInt
): { nextPollAtMs: number; cooldownMinutes: number } {
  const safeMin = Math.max(2, Math.floor(minMinutes));
  const safeMax = Math.max(safeMin, Math.floor(maxMinutes));
  const cooldownMinutes = rollInt(safeMin, safeMax);
  return {
    nextPollAtMs: nowMs + cooldownMinutes * 60_000,
    cooldownMinutes,
  };
}

/**
 * Deterministic SHA-256 fingerprint for deduplicating comments:
 * hashes authorName + cleaned commentText + commentId (when present),
 * scoped by postUrl when commentId is absent so short replies on different posts don't collide.
 */
export function buildCommentFingerprint(params: {
  postUrl: string;
  authorName: string;
  commentText: string;
  commentId?: string | null;
}): string {
  const normAuthor = normalizeTextSimple(params.authorName);
  const normComment = normalizeTextSimple(
    cleanPostTextForLlm(params.commentText || "") || params.commentText || ""
  );
  const normCommentId = (params.commentId || "").trim();
  const scopeKey = normCommentId
    ? `cid:${normCommentId}`
    : `url:${(cleanFacebookPostUrl(params.postUrl) || params.postUrl).trim().toLowerCase()}`;

  return crypto
    .createHash("sha256")
    .update(`${scopeKey}|${normAuthor}|${normComment}`)
    .digest("hex");
}

/**
 * Parses Facebook relative post age labels (Indonesian & English) into approximate hours.
 * Returns null if the format is an absolute date or unrecognized.
 */
export function parseProfilePostAgeHours(
  ageLabel: string | null | undefined
): number | null {
  if (!ageLabel) return null;
  const clean = ageLabel.trim().toLowerCase();
  if (!clean) return null;

  if (/^(?:just\s+now|baru\s+saja)$/.test(clean)) return 0;
  if (/^(?:yesterday|kemarin)\b/.test(clean)) return 24;

  const numMatch = clean.match(
    /^(\d{1,3})\s*(s|sec|secs|second|seconds|dtk|detik|m|min|mins|minute|minutes|mnt|menit|h|hr|hrs|hour|hours|jam|d|day|days|hari|w|wk|wks|week|weeks|mgg|minggu|mo|mos|month|months|bln|bulan|y|yr|yrs|year|years|thn|tahun)\b/
  );
  if (!numMatch) return null;

  const value = Number(numMatch[1]);
  const unit = numMatch[2];
  if (!Number.isFinite(value)) return null;

  if (/^(?:s|sec|secs|second|seconds|dtk|detik)$/.test(unit)) return value / 3600;
  if (/^(?:m|min|mins|minute|minutes|mnt|menit)$/.test(unit)) return value / 60;
  if (/^(?:h|hr|hrs|hour|hours|jam)$/.test(unit)) return value;
  if (/^(?:d|day|days|hari)$/.test(unit)) return value * 24;
  if (/^(?:w|wk|wks|week|weeks|mgg|minggu)$/.test(unit)) return value * 24 * 7;
  if (/^(?:mo|mos|month|months|bln|bulan)$/.test(unit)) return value * 24 * 30;
  return value * 24 * 365;
}

export function isOwnComment(params: {
  authorName: string;
  authorHref?: string | null;
  hasAuthorBadge?: boolean;
  ownNames: ReadonlyArray<string>;
  ownUserId?: string | null;
}): boolean {
  if (params.hasAuthorBadge) {
    return true;
  }

  const uid = params.ownUserId?.trim();
  if (uid && params.authorHref) {
    const href = params.authorHref;
    if (
      href.includes(`id=${uid}`) ||
      href.includes(`/${uid}`) ||
      href.includes(`user/${uid}`)
    ) {
      return true;
    }
  }

  const normAuthor = normalizeTextSimple(params.authorName);
  if (!normAuthor) return false;

  for (const own of params.ownNames) {
    const normOwn = normalizeTextSimple(own);
    if (!normOwn || normOwn === "akun facebook personal") continue;
    if (normAuthor === normOwn) {
      return true;
    }
  }

  return false;
}

function isPureEmojiOrSymbols(text: string): boolean {
  const withoutLettersOrDigits = text.replace(/[\p{L}\p{N}]/gu, "");
  // Must have no letters/numbers and contain at least one emoji/pictograph or symbol
  if (withoutLettersOrDigits.length !== text.length) return false;
  return /[\p{Extended_Pictographic}\u2600-\u27BF]/u.test(text);
}

function isShortFriendlyReaction(cleanedText: string): boolean {
  if (cleanedText.includes("?")) return false;
  if (isPureEmojiOrSymbols(cleanedText)) return true;

  const stripped = normalizeAlphaNumeric(cleanedText);
  if (!stripped) return false;

  if (SHORT_FRIENDLY_REACTIONS.has(stripped)) {
    return true;
  }

  // Repeated laugh variants (wkwkwk..., hahaha..., hehehe...)
  if (/^(?:wk){2,}k*$|^(?:ha){2,}h*$|^(?:he){2,}h*$|^(?:hi){2,}h*$/.test(stripped)) {
    return true;
  }

  // 1-2 short friendly words (e.g. "mantap bang", "keren mas", "nice bro")
  const words = stripped.split(" ").filter(Boolean);
  if (words.length <= 2 && stripped.length <= 16) {
    const friendlyFillers = new Set([
      "bang",
      "bro",
      "mas",
      "mbak",
      "kak",
      "gan",
      "bos",
      "om",
      "pak",
      "bu",
      "cuy",
      "lur",
      "bray",
      "bre",
      "nih",
      "tuh",
      "dong",
      "ya",
      "yah",
      "deh",
      "bgt",
      "banget",
      "sekali",
      "pisan",
      "tenan",
      "pol",
      "abis",
      "broo",
      "man",
      "dude",
      "mate",
    ]);
    if (
      words.some((w) => SHORT_FRIENDLY_REACTIONS.has(w)) &&
      words.every((w) => SHORT_FRIENDLY_REACTIONS.has(w) || friendlyFillers.has(w))
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Pre-LLM comment classifier:
 * filters self comments, empty/tag-only, spam/links/blacklist, and decides LIKED_ONLY vs QUEUED.
 */
export function classifyScannedComment(params: {
  authorName: string;
  authorHref?: string | null;
  hasAuthorBadge?: boolean;
  rawCommentText: string;
  isTagOnly?: boolean;
  ownNames: ReadonlyArray<string>;
  ownUserId?: string | null;
  blacklistKeywords: ReadonlyArray<string>;
  likeOnlyChance: number;
  rollInt?: (min: number, max: number) => number;
}): CommentClassificationResult {
  if (
    isOwnComment({
      authorName: params.authorName,
      authorHref: params.authorHref,
      hasAuthorBadge: params.hasAuthorBadge,
      ownNames: params.ownNames,
      ownUserId: params.ownUserId,
    })
  ) {
    return { kind: "IGNORE_SELF" };
  }

  const rawTrimmed = (params.rawCommentText || "").replace(/\s+/g, " ").trim();
  if (!rawTrimmed) {
    return { kind: "IGNORE_EMPTY" };
  }

  // Keep pure-emoji comments intact because cleanPostTextForLlm strips pure punctuation only
  const cleanedRaw = cleanPostTextForLlm(rawTrimmed);
  const cleanedText = cleanedRaw || (isPureEmojiOrSymbols(rawTrimmed) ? rawTrimmed : "");

  if (!cleanedText) {
    return { kind: "IGNORE_EMPTY" };
  }

  const detectedLang = detectPostLanguage(cleanedText);

  // Tag-only comment (only @mentions or Facebook profile tags, no real message)
  if (params.isTagOnly) {
    return {
      kind: "SKIP",
      reason: "Komentar hanya berisi tag/mention tanpa teks pesan.",
      cleanedText,
      detectedLang,
    };
  }
  const withoutAtTags = cleanedText.replace(/(?:^|\s)@[\p{L}\p{N}._-]+/gu, "").trim();
  if (!withoutAtTags) {
    return {
      kind: "SKIP",
      reason: "Komentar hanya berisi @mention tanpa teks pesan.",
      cleanedText,
      detectedLang,
    };
  }

  // Spam / URL / phone / blacklist check
  if (SPAM_URL_RE.test(cleanedText)) {
    return {
      kind: "SKIP",
      reason: "Komentar mengandung tautan/link (potensi spam).",
      cleanedText,
      detectedLang,
    };
  }
  if (SPAM_PHONE_RE.test(cleanedText)) {
    return {
      kind: "SKIP",
      reason: "Komentar mengandung nomor telepon/WhatsApp (potensi spam).",
      cleanedText,
      detectedLang,
    };
  }

  const lower = cleanedText.toLowerCase();
  for (const phrase of BUILTIN_SPAM_PHRASES) {
    if (lower.includes(phrase)) {
      return {
        kind: "SKIP",
        reason: `Komentar terdeteksi spam ("${phrase}").`,
        cleanedText,
        detectedLang,
      };
    }
  }
  for (const kw of params.blacklistKeywords) {
    const cleanKw = kw.trim().toLowerCase();
    if (cleanKw && lower.includes(cleanKw)) {
      return {
        kind: "SKIP",
        reason: `Komentar mengandung kata blacklist ("${kw.trim()}").`,
        cleanedText,
        detectedLang,
      };
    }
  }

  // Friendly ultra-short reactions ("wkwk", "mantap", thumbs-up emoji) -> LIKED_ONLY without LLM
  if (isShortFriendlyReaction(cleanedText)) {
    return {
      kind: "LIKED_ONLY",
      reason: "Komentar singkat ramah/emoji, dijadwalkan Like saja tanpa AI.",
      cleanedText,
      detectedLang,
    };
  }

  // Short non-question comments -> roll autoReplyLikeOnlyChance (%)
  const words = normalizeAlphaNumeric(cleanedText).split(" ").filter(Boolean);
  const isShortComment =
    !cleanedText.includes("?") && words.length <= 5 && cleanedText.length <= 36;
  const clampedChance = Math.max(0, Math.min(100, Math.floor(params.likeOnlyChance)));
  const roll = params.rollInt ?? randomInt;

  if (isShortComment && clampedChance > 0 && roll(1, 100) <= clampedChance) {
    return {
      kind: "LIKED_ONLY",
      reason: `Komentar pendek masuk peluang like-only (${clampedChance}%).`,
      cleanedText,
      detectedLang,
    };
  }

  return {
    kind: "QUEUED",
    cleanedText,
    detectedLang,
  };
}

/**
 * Checks hourly (rolling 60 min) and daily (WIB midnight) reply quotas.
 */
export function getAutoReplyQuotaStatus(
  appSettings: Pick<
    SettingsRow,
    "autoReplyMaxPerHour" | "autoReplyMaxPerDay"
  >,
  nowMs: number = Date.now()
): AutoReplyQuotaStatus {
  const db = getDb();
  const oneHourAgoIso = new Date(nowMs - 60 * 60 * 1000).toISOString();
  const startOfDayIso = getStartOfWibDayIso(nowMs);

  const hourlyLimit = Math.max(1, Math.floor(appSettings.autoReplyMaxPerHour));
  const dailyLimit = Math.max(1, Math.floor(appSettings.autoReplyMaxPerDay));

  const todayRows = db
    .select({ repliedAt: repliedComments.repliedAt })
    .from(repliedComments)
    .where(
      and(
        inArray(repliedComments.status, ["REPLIED", "LIKED_ONLY"]),
        isNotNull(repliedComments.repliedAt),
        gte(repliedComments.repliedAt, startOfDayIso)
      )
    )
    .all();

  const usedToday = todayRows.length;
  let usedThisHour = 0;
  for (const row of todayRows) {
    if (row.repliedAt && row.repliedAt >= oneHourAgoIso) {
      usedThisHour += 1;
    }
  }

  // Also include replies from the last hour that crossed midnight WIB
  if (oneHourAgoIso < startOfDayIso) {
    const crossMidnightRows = db
      .select({ id: repliedComments.id })
      .from(repliedComments)
      .where(
        and(
          inArray(repliedComments.status, ["REPLIED", "LIKED_ONLY"]),
          isNotNull(repliedComments.repliedAt),
          gte(repliedComments.repliedAt, oneHourAgoIso),
          lte(repliedComments.repliedAt, startOfDayIso)
        )
      )
      .all();
    usedThisHour += crossMidnightRows.length;
  }

  return {
    usedThisHour,
    usedToday,
    hourlyLimit,
    dailyLimit,
    canReplyNow: usedThisHour < hourlyLimit && usedToday < dailyLimit,
  };
}

function getPendingFilter() {
  return or(
    eq(repliedComments.status, "QUEUED"),
    and(
      eq(repliedComments.status, "LIKED_ONLY"),
      isNull(repliedComments.repliedAt)
    )
  );
}

/**
 * Returns the earliest scheduledReplyAt timestamp (ms) among pending reply rows, or null.
 */
export function getNextPendingReplyTimestampMs(): number | null {
  const db = getDb();
  const nextRow = db
    .select({ scheduledReplyAt: repliedComments.scheduledReplyAt })
    .from(repliedComments)
    .where(and(getPendingFilter(), isNotNull(repliedComments.scheduledReplyAt)))
    .orderBy(asc(repliedComments.scheduledReplyAt), asc(repliedComments.id))
    .limit(1)
    .get();

  if (!nextRow?.scheduledReplyAt) return null;
  const parsed = Date.parse(nextRow.scheduledReplyAt);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * If currently outside WIB active hours, defers any already-due pending rows
 * to the next 07:15–09:30 WIB window without launching a browser.
 */
export function deferDueRepliesOutsideActiveHours(
  appSettings: Pick<
    SettingsRow,
    "autoReplyActiveStartHour" | "autoReplyActiveEndHour"
  >,
  nowMs: number = Date.now()
): number {
  if (
    isWithinWibActiveHours(
      nowMs,
      appSettings.autoReplyActiveStartHour,
      appSettings.autoReplyActiveEndHour
    )
  ) {
    return 0;
  }

  const db = getDb();
  const nowIso = new Date(nowMs).toISOString();
  const dueRows = db
    .select({ id: repliedComments.id })
    .from(repliedComments)
    .where(
      and(
        getPendingFilter(),
        isNotNull(repliedComments.scheduledReplyAt),
        lte(repliedComments.scheduledReplyAt, nowIso)
      )
    )
    .orderBy(asc(repliedComments.scheduledReplyAt), asc(repliedComments.id))
    .all();

  if (dueRows.length === 0) return 0;

  let cursorMs = shiftToNextWibMorningWindow(
    nowMs,
    appSettings.autoReplyActiveStartHour
  );

  for (let i = 0; i < dueRows.length; i++) {
    if (i > 0) {
      cursorMs += randomInt(STAGGER_MIN_SEC, STAGGER_MAX_SEC) * 1000;
    }
    db.update(repliedComments)
      .set({ scheduledReplyAt: new Date(cursorMs).toISOString() })
      .where(eq(repliedComments.id, dueRows[i].id))
      .run();
  }

  return dueRows.length;
}

/**
 * Checks if at least 1 pending reply is due right now, within WIB active hours, and within quota.
 */
export function hasDueReplyReadyNow(
  appSettings: SettingsRow,
  nowMs: number = Date.now()
): boolean {
  if (!appSettings.autoReplyEnabled) return false;
  if (
    !isWithinWibActiveHours(
      nowMs,
      appSettings.autoReplyActiveStartHour,
      appSettings.autoReplyActiveEndHour
    )
  ) {
    deferDueRepliesOutsideActiveHours(appSettings, nowMs);
    return false;
  }

  const quota = getAutoReplyQuotaStatus(appSettings, nowMs);
  if (!quota.canReplyNow) return false;

  const db = getDb();
  const nowIso = new Date(nowMs).toISOString();
  const due = db
    .select({ id: repliedComments.id })
    .from(repliedComments)
    .where(
      and(
        getPendingFilter(),
        isNotNull(repliedComments.scheduledReplyAt),
        lte(repliedComments.scheduledReplyAt, nowIso)
      )
    )
    .limit(1)
    .get();

  return Boolean(due);
}

/**
 * Staggers any remaining due pending replies by 90s–4m each so replies are never sent back-to-back.
 */
export function staggerRemainingDueReplies(
  appSettings: Pick<
    SettingsRow,
    "autoReplyActiveStartHour" | "autoReplyActiveEndHour"
  >,
  excludeId: number,
  nowMs: number = Date.now(),
  rollInt: (min: number, max: number) => number = randomInt
): number {
  const db = getDb();
  const nowIso = new Date(nowMs).toISOString();
  const remainingDue = db
    .select({ id: repliedComments.id })
    .from(repliedComments)
    .where(
      and(
        ne(repliedComments.id, excludeId),
        getPendingFilter(),
        isNotNull(repliedComments.scheduledReplyAt),
        lte(repliedComments.scheduledReplyAt, nowIso)
      )
    )
    .orderBy(asc(repliedComments.scheduledReplyAt), asc(repliedComments.id))
    .all();

  if (remainingDue.length === 0) return 0;

  let cursorMs = nowMs;
  for (const row of remainingDue) {
    cursorMs += rollInt(STAGGER_MIN_SEC, STAGGER_MAX_SEC) * 1000;
    if (
      !isWithinWibActiveHours(
        cursorMs,
        appSettings.autoReplyActiveStartHour,
        appSettings.autoReplyActiveEndHour
      )
    ) {
      cursorMs = shiftToNextWibMorningWindow(
        cursorMs,
        appSettings.autoReplyActiveStartHour,
        rollInt
      );
    }

    db.update(repliedComments)
      .set({ scheduledReplyAt: new Date(cursorMs).toISOString() })
      .where(eq(repliedComments.id, row.id))
      .run();
  }

  return remainingDue.length;
}

/**
 * Wraps transient Playwright DOM operations (re-renders, detached nodes, brief timeouts).
 */
async function withTransientDomRetry<T>(
  operation: () => Promise<T>,
  attempts = 2,
  delayMs = 500
): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient =
        /detached|not attached|execution context|target closed|stale|intercepted|timeout/i.test(
          msg
        );
      if (!isTransient || i === attempts - 1) {
        throw err;
      }
      await sleep(delayMs);
    }
  }
  throw lastError;
}

function getActivePostContainer(page: Page): Locator {
  // Photo permalinks (/photo?fbid=...) sometimes render comments inside the top-most dialog
  return page.locator('div[role="dialog"], [role="main"]').last();
}

async function openPostPermalinkAndSettle(page: Page, postUrl: string): Promise<void> {
  await page.goto(postUrl, {
    waitUntil: "domcontentloaded",
    timeout: 45_000,
  });

  try {
    await page
      .locator('[role="main"], div[role="dialog"]')
      .first()
      .waitFor({ state: "attached", timeout: 12_000 });
  } catch {
    // Let checkpoint detector inspect the page even if [role="main"] didn't appear
  }

  await sleep(randomInt(2200, 3500));
}

/**
 * Switches the Facebook comment sort filter to "Terbaru / Newest" (fallback: "Semua komentar / All comments")
 * using Playwright Locators only.
 */
async function switchCommentSortToNewestOrAll(page: Page): Promise<void> {
  try {
    const scope = getActivePostContainer(page);
    const sortButtons = scope.locator('[role="button"]');
    const count = Math.min(await sortButtons.count().catch(() => 0), 80);

    let trigger: Locator | null = null;
    let currentLabel = "";

    for (let i = 0; i < count; i++) {
      const btn = sortButtons.nth(i);
      const txt = await btn
        .innerText({ timeout: 1000 })
        .catch(() => "")
        .then((s) => s.replace(/\s+/g, " ").trim());
      if (!txt || txt.length > 40) continue;

      if (
        /^(?:most relevant|paling relevan|top comments|komentar teratas|newest|terbaru|all comments|semua komentar)$/i.test(
          txt
        )
      ) {
        trigger = btn;
        currentLabel = txt.toLowerCase();
        break;
      }
    }

    if (!trigger) return;
    if (currentLabel === "newest" || currentLabel === "terbaru") {
      return;
    }

    await withTransientDomRetry(async () => {
      await trigger!.scrollIntoViewIfNeeded({ timeout: 2500 }).catch(() => undefined);
      await sleep(randomInt(250, 500));
      await trigger!.click({ delay: randomInt(45, 110), timeout: 3500 });
    });

    await sleep(randomInt(900, 1500));

    const menuItems = page.locator(
      '[role="menuitem"], [role="menuitemradio"], [role="option"]'
    );
    const menuCount = Math.min(await menuItems.count().catch(() => 0), 25);

    let newestOption: Locator | null = null;
    let allOption: Locator | null = null;

    for (let i = 0; i < menuCount; i++) {
      const item = menuItems.nth(i);
      const visible = await item.isVisible().catch(() => false);
      if (!visible) continue;
      const text = await item
        .innerText({ timeout: 1000 })
        .catch(() => "")
        .then((s) => s.replace(/\s+/g, " ").trim().toLowerCase());
      if (!text) continue;

      if (text.startsWith("newest") || text.startsWith("terbaru")) {
        newestOption = item;
        break;
      }
      if (
        !allOption &&
        (text.startsWith("all comments") || text.startsWith("semua komentar"))
      ) {
        allOption = item;
      }
    }

    const chosen = newestOption ?? allOption;
    if (chosen) {
      await withTransientDomRetry(async () => {
        await chosen.click({ delay: randomInt(45, 110), timeout: 3500 });
      });
      await sleep(randomInt(1500, 2500));
    } else {
      await page.keyboard.press("Escape").catch(() => undefined);
    }
  } catch {
    // Some posts have few comments and no sort menu; continue gracefully
  }
}

async function expandMoreCommentsOnce(page: Page): Promise<boolean> {
  try {
    const scope = getActivePostContainer(page);
    const buttons = scope.locator('[role="button"]');
    const count = Math.min(await buttons.count().catch(() => 0), 100);

    for (let i = 0; i < count; i++) {
      const btn = buttons.nth(i);
      const txt = await btn
        .innerText({ timeout: 800 })
        .catch(() => "")
        .then((s) => s.replace(/\s+/g, " ").trim().toLowerCase());
      if (!txt || txt.length > 60) continue;

      if (
        txt.startsWith("view more comments") ||
        txt.startsWith("lihat komentar lainnya") ||
        txt.startsWith("lihat lebih banyak komentar") ||
        txt.startsWith("view previous comments") ||
        txt.startsWith("lihat komentar sebelumnya")
      ) {
        await btn.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined);
        await btn.click({ delay: randomInt(50, 110), timeout: 3000 });
        await sleep(randomInt(1500, 2400));
        return true;
      }
    }
  } catch {
    // Ignore transient DOM error
  }
  return false;
}

interface ExtractedCommentLocatorEntry {
  locator: Locator;
  data: ScannedTopLevelComment;
}

/**
 * Extracts ONLY top-level comments on the currently open post page using Playwright Locators.
 * Excludes nested replies ("Reply by ..." / "Balasan oleh ..." or nested comment articles).
 */
async function extractTopLevelCommentLocators(
  page: Page
): Promise<ExtractedCommentLocatorEntry[]> {
  const scope = getActivePostContainer(page);
  const commentArticles = scope.locator('div[role="article"][aria-label]');
  const totalCount = await commentArticles.count().catch(() => 0);
  const limit = Math.min(totalCount, 120);
  const results: ExtractedCommentLocatorEntry[] = [];

  for (let i = 0; i < limit && results.length < MAX_TOP_LEVEL_COMMENTS_PER_POST; i++) {
    const item = commentArticles.nth(i);
    try {
      const extracted = await item
        .evaluate((el) => {
          const aria = (el.getAttribute("aria-label") || "").trim();
          if (!aria) return null;

          // Strictly match top-level comments only; reject nested replies
          const isReplyLabel = /^(?:reply|balasan)\b/i.test(aria);
          if (isReplyLabel) return null;

          const isCommentLabel = /^(?:comment\s+by|komentar\s+oleh)\b/i.test(aria);
          if (!isCommentLabel) return null;

          // Double-check it is NOT nested inside another comment article
          const parentComment = el.parentElement?.closest(
            'div[role="article"][aria-label]'
          );
          if (parentComment) {
            const parentAria = (
              parentComment.getAttribute("aria-label") || ""
            ).trim();
            if (/^(?:comment|komentar|reply|balasan)\b/i.test(parentAria)) {
              return null;
            }
          }

          // Extract comment_id from any link inside this comment (excluding nested reply articles)
          let commentId: string | null = null;
          let authorName = "";
          let authorHref: string | null = null;
          const anchors = Array.from(el.querySelectorAll("a[href]"));
          for (const a of anchors) {
            if (a.closest('div[role="article"][aria-label]') !== el) continue;
            const href = a.getAttribute("href") || "";
            if (!commentId && href.includes("comment_id=")) {
              try {
                const parsed = new URL(href, "https://www.facebook.com");
                const cid = parsed.searchParams.get("comment_id");
                if (cid) commentId = cid;
              } catch {
                // ignore malformed href
              }
            }
            if (!authorName) {
              const linkText = (a.textContent || "").replace(/\s+/g, " ").trim();
              if (
                linkText.length >= 2 &&
                linkText.length <= 80 &&
                !href.includes("comment_id=") &&
                !/^(?:like|suka|reply|balas|see more|lihat selengkapnya|\d+[smhdw])$/i.test(
                  linkText
                )
              ) {
                authorName = linkText;
                authorHref = href;
              }
            }
          }

          if (!authorName) {
            const match = aria.match(
              /^(?:comment\s+by|komentar\s+oleh)\s+(.+?)(?:\s+(?:\d+\s*(?:s|m|h|d|w|y|sec|min|hr|day|wk|dtk|mnt|jam|hari|mgg|second|minute|hour|week|month|year|detik|menit|minggu|bulan|tahun)|just\s+now|baru\s+saja|yesterday|kemarin|about\s+an?\s+hour|sekitar\s+sejam)|$)/i
            );
            if (match && match[1]) {
              authorName = match[1].trim();
            }
          }

          // Detect Facebook's "Author" / "Penulis" badge next to commenter name
          let hasAuthorBadge = false;
          const badgeNodes = Array.from(el.querySelectorAll("span, div"));
          for (const node of badgeNodes) {
            if (node.closest('div[role="article"][aria-label]') !== el) continue;
            if (node.children.length > 0) continue;
            const txt = (node.textContent || "").trim().toLowerCase();
            if (txt === "author" || txt === "penulis") {
              hasAuthorBadge = true;
              break;
            }
          }

          // Collect comment body text from div[dir="auto"] nodes belonging directly to this comment
          const bodyParts: string[] = [];
          let totalMentionTextLen = 0;
          let totalBodyTextLen = 0;

          const dirNodes = Array.from(el.querySelectorAll('div[dir="auto"]'));
          for (const node of dirNodes) {
            if (node.closest('div[role="article"][aria-label]') !== el) continue;
            // Skip nested dir="auto" already covered by parent dir="auto"
            if (
              node.parentElement?.closest('div[dir="auto"]') &&
              node.parentElement
                .closest('div[dir="auto"]')
                ?.closest('div[role="article"][aria-label]') === el
            ) {
              continue;
            }

            const clone = node.cloneNode(true) as HTMLElement;
            // Convert img alt emojis inside comment text so pure-emoji reactions are preserved
            clone.querySelectorAll("img[alt]").forEach((img) => {
              const alt = img.getAttribute("alt") || "";
              img.replaceWith(document.createTextNode(alt));
            });

            const txt = (clone.textContent || "").replace(/\s+/g, " ").trim();
            if (!txt) continue;
            if (
              authorName &&
              txt.toLowerCase() === authorName.toLowerCase()
            ) {
              continue;
            }
            if (
              /^(?:author|penulis|top fan|penggemar berat|like|suka|reply|balas|edited|diedit|see translation|lihat terjemahan)$/i.test(
                txt
              )
            ) {
              continue;
            }

            bodyParts.push(txt);
            totalBodyTextLen += txt.length;

            // Measure how much of this text block is profile mention links
            const mentionLinks = Array.from(node.querySelectorAll("a[href]"));
            for (const ml of mentionLinks) {
              const mlText = (ml.textContent || "").replace(/\s+/g, " ").trim();
              if (mlText) totalMentionTextLen += mlText.length;
            }
          }

          const rawCommentText = bodyParts.join(" ").replace(/\s+/g, " ").trim();
          const isTagOnly =
            rawCommentText.length > 0 &&
            totalBodyTextLen > 0 &&
            totalMentionTextLen >= totalBodyTextLen - 2 &&
            !/[?!.]/.test(rawCommentText);

          return {
            authorName: authorName || "Pengomentar",
            authorHref,
            hasAuthorBadge,
            commentId,
            rawCommentText,
            isTagOnly,
          };
        })
        .catch(() => null);

      if (!extracted) continue;
      results.push({
        locator: item,
        data: extracted,
      });
    } catch {
      // Ignore transient stale comment node
    }
  }

  return results;
}

async function detectOwnProfileNameFromCurrentPage(page: Page): Promise<string | null> {
  try {
    const profileAria = await page
      .locator(
        '[role="banner"] a[href*="/me"], [role="navigation"] a[href*="/profile.php"], [role="navigation"] a[aria-label*="Profil"], [role="navigation"] a[aria-label*="Profile"]'
      )
      .first()
      .innerText({ timeout: 1200 })
      .catch(() => "");
    const clean = profileAria.replace(/\s+/g, " ").trim();
    if (
      clean.length >= 2 &&
      clean.length <= 70 &&
      !/^(?:profile|profil|your profile|profil anda|home|beranda)$/i.test(clean)
    ) {
      return clean;
    }
  } catch {
    // Best-effort only
  }
  return null;
}

interface ScanTargetPost {
  autoPostId: number | null;
  postUrl: string;
  postCaption: string;
}

/**
 * FASE SCAN:
 * Scans POSTED auto-post URLs within autoReplyMaxPostAgeHours (+ 3–5 recent profile posts if
 * autoReplySource='autopost_and_profile'), reads top-level comments, filters before LLM,
 * and queues new comments into `replied_comments` with randomized WIB-safe scheduledReplyAt.
 */
export async function runAutoReplyScanPhase(params: {
  page: Page;
  appSettings: SettingsRow;
  account: AccountRow;
  ownUserId?: string | null;
  onCheckpoint: (page: Page, reason: string) => Promise<void>;
}): Promise<AutoReplyScanResult> {
  const { page, appSettings, account, ownUserId, onCheckpoint } = params;
  const db = getDb();
  const nowMs = Date.now();
  const maxAgeHours = Math.max(1, Math.floor(appSettings.autoReplyMaxPostAgeHours));
  const cutoffIso = new Date(nowMs - maxAgeHours * 60 * 60 * 1000).toISOString();

  const ownNames: string[] = [];
  if (account.name?.trim()) {
    ownNames.push(account.name.trim());
  }

  const targetPosts: ScanTargetPost[] = [];
  const seenUrls = new Set<string>();

  const autoPosts = db
    .select({
      id: autoPostHistory.id,
      postUrl: autoPostHistory.postUrl,
      caption: autoPostHistory.caption,
    })
    .from(autoPostHistory)
    .where(
      and(
        eq(autoPostHistory.status, "POSTED"),
        isNotNull(autoPostHistory.postUrl),
        gte(autoPostHistory.createdAt, cutoffIso)
      )
    )
    .orderBy(desc(autoPostHistory.id))
    .limit(MAX_AUTOPOST_TARGETS_PER_SCAN)
    .all();

  for (const row of autoPosts) {
    if (!row.postUrl) continue;
    const canonical = cleanFacebookPostUrl(row.postUrl) || row.postUrl.trim();
    if (!canonical || seenUrls.has(canonical)) continue;
    seenUrls.add(canonical);
    targetPosts.push({
      autoPostId: row.id,
      postUrl: canonical,
      postCaption: row.caption || "",
    });
  }

  // Optionally add 3–5 recent profile posts when source is 'autopost_and_profile'
  if (appSettings.autoReplySource === "autopost_and_profile") {
    const desiredProfilePosts = randomInt(3, 5);
    const profileScan = await scrapeRecentOwnProfilePosts(page, {
      maxPosts: desiredProfilePosts,
      navigateToProfile: true,
    });

    if (profileScan.checkpointDetected) {
      await onCheckpoint(
        page,
        profileScan.checkpointReason ||
          "Checkpoint terdeteksi saat memindai postingan profil untuk Auto-Reply."
      );
      return {
        scannedPosts: 0,
        queuedCount: 0,
        likedOnlyCount: 0,
        skippedCount: 0,
        checkpointDetected: true,
        checkpointReason: profileScan.checkpointReason,
      };
    }

    if (profileScan.profileName) {
      ownNames.push(profileScan.profileName);
    }

    for (const post of profileScan.posts) {
      const ageHours = parseProfilePostAgeHours(post.ageLabel);
      if (ageHours !== null && ageHours > maxAgeHours) {
        continue;
      }
      const canonical = cleanFacebookPostUrl(post.postUrl) || post.postUrl.trim();
      if (!canonical || seenUrls.has(canonical)) continue;
      seenUrls.add(canonical);
      targetPosts.push({
        autoPostId: null,
        postUrl: canonical,
        postCaption: post.caption || "",
      });
    }
  }

  if (targetPosts.length === 0) {
    return {
      scannedPosts: 0,
      queuedCount: 0,
      likedOnlyCount: 0,
      skippedCount: 0,
      checkpointDetected: false,
    };
  }

  const blacklist = parseBlacklistKeywords(appSettings.blacklistKeywords);
  let scannedPosts = 0;
  let queuedCount = 0;
  let likedOnlyCount = 0;
  let skippedCount = 0;

  for (const target of targetPosts) {
    try {
      await openPostPermalinkAndSettle(page, target.postUrl);

      const cpCheck = await detectCheckpointOrRestriction(page);
      if (cpCheck.detected) {
        await onCheckpoint(
          page,
          cpCheck.reason ||
            "Checkpoint terdeteksi saat memindai komentar postingan."
        );
        return {
          scannedPosts,
          queuedCount,
          likedOnlyCount,
          skippedCount,
          checkpointDetected: true,
          checkpointReason: cpCheck.reason,
        };
      }

      if (ownNames.length <= 1) {
        const navName = await detectOwnProfileNameFromCurrentPage(page);
        if (navName) ownNames.push(navName);
      }

      await switchCommentSortToNewestOrAll(page);
      const commentEntries = await extractTopLevelCommentLocators(page);
      scannedPosts += 1;

      for (const entry of commentEntries) {
        const c = entry.data;
        const fingerprint = buildCommentFingerprint({
          postUrl: target.postUrl,
          authorName: c.authorName,
          commentText: c.rawCommentText,
          commentId: c.commentId,
        });

        const existing = db
          .select({ id: repliedComments.id })
          .from(repliedComments)
          .where(eq(repliedComments.commentFingerprint, fingerprint))
          .limit(1)
          .get();
        if (existing) continue;

        const classification = classifyScannedComment({
          authorName: c.authorName,
          authorHref: c.authorHref,
          hasAuthorBadge: c.hasAuthorBadge,
          rawCommentText: c.rawCommentText,
          isTagOnly: c.isTagOnly,
          ownNames,
          ownUserId,
          blacklistKeywords: blacklist,
          likeOnlyChance: appSettings.autoReplyLikeOnlyChance,
        });

        if (
          classification.kind === "IGNORE_SELF" ||
          classification.kind === "IGNORE_EMPTY"
        ) {
          continue;
        }

        const createdAtIso = new Date().toISOString();

        if (classification.kind === "SKIP") {
          db.insert(repliedComments)
            .values({
              autoPostId: target.autoPostId,
              postUrl: target.postUrl,
              postCaption: target.postCaption || null,
              commentFingerprint: fingerprint,
              authorName: c.authorName,
              commentText: classification.cleanedText,
              replyText: null,
              detectedLang: classification.detectedLang as RepliedCommentLang,
              status: "SKIPPED",
              scheduledReplyAt: null,
              repliedAt: null,
              errorMessage: classification.reason,
              createdAt: createdAtIso,
            })
            .onConflictDoNothing()
            .run();
          skippedCount += 1;
          continue;
        }

        const scheduledReplyAt = computeScheduledReplyAtIso({
          nowMs: Date.now(),
          delayMinMinutes: appSettings.autoReplyDelayMinMinutes,
          delayMaxMinutes: appSettings.autoReplyDelayMaxMinutes,
          activeStartHour: appSettings.autoReplyActiveStartHour,
          activeEndHour: appSettings.autoReplyActiveEndHour,
        });

        if (classification.kind === "LIKED_ONLY") {
          db.insert(repliedComments)
            .values({
              autoPostId: target.autoPostId,
              postUrl: target.postUrl,
              postCaption: target.postCaption || null,
              commentFingerprint: fingerprint,
              authorName: c.authorName,
              commentText: classification.cleanedText,
              replyText: null,
              detectedLang: classification.detectedLang as RepliedCommentLang,
              status: "LIKED_ONLY",
              scheduledReplyAt,
              repliedAt: null,
              errorMessage: classification.reason,
              createdAt: createdAtIso,
            })
            .onConflictDoNothing()
            .run();
          likedOnlyCount += 1;
          continue;
        }

        db.insert(repliedComments)
          .values({
            autoPostId: target.autoPostId,
            postUrl: target.postUrl,
            postCaption: target.postCaption || null,
            commentFingerprint: fingerprint,
            authorName: c.authorName,
            commentText: classification.cleanedText,
            replyText: null,
            detectedLang: classification.detectedLang as RepliedCommentLang,
            status: "QUEUED",
            scheduledReplyAt,
            repliedAt: null,
            errorMessage: null,
            createdAt: createdAtIso,
          })
          .onConflictDoNothing()
          .run();
        queuedCount += 1;
      }

      // Brief natural pause between posts (never a long blocking sleep)
      if (scannedPosts < targetPosts.length) {
        await sleep(randomInt(1500, 3000));
      }
    } catch (err) {
      appendActivityLog({
        level: "WARN",
        message: `Auto-Reply Scan: Gagal memindai komentar pada postingan (${err instanceof Error ? err.message : String(err)}).`,
        postUrl: target.postUrl,
      });
    }
  }

  if (queuedCount > 0 || likedOnlyCount > 0 || skippedCount > 0) {
    appendActivityLog({
      level: "INFO",
      message: `Auto-Reply Scan selesai (${scannedPosts} postingan): +${queuedCount} antrean balas AI, +${likedOnlyCount} antrean Like-only, ${skippedCount} dilewati.`,
    });
  }

  return {
    scannedPosts,
    queuedCount,
    likedOnlyCount,
    skippedCount,
    checkpointDetected: false,
  };
}

function doesCommentMatchTargetRow(
  candidate: ScannedTopLevelComment,
  target: RepliedCommentRow
): boolean {
  const candidateFp = buildCommentFingerprint({
    postUrl: target.postUrl,
    authorName: candidate.authorName,
    commentText: candidate.rawCommentText,
    commentId: candidate.commentId,
  });
  if (candidateFp === target.commentFingerprint) {
    return true;
  }

  const candAuthor = normalizeTextSimple(candidate.authorName);
  const targetAuthor = normalizeTextSimple(target.authorName);
  if (!candAuthor || candAuthor !== targetAuthor) {
    return false;
  }

  const candText = normalizeTextSimple(
    cleanPostTextForLlm(candidate.rawCommentText) || candidate.rawCommentText
  );
  const targetText = normalizeTextSimple(target.commentText);
  if (!candText || !targetText) return false;

  if (candText === targetText) return true;
  const minProbe = Math.min(28, candText.length, targetText.length);
  if (minProbe >= 8) {
    return (
      candText.startsWith(targetText.slice(0, minProbe)) ||
      targetText.startsWith(candText.slice(0, minProbe))
    );
  }
  return false;
}

async function findTargetCommentLocator(
  page: Page,
  target: RepliedCommentRow
): Promise<Locator | null> {
  for (let expandAttempt = 0; expandAttempt < 3; expandAttempt++) {
    const entries = await extractTopLevelCommentLocators(page);
    for (const entry of entries) {
      if (doesCommentMatchTargetRow(entry.data, target)) {
        return entry.locator;
      }
    }
    if (expandAttempt < 2) {
      const expanded = await expandMoreCommentsOnce(page);
      if (!expanded) break;
    }
  }
  return null;
}

/**
 * Clicks the Like / Suka button strictly inside the specific top-level comment block
 * (ignoring already-liked state and nested reply buttons).
 */
async function likeSpecificCommentBlock(
  commentLocator: Locator
): Promise<{ liked: boolean; alreadyLiked: boolean }> {
  const buttons = commentLocator.locator('[role="button"], button');
  const count = Math.min(await buttons.count().catch(() => 0), 30);

  for (let i = 0; i < count; i++) {
    const btn = buttons.nth(i);
    const meta = await btn
      .evaluate((el) => {
        const ownArticle = el.closest('div[role="article"][aria-label]');
        const ownArticleAria = (
          ownArticle?.getAttribute("aria-label") || ""
        ).trim();
        const isNestedReply = /^(?:reply|balasan)\b/i.test(ownArticleAria);
        const aria = (el.getAttribute("aria-label") || "").trim().toLowerCase();
        const text = (el.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
        const pressed = el.getAttribute("aria-pressed");
        const rect = el.getBoundingClientRect();
        return {
          isNestedReply,
          aria,
          text,
          pressed,
          visible: rect.width >= 10 && rect.height >= 10,
        };
      })
      .catch(() => null);

    if (!meta || !meta.visible || meta.isNestedReply) continue;

    // Only match exact comment Like/Suka controls
    const isRemoveLike =
      meta.pressed === "true" ||
      meta.aria.includes("remove like") ||
      meta.aria.includes("batal suka") ||
      meta.aria.includes("hapus suka") ||
      meta.aria.includes("unlike");
    if (isRemoveLike && (meta.text === "like" || meta.text === "suka" || meta.aria.includes("like") || meta.aria.includes("suka"))) {
      return { liked: true, alreadyLiked: true };
    }

    const isLikeBtn =
      meta.text === "like" ||
      meta.text === "suka" ||
      meta.aria === "like" ||
      meta.aria === "suka";
    if (!isLikeBtn) continue;

    await withTransientDomRetry(async () => {
      await btn.scrollIntoViewIfNeeded({ timeout: 2500 }).catch(() => undefined);
      await sleep(randomInt(200, 450));
      await btn.click({ delay: randomInt(45, 110), timeout: 3500 });
    });
    return { liked: true, alreadyLiked: false };
  }

  return { liked: false, alreadyLiked: false };
}

/**
 * Finds the "Reply" / "Balas" button strictly inside the target comment block.
 */
async function findReplyButtonInsideComment(
  commentLocator: Locator
): Promise<Locator | null> {
  const buttons = commentLocator.locator('[role="button"], button');
  const count = Math.min(await buttons.count().catch(() => 0), 30);

  for (let i = 0; i < count; i++) {
    const btn = buttons.nth(i);
    const meta = await btn
      .evaluate((el) => {
        const ownArticle = el.closest('div[role="article"][aria-label]');
        const ownArticleAria = (
          ownArticle?.getAttribute("aria-label") || ""
        ).trim();
        const isNestedReply = /^(?:reply|balasan)\b/i.test(ownArticleAria);
        const aria = (el.getAttribute("aria-label") || "").trim().toLowerCase();
        const text = (el.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
        const rect = el.getBoundingClientRect();
        return {
          isNestedReply,
          aria,
          text,
          visible: rect.width >= 10 && rect.height >= 10,
        };
      })
      .catch(() => null);

    if (!meta || !meta.visible || meta.isNestedReply) continue;

    const isExactReply =
      meta.text === "reply" ||
      meta.text === "balas" ||
      meta.aria === "reply" ||
      meta.aria === "balas";
    if (isExactReply) {
      return btn;
    }
  }

  return null;
}

/**
 * Locates the inline reply textbox opened for a specific comment, strictly avoiding
 * the main post comment box ("Write a comment" / "Tulis komentar").
 */
async function findReplyTextboxForComment(
  page: Page,
  commentLocator: Locator,
  authorName: string
): Promise<Locator | null> {
  const authorLower = normalizeTextSimple(authorName);
  const firstToken = authorLower.split(" ")[0] || "";

  const isReplyTextboxLabel = (label: string): boolean => {
    const low = label.toLowerCase();
    // Reject main post comment boxes explicitly
    if (
      /^(?:write a comment|tulis komentar|write a public comment|tulis komentar publik|comment as|komentari sebagai)/i.test(
        low
      ) &&
      !low.includes("reply") &&
      !low.includes("balas")
    ) {
      return false;
    }
    if (
      low.includes("reply") ||
      low.includes("balas") ||
      low.includes("membalas")
    ) {
      return true;
    }
    if (firstToken.length >= 3 && low.includes(firstToken)) {
      return true;
    }
    return false;
  };

  // 1. Search inside the comment's immediate thread container (parent / grandparent wrapper)
  const localContainers = [
    commentLocator,
    commentLocator.locator("xpath=.."),
    commentLocator.locator("xpath=../.."),
  ];

  for (const container of localContainers) {
    const boxes = container.locator(
      'div[role="textbox"][contenteditable="true"], [contenteditable="true"][role="textbox"]'
    );
    const count = Math.min(await boxes.count().catch(() => 0), 10);
    for (let i = 0; i < count; i++) {
      const box = boxes.nth(i);
      const visible = await box.isVisible().catch(() => false);
      if (!visible) continue;
      const aria =
        (await box.getAttribute("aria-label").catch(() => null)) || "";
      const placeholder =
        (await box.getAttribute("aria-placeholder").catch(() => null)) || "";
      const combined = `${aria} ${placeholder}`.trim();
      if (!combined || isReplyTextboxLabel(combined)) {
        return box;
      }
    }
  }

  // 2. Fallback: search active container strictly for explicit Reply/Balas aria-label
  const scope = getActivePostContainer(page);
  const globalBoxes = scope.locator(
    'div[role="textbox"][contenteditable="true"], [contenteditable="true"][role="textbox"]'
  );
  const globalCount = Math.min(await globalBoxes.count().catch(() => 0), 15);
  for (let i = 0; i < globalCount; i++) {
    const box = globalBoxes.nth(i);
    const visible = await box.isVisible().catch(() => false);
    if (!visible) continue;
    const aria = (await box.getAttribute("aria-label").catch(() => null)) || "";
    const placeholder =
      (await box.getAttribute("aria-placeholder").catch(() => null)) || "";
    const combined = `${aria} ${placeholder}`.trim();
    if (combined && isReplyTextboxLabel(combined)) {
      return box;
    }
  }

  return null;
}

function getRecentSentReplies(limit = 5): string[] {
  const db = getDb();
  const rows = db
    .select({ replyText: repliedComments.replyText })
    .from(repliedComments)
    .where(
      and(
        eq(repliedComments.status, "REPLIED"),
        isNotNull(repliedComments.replyText)
      )
    )
    .orderBy(desc(repliedComments.id))
    .limit(limit)
    .all();

  return rows
    .map((r) => (r.replyText || "").trim())
    .filter(Boolean);
}

/**
 * FASE BALAS:
 * Dispatches AT MOST 1 due pending comment per call (within WIB active hours & hourly/daily quota),
 * performs human-paced pause (3-8s) -> Like comment (2-4s) -> optional Reply inside that specific
 * comment block (45-110 ms/char, pause 1.5-3s, Enter), and staggers any remaining due items by 90s-4m.
 */
export async function runAutoReplyDispatchPhase(params: {
  page: Page;
  appSettings: SettingsRow;
  onCheckpoint: (page: Page, reason: string) => Promise<void>;
}): Promise<AutoReplyDispatchResult> {
  const { page, appSettings, onCheckpoint } = params;
  const nowMs = Date.now();

  if (!appSettings.autoReplyEnabled) {
    return {
      processed: false,
      outcome: "IDLE",
      staggeredRemainingCount: 0,
      checkpointDetected: false,
    };
  }

  if (
    !isWithinWibActiveHours(
      nowMs,
      appSettings.autoReplyActiveStartHour,
      appSettings.autoReplyActiveEndHour
    )
  ) {
    deferDueRepliesOutsideActiveHours(appSettings, nowMs);
    return {
      processed: false,
      outcome: "OUTSIDE_ACTIVE_HOURS",
      staggeredRemainingCount: 0,
      checkpointDetected: false,
    };
  }

  const quota = getAutoReplyQuotaStatus(appSettings, nowMs);
  if (!quota.canReplyNow) {
    return {
      processed: false,
      outcome: "QUOTA_REACHED",
      staggeredRemainingCount: 0,
      checkpointDetected: false,
    };
  }

  const db = getDb();
  const nowIso = new Date(nowMs).toISOString();
  const dueRows = db
    .select()
    .from(repliedComments)
    .where(
      and(
        getPendingFilter(),
        isNotNull(repliedComments.scheduledReplyAt),
        lte(repliedComments.scheduledReplyAt, nowIso)
      )
    )
    .orderBy(asc(repliedComments.scheduledReplyAt), asc(repliedComments.id))
    .limit(1)
    .all();

  const target = dueRows[0];
  if (!target) {
    return {
      processed: false,
      outcome: "IDLE",
      staggeredRemainingCount: 0,
      checkpointDetected: false,
    };
  }

  try {
    await openPostPermalinkAndSettle(page, target.postUrl);

    const cpInitial = await detectCheckpointOrRestriction(page);
    if (cpInitial.detected) {
      await onCheckpoint(
        page,
        cpInitial.reason ||
          "Checkpoint terdeteksi saat membuka postingan untuk membalas komentar."
      );
      return {
        processed: false,
        outcome: "CHECKPOINT",
        commentRowId: target.id,
        staggeredRemainingCount: 0,
        checkpointDetected: true,
        checkpointReason: cpInitial.reason,
      };
    }

    await switchCommentSortToNewestOrAll(page);
    const commentLocator = await findTargetCommentLocator(page, target);

    if (!commentLocator) {
      const reason = `Blok komentar dari "${target.authorName}" tidak ditemukan di postingan (kemungkinan dihapus atau tersembunyi).`;
      db.update(repliedComments)
        .set({
          status: "FAILED",
          errorMessage: reason,
        })
        .where(eq(repliedComments.id, target.id))
        .run();

      const staggered = staggerRemainingDueReplies(appSettings, target.id);
      appendActivityLog({
        level: "WARN",
        message: `Auto-Reply gagal menemukan komentar #${target.id}: ${reason}`,
        postUrl: target.postUrl,
      });

      return {
        processed: true,
        outcome: "FAILED",
        commentRowId: target.id,
        staggeredRemainingCount: staggered,
        checkpointDetected: false,
      };
    }

    await commentLocator
      .scrollIntoViewIfNeeded({ timeout: 3000 })
      .catch(() => undefined);

    // Pause 3–8 seconds naturally reading the comment
    await sleep(randomInt(3000, 8000));

    // Like the specific comment, then wait 2–4 seconds
    const likeRes = await likeSpecificCommentBlock(commentLocator);
    await sleep(randomInt(2000, 4000));

    // Case 1: Pre-scheduled LIKED_ONLY -> complete without invoking LLM
    if (target.status === "LIKED_ONLY") {
      const finishedAt = new Date().toISOString();
      db.update(repliedComments)
        .set({
          status: "LIKED_ONLY",
          repliedAt: finishedAt,
          errorMessage: likeRes.liked
            ? null
            : "Tombol Like komentar tidak ditemukan (ditandai selesai Like-only).",
        })
        .where(eq(repliedComments.id, target.id))
        .run();

      const staggered = staggerRemainingDueReplies(appSettings, target.id);
      const logLine = `[reply lang=${target.detectedLang}] Like-only komentar ${target.authorName}: "${target.commentText.slice(0, 60)}"`;
      console.log(`[fb-worker] ${logLine}`);
      appendActivityLog({
        level: "INFO",
        message: logLine,
        postUrl: target.postUrl,
      });

      return {
        processed: true,
        outcome: "LIKED_ONLY",
        commentRowId: target.id,
        staggeredRemainingCount: staggered,
        checkpointDetected: false,
      };
    }

    // Case 2: QUEUED -> generate short natural reply via LLM (3-layer context)
    const recentReplies = getRecentSentReplies(5);
    const llmRes = await generateCommentReply({
      postCaption: target.postCaption,
      commentAuthor: target.authorName,
      commentText: target.commentText,
      recentReplies,
    });

    if (llmRes.status === "SKIP") {
      db.update(repliedComments)
        .set({
          status: "SKIPPED",
          detectedLang: llmRes.detectedLang as RepliedCommentLang,
          errorMessage: llmRes.reason,
        })
        .where(eq(repliedComments.id, target.id))
        .run();

      const staggered = staggerRemainingDueReplies(appSettings, target.id);
      appendActivityLog({
        level: "WARN",
        message: `Auto-Reply #${target.id} dilewati sesuai aturan fallback LLM: ${llmRes.reason}`,
        postUrl: target.postUrl,
      });

      return {
        processed: true,
        outcome: "SKIPPED",
        commentRowId: target.id,
        staggeredRemainingCount: staggered,
        checkpointDetected: false,
      };
    }

    if (llmRes.status === "LIKE_ONLY") {
      const finishedAt = new Date().toISOString();
      db.update(repliedComments)
        .set({
          status: "LIKED_ONLY",
          detectedLang: llmRes.detectedLang as RepliedCommentLang,
          repliedAt: finishedAt,
          errorMessage: llmRes.reason,
        })
        .where(eq(repliedComments.id, target.id))
        .run();

      const staggered = staggerRemainingDueReplies(appSettings, target.id);
      appendActivityLog({
        level: "WARN",
        message: `[reply lang=${llmRes.detectedLang}] Fallback Like-only untuk komentar ${target.authorName}: ${llmRes.reason}`,
        postUrl: target.postUrl,
      });

      return {
        processed: true,
        outcome: "LIKED_ONLY",
        commentRowId: target.id,
        staggeredRemainingCount: staggered,
        checkpointDetected: false,
      };
    }

    if (llmRes.usedFallback && llmRes.warning) {
      appendActivityLog({
        level: "WARN",
        message: `Auto-Reply LLM: ${llmRes.warning}`,
        postUrl: target.postUrl,
      });
    }

    const cpPreReply = await detectCheckpointOrRestriction(page);
    if (cpPreReply.detected) {
      await onCheckpoint(
        page,
        cpPreReply.reason ||
          "Checkpoint terdeteksi tepat sebelum mengetik balasan komentar."
      );
      return {
        processed: false,
        outcome: "CHECKPOINT",
        commentRowId: target.id,
        staggeredRemainingCount: 0,
        checkpointDetected: true,
        checkpointReason: cpPreReply.reason,
      };
    }

    // Click "Balas / Reply" STRICTLY inside that specific comment block
    const replyBtn = await findReplyButtonInsideComment(commentLocator);
    if (!replyBtn) {
      const reason = `Tombol Balas/Reply di dalam blok komentar "${target.authorName}" tidak ditemukan.`;
      db.update(repliedComments)
        .set({
          status: "FAILED",
          detectedLang: llmRes.detectedLang as RepliedCommentLang,
          errorMessage: reason,
        })
        .where(eq(repliedComments.id, target.id))
        .run();

      const staggered = staggerRemainingDueReplies(appSettings, target.id);
      appendActivityLog({
        level: "WARN",
        message: `Auto-Reply gagal (#${target.id}): ${reason}`,
        postUrl: target.postUrl,
      });

      return {
        processed: true,
        outcome: "FAILED",
        commentRowId: target.id,
        staggeredRemainingCount: staggered,
        checkpointDetected: false,
      };
    }

    await withTransientDomRetry(async () => {
      await replyBtn.scrollIntoViewIfNeeded({ timeout: 2500 }).catch(() => undefined);
      await sleep(randomInt(250, 500));
      await replyBtn.click({ delay: randomInt(50, 120), timeout: 3500 });
    });

    await sleep(randomInt(1000, 1800));

    const replyBox = await findReplyTextboxForComment(
      page,
      commentLocator,
      target.authorName
    );
    if (!replyBox) {
      const reason = `Kotak balas spesifik untuk komentar "${target.authorName}" tidak muncul setelah klik Balas/Reply.`;
      db.update(repliedComments)
        .set({
          status: "FAILED",
          detectedLang: llmRes.detectedLang as RepliedCommentLang,
          errorMessage: reason,
        })
        .where(eq(repliedComments.id, target.id))
        .run();

      const staggered = staggerRemainingDueReplies(appSettings, target.id);
      appendActivityLog({
        level: "WARN",
        message: `Auto-Reply gagal (#${target.id}): ${reason}`,
        postUrl: target.postUrl,
      });

      return {
        processed: true,
        outcome: "FAILED",
        commentRowId: target.id,
        staggeredRemainingCount: staggered,
        checkpointDetected: false,
      };
    }

    await withTransientDomRetry(async () => {
      await replyBox.scrollIntoViewIfNeeded({ timeout: 2500 }).catch(() => undefined);
      await replyBox.click({ delay: randomInt(50, 110), timeout: 3500 });
    });
    await sleep(randomInt(300, 650));

    // Type reply character-by-character at 45–110 ms/char
    for (const char of llmRes.replyText) {
      await page.keyboard.type(char);
      await sleep(randomInt(45, 110));
    }

    // Pause 1.5–3 seconds before submitting
    await sleep(randomInt(1500, 3000));
    await page.keyboard.press("Enter");
    await sleep(randomInt(1800, 2800));

    const repliedAtIso = new Date().toISOString();
    db.update(repliedComments)
      .set({
        status: "REPLIED",
        replyText: llmRes.replyText,
        detectedLang: llmRes.detectedLang as RepliedCommentLang,
        repliedAt: repliedAtIso,
        errorMessage: null,
      })
      .where(eq(repliedComments.id, target.id))
      .run();

    const staggered = staggerRemainingDueReplies(appSettings, target.id);
    const logLine = `[reply lang=${llmRes.detectedLang}] ${target.authorName}: "${target.commentText.slice(0, 50)}" -> "${llmRes.replyText}"`;
    console.log(`[fb-worker] ${logLine}`);
    appendActivityLog({
      level: "INFO",
      message: logLine,
      postUrl: target.postUrl,
    });

    return {
      processed: true,
      outcome: "REPLIED",
      commentRowId: target.id,
      staggeredRemainingCount: staggered,
      checkpointDetected: false,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const screenshotPath = await captureWorkerScreenshot(
      page,
      "autoreply-error"
    );

    db.update(repliedComments)
      .set({
        status: "FAILED",
        errorMessage: errMsg,
      })
      .where(eq(repliedComments.id, target.id))
      .run();

    const staggered = staggerRemainingDueReplies(appSettings, target.id);
    appendActivityLog({
      level: "ERROR",
      message: `Auto-Reply GAGAL (#${target.id}, ${target.authorName}): ${errMsg}`,
      postUrl: target.postUrl,
      screenshotPath,
    });

    return {
      processed: true,
      outcome: "FAILED",
      commentRowId: target.id,
      staggeredRemainingCount: staggered,
      checkpointDetected: false,
    };
  }
}
