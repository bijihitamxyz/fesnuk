import { gte } from "drizzle-orm";
import { getAppSettings, getDb } from "@/db";
import { interactedPosts } from "@/db/schema";

export interface DailyStatsSummary {
  likesToday: number;
  commentsToday: number;
  skippedToday: number;
  maxLikesPerDay: number;
  maxCommentsPerDay: number;
  remainingLikes: number;
  remainingComments: number;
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

export function isWithinActiveHours(
  startHour: number,
  endHour: number,
  now: Date = new Date()
): boolean {
  const currentHour = now.getHours();
  if (startHour <= endHour) {
    return currentHour >= startHour && currentHour <= endHour;
  }
  // Supports overnight schedules such as 22:00 - 05:59
  return currentHour >= startHour || currentHour <= endHour;
}

export function getDailyStatsSummary(now: Date = new Date()): DailyStatsSummary {
  const db = getDb();
  const appSettings = getAppSettings();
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
    maxLikesPerDay: appSettings.maxLikesPerDay,
    maxCommentsPerDay: appSettings.maxCommentsPerDay,
    remainingLikes: Math.max(0, appSettings.maxLikesPerDay - likesToday),
    remainingComments: Math.max(
      0,
      appSettings.maxCommentsPerDay - commentsToday
    ),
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
