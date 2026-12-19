import { NextResponse, type NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { getAppSettings, getDb, getPrimaryAccount } from "@/db";
import { activityLogs, llmConfigs } from "@/db/schema";
import { isRequestAuthenticated } from "@/lib/auth";
import { getEncryptedFieldStatus } from "@/lib/crypto";
import { LLM_PROVIDER_PRESETS } from "@/lib/llm";
import { getDailyStatsSummary, isWithinActiveHours } from "@/lib/quota";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!(await isRequestAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const db = getDb();
    const account = getPrimaryAccount();
    const appSettings = getAppSettings();
    const stats = getDailyStatsSummary();

    const recentLogs = db
      .select()
      .from(activityLogs)
      .orderBy(desc(activityLogs.id))
      .limit(15)
      .all();

    const activeLlm = db
      .select()
      .from(llmConfigs)
      .where(eq(llmConfigs.isActive, true))
      .limit(1)
      .get();

    const cookieStatus = getEncryptedFieldStatus(account.cookiesEncrypted);
    const llmKeyStatus = getEncryptedFieldStatus(activeLlm?.apiKeyEncrypted);

    return NextResponse.json({
      account: {
        id: account.id,
        name: account.name,
        status: account.status,
        fbLanguage: account.fbLanguage,
        hasCookies: cookieStatus.hasValue,
        hasProxy: Boolean(account.proxyUrl?.trim()),
        lastError: account.lastError,
        updatedAt: account.updatedAt,
      },
      worker: {
        isEnabled: appSettings.isEnabled,
        activeStartHour: appSettings.activeStartHour,
        activeEndHour: appSettings.activeEndHour,
        isWithinSchedule: isWithinActiveHours(
          appSettings.activeStartHour,
          appSettings.activeEndHour
        ),
        commentProbability: appSettings.commentProbability,
        minDelaySec: appSettings.minDelaySec,
        maxDelaySec: appSettings.maxDelaySec,
        burstLikesMin: appSettings.burstLikesMin,
        burstLikesMax: appSettings.burstLikesMax,
        burstCommentsMin: appSettings.burstCommentsMin,
        burstCommentsMax: appSettings.burstCommentsMax,
        actionDelayMinSec: appSettings.actionDelayMinSec,
        actionDelayMaxSec: appSettings.actionDelayMaxSec,
        cooldownMinMinutes: appSettings.cooldownMinMinutes,
        cooldownMaxMinutes: appSettings.cooldownMaxMinutes,
      },
      stats,
      activeLlm: activeLlm
        ? {
            provider: activeLlm.provider,
            providerLabel:
              LLM_PROVIDER_PRESETS[activeLlm.provider]?.label ??
              activeLlm.provider,
            model: activeLlm.model,
            hasApiKey: llmKeyStatus.hasValue,
            requiresApiKey:
              LLM_PROVIDER_PRESETS[activeLlm.provider]?.requiresApiKey ?? true,
            fallbackAction: activeLlm.fallbackAction,
          }
        : null,
      recentLogs,
      serverTimeIso: new Date().toISOString(),
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Gagal memuat ringkasan dashboard.",
      },
      { status: 500 }
    );
  }
}
