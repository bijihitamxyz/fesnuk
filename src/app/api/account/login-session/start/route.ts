import { NextResponse, type NextRequest } from "next/server";
import { isRequestAuthenticated } from "@/lib/auth";
import { getLoginSessionManager } from "@/lib/login-session";
import { loginSessionStartSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!(await isRequestAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const manager = getLoginSessionManager();
  return NextResponse.json({
    ok: true,
    state: manager.getPublicState(),
  });
}

export async function POST(req: NextRequest) {
  if (!(await isRequestAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const parsed = loginSessionStartSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ||
            "Parameter sesi login tidak valid.",
        },
        { status: 400 }
      );
    }

    const manager = getLoginSessionManager();
    const result = await manager.startSession({
      proxyUrl: parsed.data.proxyUrl,
      fbLanguage: parsed.data.fbLanguage,
    });

    return NextResponse.json({
      ok: true,
      reused: result.reused,
      state: result.state,
    });
  } catch (err) {
    const code =
      err && typeof err === "object" && "code" in err
        ? String((err as { code?: unknown }).code)
        : "";

    if (code === "SESSION_ALREADY_ACTIVE") {
      return NextResponse.json(
        {
          error:
            err instanceof Error
              ? err.message
              : "Sesi login lain sedang aktif.",
          alreadyActive: true,
          state: getLoginSessionManager().getPublicState(),
        },
        { status: 409 }
      );
    }

    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Gagal memulai sesi login Facebook.",
      },
      { status: 500 }
    );
  }
}
