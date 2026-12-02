import { NextResponse, type NextRequest } from "next/server";
import {
  createSessionToken,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  shouldUseSecureCookie,
  verifyPasswordInput,
} from "@/lib/auth";
import { loginSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const parsed = loginSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message || "Input password tidak valid.",
        },
        { status: 400 }
      );
    }

    const isValid = await verifyPasswordInput(parsed.data.password);
    if (!isValid) {
      return NextResponse.json(
        { error: "Password dashboard salah." },
        { status: 401 }
      );
    }

    const token = await createSessionToken();
    const res = NextResponse.json({ ok: true });

    res.cookies.set({
      name: SESSION_COOKIE_NAME,
      value: token,
      httpOnly: true,
      sameSite: "lax",
      secure: shouldUseSecureCookie(req),
      path: "/",
      maxAge: SESSION_TTL_SECONDS,
    });

    return res;
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Gagal memproses autentikasi dashboard.",
      },
      { status: 500 }
    );
  }
}
