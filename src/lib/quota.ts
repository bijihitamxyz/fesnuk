import { gte } from "drizzle-orm";
import { getDb } from "@/db";
import { interactedPosts } from "@/db/schema";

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
