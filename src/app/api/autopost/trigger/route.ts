import { NextResponse, type NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import {
  appendActivityLog,
  getAppSettings,
  getDb,
  getPrimaryAccount,
} from "@/db";
import { llmConfigs, settings } from "@/db/schema";
import { isRequestAuthenticated } from "@/lib/auth";
import { decryptSecret } from "@/lib/crypto";
import { LLM_PROVIDER_PRESETS } from "@/lib/llm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!(await isRequestAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const db = getDb();
    const account = getPrimaryAccount();
    const appSettings = getAppSettings();

    if (account.status === "CHECKPOINT") {
      return NextResponse.json(
        {
          error:
            "Akun sedang dalam status CHECKPOINT. Selesaikan pemeriksaan akun di tab Akun sebelum menjalankan Auto-Post.",
        },
        { status: 400 }
      );
    }

    if (!account.cookiesEncrypted) {
      return NextResponse.json(
        {
          error:
            "Cookies akun Facebook belum tersimpan. Simpan cookies terlebih dahulu pada tab Akun.",
        },
        { status: 400 }
      );
    }

    try {
      decryptSecret(account.cookiesEncrypted);
    } catch (cryptoErr) {
      return NextResponse.json(
        {
          error:
            cryptoErr instanceof Error
              ? `Gagal mendekripsi cookies: ${cryptoErr.message}`
              : "ENCRYPTION_KEY tidak cocok dengan cookies tersimpan.",
        },
        { status: 400 }
      );
    }

    const activeLlm = db
      .select()
      .from(llmConfigs)
      .where(eq(llmConfigs.isActive, true))
      .limit(1)
      .get();

    if (!activeLlm) {
      return NextResponse.json(
        {
          error:
            "Konfigurasi AI / LLM utama belum diatur. Silakan atur di tab AI terlebih dahulu.",
        },
        { status: 400 }
      );
    }

    const preset = LLM_PROVIDER_PRESETS[activeLlm.provider];
    if (preset?.requiresApiKey && !activeLlm.apiKeyEncrypted) {
      return NextResponse.json(
        {
          error: `API Key untuk provider AI ${preset.label} belum diisi pada tab AI.`,
        },
        { status: 400 }
      );
    }

    if (!appSettings.autoPostLocation.trim()) {
      return NextResponse.json(
        { error: "Lokasi target Auto-Post belum diisi." },
        { status: 400 }
      );
    }

    db.update(settings)
      .set({ autoPostTriggerNow: true })
      .where(eq(settings.id, appSettings.id))
      .run();

    appendActivityLog({
      level: "INFO",
      message: `Pemicu manual "Posting 1x Sekarang" dikirim untuk lokasi "${appSettings.autoPostLocation}". Worker akan menjalankan 1 gelombang Auto-Post setelah giliran aktif selesai.`,
    });

    return NextResponse.json({
      ok: true,
      triggered: true,
      message:
        "Permintaan Auto-Post 1x dijadwalkan. Worker akan segera mengeksekusinya secara bergantian.",
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Gagal memicu Auto-Post manual.",
      },
      { status: 500 }
    );
  }
}
