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
import { decryptSecret } from "@/lib/crypto";
import { workerControlSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!(await isRequestAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const parsed = workerControlSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Aksi kontrol worker tidak valid." },
        { status: 400 }
      );
    }

    const db = getDb();
    const account = getPrimaryAccount();
    const appSettings = getAppSettings();
    const now = new Date().toISOString();

    if (parsed.data.action === "start") {
      if (!account.cookiesEncrypted) {
        return NextResponse.json(
          {
            error:
              "Cookies akun Facebook belum tersimpan. Silakan tempel JSON cookies pada menu Akun & Sesi terlebih dahulu.",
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
                : "Kunci ENCRYPTION_KEY tidak cocok dengan cookies tersimpan.",
          },
          { status: 400 }
        );
      }

      db.update(settings)
        .set({ isEnabled: true, nextRunAt: null })
        .where(eq(settings.id, appSettings.id))
        .run();

      const nextStatus =
        account.status === "RUNNING" ? "RUNNING" : ("IDLE" as const);

      db.update(accounts)
        .set({
          status: nextStatus,
          lastError: null,
          updatedAt: now,
        })
        .where(eq(accounts.id, account.id))
        .run();

      appendActivityLog({
        level: "INFO",
        message:
          "Worker diaktifkan melalui Dashboard. Memulai gelombang pertama tanpa menunggu cooldown.",
      });

      return NextResponse.json({
        ok: true,
        isEnabled: true,
        status: nextStatus,
      });
    }

    // action === "stop"
    db.update(settings)
      .set({ isEnabled: false, nextRunAt: null })
      .where(eq(settings.id, appSettings.id))
      .run();

    db.update(accounts)
      .set({
        status: "STOPPED",
        updatedAt: now,
      })
      .where(eq(accounts.id, account.id))
      .run();

    appendActivityLog({
      level: "INFO",
      message: "Worker dihentikan melalui Dashboard.",
    });

    return NextResponse.json({
      ok: true,
      isEnabled: false,
      status: "STOPPED",
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Gagal mengubah status worker.",
      },
      { status: 500 }
    );
  }
}
