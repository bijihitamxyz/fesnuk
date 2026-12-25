import { NextResponse, type NextRequest } from "next/server";
import { desc } from "drizzle-orm";
import { getAppSettings, getDb } from "@/db";
import { repliedComments } from "@/db/schema";
import { isRequestAuthenticated } from "@/lib/auth";
import { getAutoReplyQuotaSummary } from "@/lib/quota";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!(await isRequestAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const db = getDb();
    const current = getAppSettings();
    const limitParam = Number(req.nextUrl.searchParams.get("limit") || "30");
    const limit = Number.isFinite(limitParam)
      ? Math.max(1, Math.min(100, Math.floor(limitParam)))
      : 30;

    const nowMs = Date.now();
    const items = db
      .select()
      .from(repliedComments)
      .orderBy(desc(repliedComments.id))
      .limit(limit)
      .all();

    const quota = getAutoReplyQuotaSummary(nowMs);

    return NextResponse.json({
      items,
      repliedThisHour: quota.repliedThisHour,
      repliedToday: quota.repliedToday,
      queuedCount: quota.queuedCount,
      summary: {
        repliedThisHour: quota.repliedThisHour,
        repliedToday: quota.repliedToday,
        queuedCount: quota.queuedCount,
        hourlyLimit: current.autoReplyMaxPerHour,
        dailyLimit: current.autoReplyMaxPerDay,
      },
      serverTimeIso: new Date(nowMs).toISOString(),
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Gagal memuat riwayat Auto-Respon Komentar.",
      },
      { status: 500 }
    );
  }
}
