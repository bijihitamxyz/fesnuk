import { NextResponse, type NextRequest } from "next/server";
import { isRequestAuthenticated } from "@/lib/auth";
import { sendTelegramAlert } from "@/lib/telegram";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!(await isRequestAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = (await req.json().catch(() => ({}))) as {
      telegramBotToken?: string;
      telegramChatId?: string;
    };

    const overrideToken =
      body.telegramBotToken && !body.telegramBotToken.includes("•")
        ? body.telegramBotToken.trim()
        : undefined;
    const overrideChatId = body.telegramChatId?.trim() || undefined;

    const result = await sendTelegramAlert(
      "✅ [Test Koneksi] Notifikasi Telegram FB Auto-Interaksi Personal berhasil terhubung.",
      {
        botToken: overrideToken,
        chatId: overrideChatId,
      }
    );

    if (!result.sent) {
      return NextResponse.json(
        { ok: false, error: result.error || "Gagal mengirim pesan Telegram." },
        { status: 400 }
      );
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : "Terjadi kesalahan saat menguji Telegram.",
      },
      { status: 500 }
    );
  }
}
