import { NextResponse, type NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { appendActivityLog, getDb } from "@/db";
import { llmConfigs, type LlmConfigRow } from "@/db/schema";
import { isRequestAuthenticated } from "@/lib/auth";
import { encryptSecret, getEncryptedFieldStatus } from "@/lib/crypto";
import { LLM_PROVIDER_PRESETS } from "@/lib/llm";
import { llmSettingsSaveSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEFAULT_PROMPT =
  "Kamu adalah teman Facebook pribadi yang ramah, santai, dan natural dalam Bahasa Indonesia sehari-hari. Buat satu komentar singkat (1 kalimat, maksimal 18 kata) yang relevan dengan isi postingan teman. Jangan terdengar seperti bot atau AI, jangan gunakan hashtag, jangan gunakan tanda kutip pembuka/penutup, dan jangan berlebihan.";

function serializeSafeLlmRow(row: LlmConfigRow) {
  const keyMeta = getEncryptedFieldStatus(row.apiKeyEncrypted);
  return {
    id: row.id,
    provider: row.provider,
    model: row.model,
    baseUrl: row.baseUrl ?? "",
    hasApiKey: keyMeta.hasValue,
    apiKeyMasked: keyMeta.maskedValue,
    systemPrompt: row.systemPrompt,
    temperature: row.temperature,
    isActive: row.isActive,
    isFallback: row.isFallback,
    fallbackAction: row.fallbackAction,
  };
}

function getOrEnsurePrimaryAndFallback() {
  const db = getDb();
  let allRows = db.select().from(llmConfigs).all();

  let primary = allRows.find((r) => r.isActive);
  if (!primary) {
    const res = db
      .insert(llmConfigs)
      .values({
        provider: "deepseek",
        model: "deepseek-chat",
        baseUrl: LLM_PROVIDER_PRESETS.deepseek.defaultBaseUrl,
        systemPrompt: DEFAULT_PROMPT,
        temperature: 0.7,
        isActive: true,
        isFallback: false,
        fallbackAction: "like_only",
      })
      .run();
    primary = db
      .select()
      .from(llmConfigs)
      .where(eq(llmConfigs.id, Number(res.lastInsertRowid)))
      .get()!;
    allRows = db.select().from(llmConfigs).all();
  }

  let fallback = allRows.find((r) => r.isFallback && r.id !== primary!.id);
  if (!fallback) {
    const res = db
      .insert(llmConfigs)
      .values({
        provider: "gemini",
        model: "gemini-2.0-flash",
        baseUrl: null,
        systemPrompt: primary.systemPrompt || DEFAULT_PROMPT,
        temperature: 0.7,
        isActive: false,
        isFallback: true,
        fallbackAction: "like_only",
      })
      .run();
    fallback = db
      .select()
      .from(llmConfigs)
      .where(eq(llmConfigs.id, Number(res.lastInsertRowid)))
      .get()!;
  }

  return { primary, fallback };
}

export async function GET(req: NextRequest) {
  if (!(await isRequestAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { primary, fallback } = getOrEnsurePrimaryAndFallback();
    return NextResponse.json({
      primary: serializeSafeLlmRow(primary),
      fallback: serializeSafeLlmRow(fallback),
      presets: LLM_PROVIDER_PRESETS,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Gagal memuat konfigurasi LLM.",
      },
      { status: 500 }
    );
  }
}

export async function PUT(req: NextRequest) {
  if (!(await isRequestAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const parsed = llmSettingsSaveSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ||
            "Konfigurasi AI / LLM tidak valid.",
        },
        { status: 400 }
      );
    }

    const db = getDb();
    const { primary: currentPrimary, fallback: currentFallback } =
      getOrEnsurePrimaryAndFallback();

    const pInput = parsed.data.primary;
    let nextPrimaryKey = currentPrimary.apiKeyEncrypted;

    if (pInput.clearApiKey) {
      nextPrimaryKey = null;
    } else if (
      pInput.apiKey &&
      pInput.apiKey.trim() &&
      !pInput.apiKey.includes("•")
    ) {
      nextPrimaryKey = encryptSecret(pInput.apiKey.trim());
    }

    // Ensure only primary row has isActive = true
    db.update(llmConfigs).set({ isActive: false }).run();

    db.update(llmConfigs)
      .set({
        provider: pInput.provider,
        model: pInput.model,
        baseUrl: pInput.baseUrl,
        apiKeyEncrypted: nextPrimaryKey,
        systemPrompt: pInput.systemPrompt,
        temperature: pInput.temperature,
        isActive: true,
        isFallback: false,
        fallbackAction: pInput.fallbackAction,
      })
      .where(eq(llmConfigs.id, currentPrimary.id))
      .run();

    if (parsed.data.fallback) {
      const fInput = parsed.data.fallback;
      let nextFallbackKey = currentFallback.apiKeyEncrypted;

      if (fInput.clearApiKey) {
        nextFallbackKey = null;
      } else if (
        fInput.apiKey &&
        fInput.apiKey.trim() &&
        !fInput.apiKey.includes("•")
      ) {
        nextFallbackKey = encryptSecret(fInput.apiKey.trim());
      }

      db.update(llmConfigs)
        .set({ isFallback: false })
        .where(eq(llmConfigs.isActive, false))
        .run();

      db.update(llmConfigs)
        .set({
          provider: fInput.provider,
          model: fInput.model,
          baseUrl: fInput.baseUrl,
          apiKeyEncrypted: nextFallbackKey,
          systemPrompt: fInput.systemPrompt || pInput.systemPrompt,
          temperature: fInput.temperature,
          isActive: false,
          isFallback: true,
          fallbackAction: "like_only",
        })
        .where(eq(llmConfigs.id, currentFallback.id))
        .run();
    }

    const updated = getOrEnsurePrimaryAndFallback();

    appendActivityLog({
      level: "INFO",
      message: `Konfigurasi AI / LLM disimpan (Utama: ${LLM_PROVIDER_PRESETS[updated.primary.provider].label} / ${updated.primary.model}, Fallback: ${updated.primary.fallbackAction}).`,
    });

    return NextResponse.json({
      ok: true,
      primary: serializeSafeLlmRow(updated.primary),
      fallback: serializeSafeLlmRow(updated.fallback),
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Gagal menyimpan konfigurasi AI / LLM.",
      },
      { status: 400 }
    );
  }
}
