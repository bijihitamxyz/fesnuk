import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { isRequestAuthenticated } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_CONTENT_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ filename: string }> }
) {
  if (!(await isRequestAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { filename } = await context.params;
  const safeName = path.basename(filename);
  const ext = path.extname(safeName).toLowerCase();
  const contentType = ALLOWED_CONTENT_TYPES[ext];

  if (
    !safeName ||
    safeName !== filename ||
    safeName.includes("..") ||
    safeName.includes("\0") ||
    !contentType ||
    !/^[a-zA-Z0-9._-]+$/.test(safeName)
  ) {
    return NextResponse.json(
      { error: "Nama file screenshot tidak valid." },
      { status: 400 }
    );
  }

  const screenshotsDir = path.resolve(process.cwd(), "public", "screenshots");
  const fullPath = path.resolve(screenshotsDir, safeName);
  const screenshotsDirPrefix = screenshotsDir.endsWith(path.sep)
    ? screenshotsDir
    : `${screenshotsDir}${path.sep}`;

  if (!fullPath.startsWith(screenshotsDirPrefix)) {
    return NextResponse.json(
      { error: "Nama file screenshot tidak valid." },
      { status: 400 }
    );
  }

  let buffer: Buffer;
  try {
    buffer = await fs.readFile(fullPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR") {
      return NextResponse.json(
        { error: "File screenshot tidak ditemukan." },
        { status: 404 }
      );
    }

    return NextResponse.json(
      { error: "Gagal membaca file screenshot." },
      { status: 500 }
    );
  }

  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "no-store",
    },
  });
}
