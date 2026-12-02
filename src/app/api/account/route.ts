import { NextResponse, type NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import {
  appendActivityLog,
  getAppSettings,
  getDb,
  getPrimaryAccount,
} from "@/db";
import { accounts, settings } from "@/db/schema";
import { isRequestAuthenticated } from "@/lib/auth";
import { parseAndNormalizeFacebookCookies } from "@/lib/cookies";
import { encryptSecret, getEncryptedFieldStatus } from "@/lib/crypto";
import { accountUpdateSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function serializeSafeAccount(account: ReturnType<typeof getPrimaryAccount>) {
  const cookieMeta = getEncryptedFieldStatus(account.cookiesEncrypted);
  return {
    id: account.id,
    name: account.name,
    hasCookies: cookieMeta.hasValue,
    cookiesMasked: cookieMeta.maskedValue,
    proxyUrl: account.proxyUrl ?? "",
    fbLanguage: account.fbLanguage,
    status: account.status,
    lastError: account.lastError,
    updatedAt: account.updatedAt,
  };
}

export async function GET(req: NextRequest) {
  if (!(await isRequestAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const account = getPrimaryAccount();
    return NextResponse.json({ account: serializeSafeAccount(account) });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Gagal memuat data akun.",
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
    const parsed = accountUpdateSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ||
            "Input konfigurasi akun tidak valid.",
        },
        { status: 400 }
      );
    }

    const db = getDb();
    const current = getPrimaryAccount();
    const appSettings = getAppSettings();
    const now = new Date().toISOString();

    let nextCookiesEncrypted = current.cookiesEncrypted;
    let nextStatus = current.status;
    let nextLastError = current.lastError;
    let importedCookieCount: number | null = null;

    const rawCookiesTrimmed = parsed.data.cookiesJson.trim();

    if (parsed.data.clearCookies) {
      nextCookiesEncrypted = null;
      nextStatus = "STOPPED";
      nextLastError = null;
      db.update(settings)
        .set({ isEnabled: false })
        .where(eq(settings.id, appSettings.id))
        .run();
    } else if (rawCookiesTrimmed && !rawCookiesTrimmed.includes("•")) {
      const normalized = parseAndNormalizeFacebookCookies(rawCookiesTrimmed);
      importedCookieCount = normalized.length;
      nextCookiesEncrypted = encryptSecret(JSON.stringify(normalized));

      if (current.status === "CHECKPOINT" || current.status === "ERROR") {
        nextStatus = appSettings.isEnabled ? "IDLE" : "STOPPED";
        nextLastError = null;
      }
    }

    db.update(accounts)
      .set({
        name: parsed.data.name,
        cookiesEncrypted: nextCookiesEncrypted,
        proxyUrl: parsed.data.proxyUrl,
        fbLanguage: parsed.data.fbLanguage,
        status: nextStatus,
        lastError: nextLastError,
        updatedAt: now,
      })
      .where(eq(accounts.id, current.id))
      .run();

    const updated = getPrimaryAccount();

    appendActivityLog({
      level: "INFO",
      message: parsed.data.clearCookies
        ? "Cookies sesi Facebook dihapus dan worker dihentikan."
        : importedCookieCount !== null
          ? `Konfigurasi akun diperbarui (${importedCookieCount} item cookie dienkripsi AES-256-GCM, bahasa: ${updated.fbLanguage.toUpperCase()}).`
          : `Pengaturan profil/proxy akun diperbarui (bahasa: ${updated.fbLanguage.toUpperCase()}).`,
    });

    return NextResponse.json({
      ok: true,
      importedCookieCount,
      account: serializeSafeAccount(updated),
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Gagal menyimpan konfigurasi akun.",
      },
      { status: 400 }
    );
  }
}
