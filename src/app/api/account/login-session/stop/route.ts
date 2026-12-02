import { NextResponse, type NextRequest } from "next/server";
import { isRequestAuthenticated } from "@/lib/auth";
import { getLoginSessionManager } from "@/lib/login-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!(await isRequestAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const manager = getLoginSessionManager();
    await manager.stopSession("Sesi login ditutup secara manual oleh pengguna.");

    return NextResponse.json({
      ok: true,
      message: "Sesi browser login telah ditutup.",
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Gagal menutup sesi browser login.",
      },
      { status: 500 }
    );
  }
}
