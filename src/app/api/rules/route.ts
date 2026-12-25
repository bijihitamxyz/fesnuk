import { NextResponse, type NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { appendActivityLog, getAppSettings, getDb } from "@/db";
import { settings } from "@/db/schema";
import { isRequestAuthenticated } from "@/lib/auth";
import { parseBlacklistKeywords } from "@/lib/quota";
import { rulesUpdateSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function serializeRules(row: ReturnType<typeof getAppSettings>) {
  const hasTelegramToken = Boolean(row.telegramBotToken?.trim());
  return {
    id: row.id,
    isEnabled: row.isEnabled,
    maxLikesPerDay: row.maxLikesPerDay,
    maxCommentsPerDay: row.maxCommentsPerDay,
    commentProbability: row.commentProbability,
    activeStartHour: row.activeStartHour,
    activeEndHour: row.activeEndHour,
    minDelaySec: row.minDelaySec,
    maxDelaySec: row.maxDelaySec,
    burstLikesMin: row.burstLikesMin,
    burstLikesMax: row.burstLikesMax,
    burstCommentsMin: row.burstCommentsMin,
    burstCommentsMax: row.burstCommentsMax,
    actionDelayMinSec: row.actionDelayMinSec,
    actionDelayMaxSec: row.actionDelayMaxSec,
    cooldownMinMinutes: row.cooldownMinMinutes,
    cooldownMaxMinutes: row.cooldownMaxMinutes,
    blacklistKeywords: parseBlacklistKeywords(row.blacklistKeywords),
    skipSponsored: row.skipSponsored,
    skipGroups: row.skipGroups,
    skipPages: row.skipPages,
    hasTelegramBotToken: hasTelegramToken,
    telegramBotTokenMasked: hasTelegramToken ? "••••••••••••••••" : "",
    telegramChatId: row.telegramChatId ?? "",
  };
}

export async function GET(req: NextRequest) {
  if (!(await isRequestAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const current = getAppSettings();
    return NextResponse.json({ rules: serializeRules(current) });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Gagal memuat aturan & filter.",
      },
      { status: 500 }
    );
  }
}

export async function PUT(req: NextRequest) {
  if (!(await isRequestAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const parsed = rulesUpdateSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ||
            "Input aturan interaksi tidak valid.",
        },
        { status: 400 }
      );
    }

    const db = getDb();
    const current = getAppSettings();
    const data = parsed.data;

    // Deduplicate blacklist keywords case-insensitively
    const seen = new Set<string>();
    const cleanKeywords: string[] = [];
    for (const kw of data.blacklistKeywords) {
      const normalized = kw.trim();
      const lower = normalized.toLowerCase();
      if (normalized && !seen.has(lower)) {
        seen.add(lower);
        cleanKeywords.push(normalized);
      }
    }

    let nextBotToken = current.telegramBotToken;
    if (data.clearTelegramBotToken) {
      nextBotToken = null;
    } else if (
      data.telegramBotToken &&
      !data.telegramBotToken.includes("•")
    ) {
      nextBotToken = data.telegramBotToken;
    }

    db.update(settings)
      .set({
        maxLikesPerDay: data.maxLikesPerDay ?? current.maxLikesPerDay,
        maxCommentsPerDay: data.maxCommentsPerDay ?? current.maxCommentsPerDay,
        commentProbability: data.commentProbability,
        activeStartHour: data.activeStartHour ?? current.activeStartHour,
        activeEndHour: data.activeEndHour ?? current.activeEndHour,
        minDelaySec: data.minDelaySec ?? data.actionDelayMinSec,
        maxDelaySec: data.maxDelaySec ?? data.actionDelayMaxSec,
        burstLikesMin: data.burstLikesMin,
        burstLikesMax: data.burstLikesMax,
        burstCommentsMin: data.burstCommentsMin,
        burstCommentsMax: data.burstCommentsMax,
        actionDelayMinSec: data.actionDelayMinSec,
        actionDelayMaxSec: data.actionDelayMaxSec,
        cooldownMinMinutes: data.cooldownMinMinutes,
        cooldownMaxMinutes: data.cooldownMaxMinutes,
        blacklistKeywords: JSON.stringify(cleanKeywords),
        skipSponsored: data.skipSponsored ?? current.skipSponsored,
        skipGroups: data.skipGroups ?? current.skipGroups,
        skipPages: data.skipPages ?? current.skipPages,
        telegramBotToken: nextBotToken,
        telegramChatId: data.telegramChatId,
      })
      .where(eq(settings.id, current.id))
      .run();

    const updated = getAppSettings();

    const activePostFilters = [
      updated.skipSponsored ? "Bersponsor" : null,
      updated.skipGroups ? "Grup" : null,
      updated.skipPages ? "Halaman" : null,
    ].filter(Boolean);

    appendActivityLog({
      level: "INFO",
      message: `Aturan & filter diperbarui (Gelombang Acak: ${updated.burstLikesMin}–${updated.burstLikesMax} Like, ${updated.burstCommentsMin}–${updated.burstCommentsMax} Komentar | Jeda: ${updated.actionDelayMinSec}–${updated.actionDelayMaxSec} dtk | Istirahat: ${updated.cooldownMinMinutes}–${updated.cooldownMaxMinutes} mnt | Peluang Komentar: ${updated.commentProbability}% | Lewati: ${activePostFilters.length > 0 ? activePostFilters.join(", ") : "Tidak ada"}).`,
    });

    return NextResponse.json({
      ok: true,
      rules: serializeRules(updated),
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Gagal menyimpan aturan interaksi.",
      },
      { status: 500 }
    );
  }
}
