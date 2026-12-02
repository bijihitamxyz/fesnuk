import fs from "node:fs";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { isRequestAuthenticated } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ filename: string }> }
) {
  if (!(await isRequestAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { filename } = await context.params;
  const safeName = path.basename(filename);

  if (
    !safeName ||
    safeName !== filename ||
    !/^[a-zA-Z0-9._-]+\.(png|jpg|jpeg|webp)$/i.test(safeName)
  ) {
    return NextResponse.json(
      { error: "Nama file screenshot tidak valid." },
      { status: 400 }
    );
  }

  const screenshotsDir = path.resolve(process.cwd(), "public", "screenshots");
  const fullPath = path.resolve(screenshotsDir, safeName);

  if (!fullPath.startsWith(screenshotsDir) || !fs.existsSync(fullPath)) {
    return NextResponse.json(
      { error: "File screenshot tidak ditemukan." },
      { status: 404 }
    );
  }

  const buffer = fs.readFileSync(fullPath);
  const ext = path.extname(safeName).toLowerCase();
  const contentType =
    ext === ".jpg" || ext === ".jpeg"
      ? "image/jpeg"
      : ext === ".webp"
        ? "image/webp"
        : "image/png";

  return new NextResponse(buffer, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "private, max-age=3600",
    },
  });
}
