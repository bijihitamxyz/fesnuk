import { NextResponse, type NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { appendActivityLog, getAppSettings, getDb } from "@/db";
import { autoPostHistory, settings } from "@/db/schema";
import { isRequestAuthenticated } from "@/lib/auth";
import { encryptSecret, getEncryptedFieldStatus } from "@/lib/crypto";
import {
  normalizeAutoPostCaptionStyle,
  normalizeAutoPostImageStyle,
  parseAutoPostCategories,
} from "@/lib/autopost-config";
import { DEFAULT_AUTO_POST_IMAGE_MODEL } from "@/lib/image-api";
import {
  autoPostSettingsUpdateSchema,
  autoReplySettingsPartialSchema,
  autoReplySettingsUpdateSchema,
} from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function serializeAutoPostSettings(row: ReturnType<typeof getAppSettings>) {
  const keyMeta = getEncryptedFieldStatus(row.autoPostImageApiKey);
  return {
    autoPostEnabled: row.autoPostEnabled,
    autoPostLocation: row.autoPostLocation,
    autoPostCategories: parseAutoPostCategories(row.autoPostCategories),
    autoPostCaptionStyle: normalizeAutoPostCaptionStyle(
      row.autoPostCaptionStyle
    ),
    autoPostImageStyle: normalizeAutoPostImageStyle(row.autoPostImageStyle),
    autoPostGroupUrls: row.autoPostGroupUrls ?? "",
    autoPostCooldownMinHours: row.autoPostCooldownMinHours,
    autoPostCooldownMaxHours: row.autoPostCooldownMaxHours,
    autoPostImageProvider: row.autoPostImageProvider,
    hasImageApiKey: keyMeta.hasValue,
    imageApiKeyMasked: keyMeta.maskedValue,
    autoPostImageBaseUrl: row.autoPostImageBaseUrl ?? "",
    autoPostImageModel: row.autoPostImageModel || DEFAULT_AUTO_POST_IMAGE_MODEL,
    autoPostNextRunAt: row.autoPostNextRunAt ?? null,
    autoPostTriggerNow: row.autoPostTriggerNow,
    autoReplyEnabled: row.autoReplyEnabled,
    autoReplySource: row.autoReplySource,
    autoReplyMaxPostAgeHours: row.autoReplyMaxPostAgeHours,
    autoReplyPollMinMinutes: row.autoReplyPollMinMinutes,
    autoReplyPollMaxMinutes: row.autoReplyPollMaxMinutes,
    autoReplyDelayMinMinutes: row.autoReplyDelayMinMinutes,
    autoReplyDelayMaxMinutes: row.autoReplyDelayMaxMinutes,
    autoReplyMaxPerHour: row.autoReplyMaxPerHour,
    autoReplyMaxPerDay: row.autoReplyMaxPerDay,
    autoReplyLikeOnlyChance: row.autoReplyLikeOnlyChance,
    autoReplyActiveStartHour: row.autoReplyActiveStartHour,
    autoReplyActiveEndHour: row.autoReplyActiveEndHour,
  };
}

function formatHourWib(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

function isAutoReplyOnlyBody(body: unknown): body is Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return false;
  }
  const keys = Object.keys(body);
  if (keys.length === 0) return false;
  const hasAutoReplyKey = keys.some((k) => k.startsWith("autoReply"));
  const hasAutoPostKey = keys.some(
    (k) => k.startsWith("autoPost") || k === "clearImageApiKey"
  );
  return hasAutoReplyKey && !hasAutoPostKey;
}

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

    const history = db
      .select()
      .from(autoPostHistory)
      .orderBy(desc(autoPostHistory.id))
      .limit(limit)
      .all();

    return NextResponse.json({
      settings: serializeAutoPostSettings(current),
      history,
      serverTimeIso: new Date().toISOString(),
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Gagal memuat pengaturan Auto-Post.",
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
    const db = getDb();
    const current = getAppSettings();

    if (isAutoReplyOnlyBody(body)) {
      const partialParsed = autoReplySettingsPartialSchema.safeParse(body);
      if (!partialParsed.success) {
        return NextResponse.json(
          {
            error:
              partialParsed.error.issues[0]?.message ||
              "Pengaturan Auto-Respon Komentar tidak valid.",
          },
          { status: 400 }
        );
      }

      const mergedAutoReply = autoReplySettingsUpdateSchema.safeParse({
        autoReplyEnabled:
          partialParsed.data.autoReplyEnabled ?? current.autoReplyEnabled,
        autoReplySource:
          partialParsed.data.autoReplySource ?? current.autoReplySource,
        autoReplyMaxPostAgeHours:
          partialParsed.data.autoReplyMaxPostAgeHours ??
          current.autoReplyMaxPostAgeHours,
        autoReplyPollMinMinutes:
          partialParsed.data.autoReplyPollMinMinutes ??
          current.autoReplyPollMinMinutes,
        autoReplyPollMaxMinutes:
          partialParsed.data.autoReplyPollMaxMinutes ??
          current.autoReplyPollMaxMinutes,
        autoReplyDelayMinMinutes:
          partialParsed.data.autoReplyDelayMinMinutes ??
          current.autoReplyDelayMinMinutes,
        autoReplyDelayMaxMinutes:
          partialParsed.data.autoReplyDelayMaxMinutes ??
          current.autoReplyDelayMaxMinutes,
        autoReplyMaxPerHour:
          partialParsed.data.autoReplyMaxPerHour ?? current.autoReplyMaxPerHour,
        autoReplyMaxPerDay:
          partialParsed.data.autoReplyMaxPerDay ?? current.autoReplyMaxPerDay,
        autoReplyLikeOnlyChance:
          partialParsed.data.autoReplyLikeOnlyChance ??
          current.autoReplyLikeOnlyChance,
        autoReplyActiveStartHour:
          partialParsed.data.autoReplyActiveStartHour ??
          current.autoReplyActiveStartHour,
        autoReplyActiveEndHour:
          partialParsed.data.autoReplyActiveEndHour ??
          current.autoReplyActiveEndHour,
      });

      if (!mergedAutoReply.success) {
        return NextResponse.json(
          {
            error:
              mergedAutoReply.error.issues[0]?.message ||
              "Pengaturan Auto-Respon Komentar tidak valid.",
          },
          { status: 400 }
        );
      }

      const ar = mergedAutoReply.data;
      db.update(settings)
        .set({
          autoReplyEnabled: ar.autoReplyEnabled,
          autoReplySource: ar.autoReplySource,
          autoReplyMaxPostAgeHours: ar.autoReplyMaxPostAgeHours,
          autoReplyPollMinMinutes: ar.autoReplyPollMinMinutes,
          autoReplyPollMaxMinutes: ar.autoReplyPollMaxMinutes,
          autoReplyDelayMinMinutes: ar.autoReplyDelayMinMinutes,
          autoReplyDelayMaxMinutes: ar.autoReplyDelayMaxMinutes,
          autoReplyMaxPerHour: ar.autoReplyMaxPerHour,
          autoReplyMaxPerDay: ar.autoReplyMaxPerDay,
          autoReplyLikeOnlyChance: ar.autoReplyLikeOnlyChance,
          autoReplyActiveStartHour: ar.autoReplyActiveStartHour,
          autoReplyActiveEndHour: ar.autoReplyActiveEndHour,
        })
        .where(eq(settings.id, current.id))
        .run();

      const updated = getAppSettings();
      const sourceLabel =
        updated.autoReplySource === "autopost_and_profile"
          ? "Auto-Post + Profil terbaru"
          : "Auto-Post saja";

      appendActivityLog({
        level: "INFO",
        message: `Pengaturan Auto-Respon Komentar diperbarui (Status: ${updated.autoReplyEnabled ? "Aktif" : "Nonaktif"} | Sumber: ${sourceLabel} | Umur maks: ${updated.autoReplyMaxPostAgeHours}j | Poll: ${updated.autoReplyPollMinMinutes}–${updated.autoReplyPollMaxMinutes}m | Tunda: ${updated.autoReplyDelayMinMinutes}–${updated.autoReplyDelayMaxMinutes}m | Kuota: ${updated.autoReplyMaxPerHour}/jam, ${updated.autoReplyMaxPerDay}/hari | Like-only: ${updated.autoReplyLikeOnlyChance}% | Aktif: ${formatHourWib(updated.autoReplyActiveStartHour)}–${formatHourWib(updated.autoReplyActiveEndHour)} WIB).`,
      });

      return NextResponse.json({
        ok: true,
        settings: serializeAutoPostSettings(updated),
      });
    }

    const parsed = autoPostSettingsUpdateSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ||
            "Pengaturan Auto-Post tidak valid.",
        },
        { status: 400 }
      );
    }

    const data = parsed.data;

    const mergedAutoReply = autoReplySettingsUpdateSchema.safeParse({
      autoReplyEnabled: data.autoReplyEnabled ?? current.autoReplyEnabled,
      autoReplySource: data.autoReplySource ?? current.autoReplySource,
      autoReplyMaxPostAgeHours:
        data.autoReplyMaxPostAgeHours ?? current.autoReplyMaxPostAgeHours,
      autoReplyPollMinMinutes:
        data.autoReplyPollMinMinutes ?? current.autoReplyPollMinMinutes,
      autoReplyPollMaxMinutes:
        data.autoReplyPollMaxMinutes ?? current.autoReplyPollMaxMinutes,
      autoReplyDelayMinMinutes:
        data.autoReplyDelayMinMinutes ?? current.autoReplyDelayMinMinutes,
      autoReplyDelayMaxMinutes:
        data.autoReplyDelayMaxMinutes ?? current.autoReplyDelayMaxMinutes,
      autoReplyMaxPerHour:
        data.autoReplyMaxPerHour ?? current.autoReplyMaxPerHour,
      autoReplyMaxPerDay: data.autoReplyMaxPerDay ?? current.autoReplyMaxPerDay,
      autoReplyLikeOnlyChance:
        data.autoReplyLikeOnlyChance ?? current.autoReplyLikeOnlyChance,
      autoReplyActiveStartHour:
        data.autoReplyActiveStartHour ?? current.autoReplyActiveStartHour,
      autoReplyActiveEndHour:
        data.autoReplyActiveEndHour ?? current.autoReplyActiveEndHour,
    });

    if (!mergedAutoReply.success) {
      return NextResponse.json(
        {
          error:
            mergedAutoReply.error.issues[0]?.message ||
            "Pengaturan Auto-Respon Komentar tidak valid.",
        },
        { status: 400 }
      );
    }

    const ar = mergedAutoReply.data;

    let nextEncryptedKey = current.autoPostImageApiKey;
    if (data.clearImageApiKey) {
      nextEncryptedKey = null;
    } else if (
      data.autoPostImageApiKey &&
      data.autoPostImageApiKey.trim() &&
      !data.autoPostImageApiKey.includes("•")
    ) {
      nextEncryptedKey = encryptSecret(data.autoPostImageApiKey.trim());
    }

    if (
      data.autoPostImageProvider === "openai" &&
      !nextEncryptedKey
    ) {
      return NextResponse.json(
        {
          error:
            "API Key wajib diisi saat memilih generator foto OpenAI (BYOK).",
        },
        { status: 400 }
      );
    }

    if (
      data.autoPostImageProvider === "custom" &&
      !data.autoPostImageBaseUrl
    ) {
      return NextResponse.json(
        {
          error:
            "Endpoint URL gambar kustom wajib diisi saat memilih provider Custom (BYOK).",
        },
        { status: 400 }
      );
    }

    let nextRunAt = current.autoPostNextRunAt;
    if (!data.autoPostEnabled) {
      nextRunAt = null;
    } else if (!current.autoPostEnabled && data.autoPostEnabled) {
      // Newly enabled: clear nextRunAt so worker executes first wave when free
      nextRunAt = null;
    }

    const nextCategories = data.autoPostCategories
      ? parseAutoPostCategories(data.autoPostCategories)
      : parseAutoPostCategories(current.autoPostCategories);
    const nextCaptionStyle =
      data.autoPostCaptionStyle ??
      normalizeAutoPostCaptionStyle(current.autoPostCaptionStyle);
    const nextImageStyle =
      data.autoPostImageStyle ??
      normalizeAutoPostImageStyle(current.autoPostImageStyle);

    db.update(settings)
      .set({
        autoPostEnabled: data.autoPostEnabled,
        autoPostLocation: data.autoPostLocation,
        autoPostCategories: JSON.stringify(nextCategories),
        autoPostCaptionStyle: nextCaptionStyle,
        autoPostImageStyle: nextImageStyle,
        autoPostGroupUrls: data.autoPostGroupUrls,
        autoPostCooldownMinHours: data.autoPostCooldownMinHours,
        autoPostCooldownMaxHours: data.autoPostCooldownMaxHours,
        autoPostImageProvider: data.autoPostImageProvider,
        autoPostImageApiKey: nextEncryptedKey,
        autoPostImageBaseUrl: data.autoPostImageBaseUrl,
        autoPostImageModel: data.autoPostImageModel,
        autoPostNextRunAt: nextRunAt,
        autoReplyEnabled: ar.autoReplyEnabled,
        autoReplySource: ar.autoReplySource,
        autoReplyMaxPostAgeHours: ar.autoReplyMaxPostAgeHours,
        autoReplyPollMinMinutes: ar.autoReplyPollMinMinutes,
        autoReplyPollMaxMinutes: ar.autoReplyPollMaxMinutes,
        autoReplyDelayMinMinutes: ar.autoReplyDelayMinMinutes,
        autoReplyDelayMaxMinutes: ar.autoReplyDelayMaxMinutes,
        autoReplyMaxPerHour: ar.autoReplyMaxPerHour,
        autoReplyMaxPerDay: ar.autoReplyMaxPerDay,
        autoReplyLikeOnlyChance: ar.autoReplyLikeOnlyChance,
        autoReplyActiveStartHour: ar.autoReplyActiveStartHour,
        autoReplyActiveEndHour: ar.autoReplyActiveEndHour,
      })
      .where(eq(settings.id, current.id))
      .run();

    const updated = getAppSettings();
    const activeCatCount = nextCategories.filter((c) => c.enabled).length;

    appendActivityLog({
      level: "INFO",
      message: `Pengaturan Auto-Post diperbarui (Status: ${updated.autoPostEnabled ? "Aktif" : "Nonaktif"} | Lokasi: ${updated.autoPostLocation} | Kategori aktif: ${activeCatCount}/${nextCategories.length} | Gaya: ${nextCaptionStyle}/${nextImageStyle} | Jeda: ${updated.autoPostCooldownMinHours}–${updated.autoPostCooldownMaxHours} jam | Foto: ${updated.autoPostImageProvider}${updated.autoPostImageProvider !== "pollinations" ? ` / ${updated.autoPostImageModel}` : ""}).`,
    });

    return NextResponse.json({
      ok: true,
      settings: serializeAutoPostSettings(updated),
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Gagal menyimpan pengaturan Auto-Post.",
      },
      { status: 500 }
    );
  }
}
