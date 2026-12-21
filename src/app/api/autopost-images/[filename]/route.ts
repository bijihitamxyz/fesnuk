import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { isRequestAuthenticated } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_CONTENT_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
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
      { error: "Nama file gambar Auto-Post tidak valid." },
      { status: 400 }
    );
  }

  const imagesDir = path.resolve(process.cwd(), "data", "autopost-images");
  const fullPath = path.resolve(imagesDir, safeName);
  const imagesDirPrefix = imagesDir.endsWith(path.sep)
    ? imagesDir
    : `${imagesDir}${path.sep}`;

  if (!fullPath.startsWith(imagesDirPrefix)) {
    return NextResponse.json(
      { error: "Nama file gambar Auto-Post tidak valid." },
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
        { error: "File gambar Auto-Post tidak ditemukan." },
        { status: 404 }
      );
    }

    return NextResponse.json(
      { error: "Gagal membaca file gambar Auto-Post." },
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
