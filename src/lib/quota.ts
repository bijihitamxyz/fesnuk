import { and, eq, gte, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { interactedPosts, repliedComments } from "@/db/schema";

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

export interface AutoReplyQuotaSummary {
  repliedThisHour: number;
  repliedToday: number;
  queuedCount: number;
}

export function getStartOfWibDayIso(nowMs: number = Date.now()): string {
  const shifted = new Date(nowMs + WIB_OFFSET_MS);
  const startUtcMs =
    Date.UTC(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth(),
      shifted.getUTCDate(),
      0,
      0,
      0,
      0
    ) - WIB_OFFSET_MS;
  return new Date(startUtcMs).toISOString();
}

export function getAutoReplyQuotaSummary(
  nowMs: number = Date.now()
): AutoReplyQuotaSummary {
  const db = getDb();
  const oneHourAgoIso = new Date(nowMs - 60 * 60 * 1000).toISOString();
  const startOfWibDayIso = getStartOfWibDayIso(nowMs);
  const earliestIso =
    oneHourAgoIso < startOfWibDayIso ? oneHourAgoIso : startOfWibDayIso;

  const recentRows = db
    .select({ repliedAt: repliedComments.repliedAt })
    .from(repliedComments)
    .where(
      and(
        inArray(repliedComments.status, ["REPLIED", "LIKED_ONLY"]),
        isNotNull(repliedComments.repliedAt),
        gte(repliedComments.repliedAt, earliestIso)
      )
    )
    .all();

  let repliedThisHour = 0;
  let repliedToday = 0;

  for (const row of recentRows) {
    if (!row.repliedAt) continue;
    if (row.repliedAt >= startOfWibDayIso) {
      repliedToday += 1;
    }
    if (row.repliedAt >= oneHourAgoIso) {
      repliedThisHour += 1;
    }
  }

  const queuedRow = db
    .select({ count: sql<number>`count(*)` })
    .from(repliedComments)
    .where(
      or(
        eq(repliedComments.status, "QUEUED"),
        and(
          eq(repliedComments.status, "LIKED_ONLY"),
          isNull(repliedComments.repliedAt)
        )
      )
    )
    .get();

  return {
    repliedThisHour,
    repliedToday,
    queuedCount: Number(queuedRow?.count) || 0,
  };
}

export interface DailyStatsSummary {
  likesToday: number;
  commentsToday: number;
  skippedToday: number;
  startOfDayIso: string;
}

export function getStartOfTodayIso(now: Date = new Date()): string {
  const start = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    0,
    0,
    0,
    0
  );
  return start.toISOString();
}

export function getDailyStatsSummary(now: Date = new Date()): DailyStatsSummary {
  const db = getDb();
  const startOfDayIso = getStartOfTodayIso(now);

  const rows = db
    .select({ action: interactedPosts.action })
    .from(interactedPosts)
    .where(gte(interactedPosts.createdAt, startOfDayIso))
    .all();

  let likesToday = 0;
  let commentsToday = 0;
  let skippedToday = 0;

  for (const row of rows) {
    if (row.action === "LIKE") {
      likesToday += 1;
    } else if (row.action === "LIKE_AND_COMMENT") {
      likesToday += 1;
      commentsToday += 1;
    } else if (row.action === "SKIPPED") {
      skippedToday += 1;
    }
  }

  return {
    likesToday,
    commentsToday,
    skippedToday,
    startOfDayIso,
  };
}

export function parseBlacklistKeywords(rawJson: string | null | undefined): string[] {
  if (!rawJson) return [];
  try {
    const parsed = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => String(item).trim())
      .filter((item) => item.length > 0);
  } catch {
    return [];
  }
}
