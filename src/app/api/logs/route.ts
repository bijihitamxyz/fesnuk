import { NextResponse, type NextRequest } from "next/server";
import { desc, eq, sql } from "drizzle-orm";
import { appendActivityLog, getDb } from "@/db";
import { activityLogs, type LogLevel } from "@/db/schema";
import { isRequestAuthenticated } from "@/lib/auth";
import { logsQuerySchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!(await isRequestAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { searchParams } = req.nextUrl;
    const parsed = logsQuerySchema.safeParse({
      level: searchParams.get("level") ?? "ALL",
      limit: searchParams.get("limit") ?? "50",
      offset: searchParams.get("offset") ?? "0",
    });

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Parameter filter log tidak valid." },
        { status: 400 }
      );
    }

    const db = getDb();
    const { level, limit, offset } = parsed.data;

    const items =
      level === "ALL"
        ? db
            .select()
            .from(activityLogs)
            .orderBy(desc(activityLogs.id))
            .limit(limit)
            .offset(offset)
            .all()
        : db
            .select()
            .from(activityLogs)
            .where(eq(activityLogs.level, level as LogLevel))
            .orderBy(desc(activityLogs.id))
            .limit(limit)
            .offset(offset)
            .all();

    const groupedCounts = db
      .select({
        level: activityLogs.level,
        count: sql<number>`count(*)`,
      })
      .from(activityLogs)
      .groupBy(activityLogs.level)
      .all();

    const counts: Record<"ALL" | LogLevel, number> = {
      ALL: 0,
      INFO: 0,
      WARN: 0,
      ERROR: 0,
      CHECKPOINT: 0,
    };

    for (const row of groupedCounts) {
      const c = Number(row.count) || 0;
      counts[row.level] = c;
      counts.ALL += c;
    }

    const filteredTotal = level === "ALL" ? counts.ALL : counts[level];

    return NextResponse.json({
      logs: items,
      total: filteredTotal,
      counts,
      limit,
      offset,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Gagal memuat daftar log aktivitas.",
      },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  if (!(await isRequestAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const db = getDb();
    db.delete(activityLogs).run();
    appendActivityLog({
      level: "INFO",
      message: "Riwayat log aktivitas dibersihkan dari Dashboard.",
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Gagal membersihkan riwayat log.",
      },
      { status: 500 }
    );
  }
}
