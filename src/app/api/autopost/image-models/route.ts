import { NextResponse, type NextRequest } from "next/server";
import { getAppSettings } from "@/db";
import { isRequestAuthenticated } from "@/lib/auth";
import { decryptSecret } from "@/lib/crypto";
import {
  extractModelIdsFromPayload,
  extractRemoteApiError,
  formatFetchFailure,
  normalizeImageApiUrls,
  sortImageModels,
} from "@/lib/image-api";
import { autoPostImageModelsRequestSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FETCH_MODELS_TIMEOUT_MS = 15_000;

export async function POST(req: NextRequest) {
  if (!(await isRequestAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const parsed = autoPostImageModelsRequestSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          ok: false,
          error:
            parsed.error.issues[0]?.message ||
            "Parameter pengambilan daftar model tidak valid.",
        },
        { status: 400 }
      );
    }

    const { provider, endpointUrl, apiKey, ignoreSavedKey } = parsed.data;

    if (provider === "pollinations") {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Pengambilan daftar model hanya tersedia untuk provider OpenAI atau Custom Endpoint (BYOK).",
        },
        { status: 400 }
      );
    }

    let resolvedKey: string | null = null;
    const rawKey = apiKey?.trim() || "";
    if (rawKey && !rawKey.includes("•")) {
      resolvedKey = rawKey;
    } else if (!ignoreSavedKey) {
      const savedEncrypted = getAppSettings().autoPostImageApiKey;
      if (savedEncrypted) {
        resolvedKey = decryptSecret(savedEncrypted);
      }
    }

    if (provider === "openai" && !resolvedKey) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "API Key OpenAI belum diisi dan belum ada key tersimpan di database.",
        },
        { status: 400 }
      );
    }

    let urls: ReturnType<typeof normalizeImageApiUrls>;
    try {
      urls = normalizeImageApiUrls(provider, endpointUrl);
    } catch (err) {
      return NextResponse.json(
        {
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : "URL endpoint gambar tidak valid.",
        },
        { status: 400 }
      );
    }

    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (resolvedKey) {
      headers.Authorization = `Bearer ${resolvedKey}`;
    }

    const startedAt = Date.now();
    let response: Response;
    try {
      response = await fetch(urls.modelsUrl, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(FETCH_MODELS_TIMEOUT_MS),
      });
    } catch (err) {
      return NextResponse.json(
        {
          ok: false,
          error: formatFetchFailure(err, FETCH_MODELS_TIMEOUT_MS / 1000),
          modelsUrl: urls.modelsUrl,
          latencyMs: Date.now() - startedAt,
        },
        { status: 502 }
      );
    }

    const latencyMs = Date.now() - startedAt;
    const rawBody = await response.text().catch(() => "");

    if (!response.ok) {
      return NextResponse.json(
        {
          ok: false,
          error: extractRemoteApiError(
            response.status,
            response.statusText,
            rawBody
          ),
          modelsUrl: urls.modelsUrl,
          latencyMs,
        },
        { status: 400 }
      );
    }

    let jsonPayload: unknown;
    try {
      jsonPayload = JSON.parse(rawBody);
    } catch {
      return NextResponse.json(
        {
          ok: false,
          error: "Respons endpoint /models bukan JSON yang valid.",
          modelsUrl: urls.modelsUrl,
          latencyMs,
        },
        { status: 502 }
      );
    }

    const extractedIds = extractModelIdsFromPayload(jsonPayload);
    const sorted = sortImageModels(extractedIds);

    return NextResponse.json({
      ok: true,
      models: sorted.models,
      imageModels: sorted.imageModels,
      otherModels: sorted.otherModels,
      total: sorted.models.length,
      imageCount: sorted.imageModels.length,
      modelsUrl: urls.modelsUrl,
      latencyMs,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : "Gagal mengambil daftar model dari API.",
      },
      { status: 500 }
    );
  }
}
