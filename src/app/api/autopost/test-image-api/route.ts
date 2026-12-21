import { NextResponse, type NextRequest } from "next/server";
import { getAppSettings } from "@/db";
import { isRequestAuthenticated } from "@/lib/auth";
import { decryptSecret } from "@/lib/crypto";
import {
  extractModelIdsFromPayload,
  extractRemoteApiError,
  formatFetchFailure,
  normalizeImageApiUrls,
} from "@/lib/image-api";
import { autoPostTestImageApiRequestSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TEST_REQUEST_TIMEOUT_MS = 15_000;
const MODEL_PROBE_TIMEOUT_MS = 8_000;

export async function POST(req: NextRequest) {
  if (!(await isRequestAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const parsed = autoPostTestImageApiRequestSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          ok: false,
          message:
            parsed.error.issues[0]?.message ||
            "Parameter tes koneksi API gambar tidak valid.",
          latencyMs: 0,
          modelFound: false,
        },
        { status: 400 }
      );
    }

    const { provider, endpointUrl, apiKey, model, ignoreSavedKey } =
      parsed.data;

    if (provider === "pollinations") {
      return NextResponse.json(
        {
          ok: false,
          message:
            "Tes koneksi BYOK hanya berlaku untuk provider OpenAI atau Custom Endpoint.",
          latencyMs: 0,
          modelFound: false,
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
          message:
            "API Key OpenAI belum diisi dan belum ada key tersimpan di database.",
          latencyMs: 0,
          modelFound: false,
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
          message:
            err instanceof Error
              ? err.message
              : "URL endpoint gambar tidak valid.",
          latencyMs: 0,
          modelFound: false,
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
    let modelsRes: Response;
    try {
      modelsRes = await fetch(urls.modelsUrl, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(TEST_REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      return NextResponse.json(
        {
          ok: false,
          message: formatFetchFailure(err, TEST_REQUEST_TIMEOUT_MS / 1000),
          latencyMs: Date.now() - startedAt,
          modelFound: false,
        },
        { status: 400 }
      );
    }

    const latencyMs = Date.now() - startedAt;
    const rawBody = await modelsRes.text().catch(() => "");

    if (modelsRes.ok) {
      let modelIds: string[] = [];
      try {
        modelIds = extractModelIdsFromPayload(JSON.parse(rawBody));
      } catch {
        modelIds = [];
      }

      const targetModel = model?.trim() || "";
      if (!targetModel) {
        return NextResponse.json({
          ok: true,
          message: `Koneksi & API Key valid (${modelIds.length} model tersedia).`,
          latencyMs,
          modelFound: false,
        });
      }

      const lowerTarget = targetModel.toLowerCase();
      const matchedInList = modelIds.some(
        (id) => id === targetModel || id.toLowerCase() === lowerTarget
      );

      if (matchedInList) {
        return NextResponse.json({
          ok: true,
          message: `Koneksi valid! API Key aktif dan model "${targetModel}" tersedia (${modelIds.length} model terdeteksi).`,
          latencyMs,
          modelFound: true,
        });
      }

      // Secondary lightweight check: some gateways support GET /models/<id> even if hidden from list
      try {
        const singleRes = await fetch(
          `${urls.modelsUrl}/${encodeURIComponent(targetModel)}`,
          {
            method: "GET",
            headers,
            signal: AbortSignal.timeout(MODEL_PROBE_TIMEOUT_MS),
          }
        );
        if (singleRes.ok) {
          return NextResponse.json({
            ok: true,
            message: `Koneksi valid! API Key aktif dan model "${targetModel}" terverifikasi.`,
            latencyMs: Date.now() - startedAt,
            modelFound: true,
          });
        }
      } catch {
        // Ignore secondary probe errors; auth already succeeded on /models
      }

      return NextResponse.json({
        ok: true,
        message: `API Key valid (${modelIds.length} model ditemukan), namun model "${targetModel}" tidak tercantum di daftar /models.`,
        latencyMs,
        modelFound: false,
      });
    }

    const apiError = extractRemoteApiError(
      modelsRes.status,
      modelsRes.statusText,
      rawBody
    );

    // Some custom OpenAI-compatible gateways only expose /images/generations and return 404/405 on /models
    if (modelsRes.status === 404 || modelsRes.status === 405) {
      try {
        const probeRes = await fetch(urls.generationsUrl, {
          method: "OPTIONS",
          headers,
          signal: AbortSignal.timeout(MODEL_PROBE_TIMEOUT_MS),
        });
        const totalLatency = Date.now() - startedAt;

        if (probeRes.status === 401 || probeRes.status === 403) {
          const probeBody = await probeRes.text().catch(() => "");
          return NextResponse.json(
            {
              ok: false,
              message: extractRemoteApiError(
                probeRes.status,
                probeRes.statusText,
                probeBody
              ),
              latencyMs: totalLatency,
              modelFound: false,
            },
            { status: 400 }
          );
        }

        if (probeRes.status < 500 && probeRes.status !== 404) {
          return NextResponse.json({
            ok: true,
            message: `Endpoint /images/generations tercapai, namun server tidak menyediakan daftar /models (${apiError}).`,
            latencyMs: totalLatency,
            modelFound: false,
          });
        }
      } catch {
        // Fall through to report original /models error
      }
    }

    return NextResponse.json(
      {
        ok: false,
        message: apiError,
        latencyMs,
        modelFound: false,
      },
      { status: 400 }
    );
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        message:
          err instanceof Error
            ? err.message
            : "Gagal melakukan tes koneksi API gambar.",
        latencyMs: 0,
        modelFound: false,
      },
      { status: 500 }
    );
  }
}
