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
import { autoPostSettingsUpdateSchema } from "@/lib/validators";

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
  };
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

    const db = getDb();
    const current = getAppSettings();
    const data = parsed.data;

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
