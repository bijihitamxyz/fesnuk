import "dotenv/config";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { eq } from "drizzle-orm";
import {
  appendActivityLog,
  getAppSettings,
  getDb,
  getPrimaryAccount,
} from "@/db";
import { accounts, interactedPosts, settings } from "@/db/schema";
import { parseAndNormalizeFacebookCookies } from "@/lib/cookies";
import { decryptSecret } from "@/lib/crypto";
import { generateComment } from "@/lib/llm";
import {
  applyPlaywrightStealth,
  buildChromiumLaunchOptions,
  buildStealthContextOptions,
  resolvePlaywrightHeadless,
} from "@/lib/playwright-stealth";
import { parseBlacklistKeywords } from "@/lib/quota";
import { computeBurstTargets } from "@/lib/rhythm";
import { sendTelegramAlert } from "@/lib/telegram";
import {
  captureWorkerScreenshot,
  classifyFeedPost,
  detectCheckpointOrRestriction,
  extractVisibleFeedPosts,
  inspectFeedDomCandidates,
  parsePlaywrightProxy,
  performHumanCommentOnArticle,
  performLikeOnArticle,
  randomInt,
  scrollFeedNaturally,
  sleep,
  type FeedRejectionStats,
} from "./facebook";
import { runAutoPostWave } from "./autopost";
import {
  computeNextReplyPollAtMs,
  deferDueRepliesOutsideActiveHours,
  getAutoReplyQuotaStatus,
  getNextPendingReplyTimestampMs,
  hasDueReplyReadyNow,
  isWithinWibActiveHours,
  runAutoReplyDispatchPhase,
  runAutoReplyScanPhase,
} from "./reply";
import { acquireWorkerLock, releaseWorkerLock } from "./lockfile";

const BASE_SCROLL_ROUNDS_PER_CYCLE = 7;
const MAX_SCROLL_ROUNDS_CAP = 40;
const SCHEDULER_CHECK_MIN_MS = 10_000;
const SCHEDULER_CHECK_MAX_MS = 20_000;
const CONTROL_POLL_INTERVAL_MS = 2_000;
const FEED_RENDER_WAIT_TIMEOUT_MS = 12_000;
const FEED_POST_ACTION_SELECTOR = [
  '[role="main"] [aria-label*="Like" i]',
  '[role="main"] [aria-label*="Suka" i]',
  '[role="main"] [aria-label*="Comment" i]',
  '[role="main"] [aria-label*="Komentar" i]',
  '[role="main"] [data-ad-rendering-role="like_button"]',
].join(", ");
const WORKER_LOCK_PATH = path.resolve(process.cwd(), "data", "worker.lock");

let isCycleRunning = false;
let shuttingDown = false;
let activeBrowser: Browser | null = null;
let lastKnownEnabled = false;
let lastKnownAutoPostEnabled = false;
let lastKnownAutoReplyEnabled = false;
let pendingImmediateStart = false;
let lastCycleKind: "feed" | "autopost" | "reply" | null = null;
let hasAcquiredWorkerLock = false;
let nextRunAt: number | null = null;
let nextReplyPollAt: number | null = null;
let schedulerTimer: ReturnType<typeof setTimeout> | null = null;
let controlPollerTimer: ReturnType<typeof setInterval> | null = null;

function setNextRunAt(timestampMs: number | null): void {
  nextRunAt = timestampMs;
  const db = getDb();
  const appSettings = getAppSettings();
  db.update(settings)
    .set({
      nextRunAt:
        timestampMs !== null ? new Date(timestampMs).toISOString() : null,
    })
    .where(eq(settings.id, appSettings.id))
    .run();
}

function scheduleRandomCooldown(
  appSettings: ReturnType<typeof getAppSettings>,
  minFloorMinutes = 0
): number {
  const rolledMinutes = randomInt(
    appSettings.cooldownMinMinutes,
    appSettings.cooldownMaxMinutes
  );
  const cooldownMinutes = Math.max(minFloorMinutes, rolledMinutes);
  setNextRunAt(Date.now() + cooldownMinutes * 60_000);
  return cooldownMinutes;
}

function updateAccountStatus(
  status: "IDLE" | "RUNNING" | "STOPPED" | "CHECKPOINT" | "ERROR",
  lastError: string | null = null
): void {
  const db = getDb();
  const account = getPrimaryAccount();
  db.update(accounts)
    .set({
      status,
      lastError,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(accounts.id, account.id))
    .run();
}

async function interruptibleDelay(totalSec: number): Promise<boolean> {
  const endAt = Date.now() + totalSec * 1000;
  while (Date.now() < endAt) {
    if (shuttingDown || !getAppSettings().isEnabled) {
      return false;
    }
    await sleep(1000);
  }
  return !shuttingDown && getAppSettings().isEnabled;
}

async function triggerCheckpointEmergencyStop(
  page: Page,
  reason: string
): Promise<void> {
  setNextRunAt(null);
  nextReplyPollAt = null;
  const db = getDb();
  const appSettings = getAppSettings();
  const account = getPrimaryAccount();
  const screenshotPath = await captureWorkerScreenshot(page, "checkpoint");

  // Disable worker, auto-post & auto-reply immediately without retry
  db.update(settings)
    .set({
      isEnabled: false,
      autoPostEnabled: false,
      autoPostTriggerNow: false,
      autoPostNextRunAt: null,
      autoReplyEnabled: false,
    })
    .where(eq(settings.id, appSettings.id))
    .run();

  db.update(accounts)
    .set({
      status: "CHECKPOINT",
      lastError: reason,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(accounts.id, account.id))
    .run();

  appendActivityLog({
    level: "CHECKPOINT",
    message: `WORKER DIHENTIKAN SEKETIKA: ${reason}`,
    screenshotPath,
  });

  await sendTelegramAlert(
    `🚨 [CHECKPOINT / KEAMANAN AKUN]\nAkun: ${account.name}\nAlasan: ${reason}\nStatus: Worker dihentikan otomatis tanpa retry. Silakan periksa dashboard.`
  );
}

function recordPostInteraction(params: {
  postUrl: string;
  postSnippet: string;
  action: "LIKE" | "LIKE_AND_COMMENT" | "SKIPPED";
  commentText?: string | null;
}): void {
  const db = getDb();
  db.insert(interactedPosts)
    .values({
      postUrl: params.postUrl,
      postSnippet: params.postSnippet.slice(0, 240) || null,
      action: params.action,
      commentText: params.commentText ?? null,
      createdAt: new Date().toISOString(),
    })
    .onConflictDoNothing()
    .run();
}

function hasAlreadyInteracted(postUrl: string): boolean {
  const db = getDb();
  const existing = db
    .select({ id: interactedPosts.id })
    .from(interactedPosts)
    .where(eq(interactedPosts.postUrl, postUrl))
    .limit(1)
    .get();
  return Boolean(existing);
}

function findMatchedBlacklistKeyword(
  postText: string,
  blacklist: string[]
): string | null {
  const lower = postText.toLowerCase();
  for (const kw of blacklist) {
    const clean = kw.trim().toLowerCase();
    if (clean && lower.includes(clean)) {
      return kw;
    }
  }
  return null;
}

async function executeFeedCycle(triggerSource: string): Promise<void> {
  if (isCycleRunning || shuttingDown) return;
  isCycleRunning = true;

  let context: BrowserContext | null = null;
  let page: Page | null = null;

  try {
    const appSettings = getAppSettings();
    const account = getPrimaryAccount();

    if (!appSettings.isEnabled) {
      setNextRunAt(null);
      if (account.status === "RUNNING" || account.status === "IDLE") {
        updateAccountStatus("STOPPED", account.lastError);
      }
      return;
    }

    if (account.status === "CHECKPOINT") {
      setNextRunAt(null);
      return;
    }

    if (!account.cookiesEncrypted) {
      setNextRunAt(null);
      const db = getDb();
      db.update(settings)
        .set({ isEnabled: false })
        .where(eq(settings.id, appSettings.id))
        .run();
      updateAccountStatus(
        "ERROR",
        "Cookies Facebook belum dikonfigurasi pada halaman Akun & Sesi."
      );
      appendActivityLog({
        level: "ERROR",
        message:
          "Worker tidak dapat berjalan karena cookies akun belum tersimpan.",
      });
      return;
    }

    const { targetLikes, targetComments } = computeBurstTargets({
      burstLikesMin: appSettings.burstLikesMin,
      burstLikesMax: appSettings.burstLikesMax,
      burstCommentsMin: appSettings.burstCommentsMin,
      burstCommentsMax: appSettings.burstCommentsMax,
      rollInt: randomInt,
    });

    if (targetLikes <= 0) {
      const cooldownMinutes = scheduleRandomCooldown(appSettings);
      appendActivityLog({
        level: "INFO",
        message: `Gelombang selesai: 0/0 Like, 0/0 Komentar. Istirahat acak ${cooldownMinutes} menit...`,
      });
      if (
        getAppSettings().isEnabled &&
        getPrimaryAccount().status !== "CHECKPOINT"
      ) {
        updateAccountStatus("IDLE", null);
      }
      return;
    }

    setNextRunAt(null);

    const decryptedCookiesJson = decryptSecret(account.cookiesEncrypted);
    const normalizedCookies =
      parseAndNormalizeFacebookCookies(decryptedCookiesJson);
    const proxyConfig = parsePlaywrightProxy(account.proxyUrl);

    const headlessResolution = resolvePlaywrightHeadless({
      defaultHeadless: false,
    });
    const headless = headlessResolution.headless;
    if (
      headlessResolution.fallbackToHeadless &&
      headlessResolution.fallbackReason
    ) {
      console.warn(`[fb-worker] ${headlessResolution.fallbackReason}`);
    }

    updateAccountStatus("RUNNING", null);
    appendActivityLog({
      level: "INFO",
      message: `Memulai gelombang beranda (${triggerSource}, target acak: ${targetLikes} Like / ${targetComments} Komentar, mode headless=${String(headless)}${headlessResolution.fallbackToHeadless ? " [fallback DISPLAY kosong]" : ""}).`,
    });

    const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH?.trim() || undefined;
    activeBrowser = await chromium.launch(
      buildChromiumLaunchOptions({
        headless,
        executablePath,
      })
    );

    context = await activeBrowser.newContext(
      buildStealthContextOptions({ proxy: proxyConfig })
    );
    await applyPlaywrightStealth(context);

    await context.addCookies(normalizedCookies);
    page = await context.newPage();

    // 2. Navigate to Facebook Home & wait for feed to render before Checkpoint Detector
    await page.goto("https://www.facebook.com/", {
      waitUntil: "domcontentloaded",
      timeout: 45_000,
    });

    const feedWaitDeadline = Date.now() + FEED_RENDER_WAIT_TIMEOUT_MS;
    try {
      await page
        .locator('[role="main"]')
        .first()
        .waitFor({
          state: "attached",
          timeout: Math.max(500, feedWaitDeadline - Date.now()),
        });
      const remainingMs = feedWaitDeadline - Date.now();
      if (remainingMs > 0) {
        await page
          .locator(FEED_POST_ACTION_SELECTOR)
          .first()
          .waitFor({
            state: "attached",
            timeout: remainingMs,
          });
      }
    } catch {
      // Tetap lanjutkan siklus jika timeout (mis. feed lambat atau halaman checkpoint/login)
    }

    await sleep(randomInt(3000, 5000));

    const loggedEvalErrors = new Set<string>();
    const recordEvalErrorWarn = (
      contextLabel: string,
      evalError?: string | null,
      postUrl?: string
    ): void => {
      const clean = evalError?.trim();
      if (!clean) return;
      const key = `${contextLabel}|${clean}`;
      if (loggedEvalErrors.has(key)) return;
      loggedEvalErrors.add(key);
      appendActivityLog({
        level: "WARN",
        message: `Kesalahan evaluasi DOM (${contextLabel}): evalError=${JSON.stringify(clean)}`,
        postUrl,
      });
    };

    const initialCheck = await detectCheckpointOrRestriction(page);
    if (initialCheck.evalError) {
      recordEvalErrorWarn("checkpoint-awal", initialCheck.evalError);
    }
    if (initialCheck.detected) {
      await triggerCheckpointEmergencyStop(
        page,
        initialCheck.reason || "Halaman checkpoint/login terdeteksi saat membuka beranda."
      );
      return;
    }

    const seenInMemory = new Set<string>();
    const detectedPostUrls = new Set<string>();
    let bestExtractionDiag: FeedRejectionStats | null = null;
    const extractEvalErrors: string[] = [];
    let likesThisCycle = 0;
    let commentsThisCycle = 0;
    let cycleSkipped = 0;
    let summaryLogged = false;
    const maxScrollRounds = Math.min(
      MAX_SCROLL_ROUNDS_CAP,
      Math.max(BASE_SCROLL_ROUNDS_PER_CYCLE, targetLikes * 2 + 3)
    );

    const logWaveSummary = (options?: {
      cooldownMinutes?: number;
      interruptedReason?: string;
    }): void => {
      if (summaryLogged) return;
      summaryLogged = true;
      if (options?.cooldownMinutes !== undefined) {
        appendActivityLog({
          level: "INFO",
          message: `Gelombang selesai: ${likesThisCycle}/${targetLikes} Like, ${commentsThisCycle}/${targetComments} Komentar. Istirahat acak ${options.cooldownMinutes} menit...`,
        });
        return;
      }
      const suffix = options?.interruptedReason
        ? ` (${options.interruptedReason})`
        : "";
      appendActivityLog({
        level: "INFO",
        message: `Gelombang dihentikan${suffix}: ${likesThisCycle}/${targetLikes} Like, ${commentsThisCycle}/${targetComments} Komentar, ${cycleSkipped} dilewati (terdeteksi ${detectedPostUrls.size} postingan).`,
      });
    };

    // 3. Natural gradual scroll & post discovery loop
    for (
      let round = 0;
      round < maxScrollRounds && likesThisCycle < targetLikes;
      round++
    ) {
      const liveSettings = getAppSettings();
      if (shuttingDown || !liveSettings.isEnabled) {
        setNextRunAt(null);
        logWaveSummary({ interruptedReason: "worker nonaktif" });
        updateAccountStatus("STOPPED", null);
        return;
      }

      const preScrollCheck = await detectCheckpointOrRestriction(page);
      if (preScrollCheck.evalError) {
        recordEvalErrorWarn("checkpoint-scroll", preScrollCheck.evalError);
      }
      if (preScrollCheck.detected) {
        await triggerCheckpointEmergencyStop(
          page,
          preScrollCheck.reason || "Checkpoint terdeteksi di tengah siklus scroll."
        );
        return;
      }

      const posts = await extractVisibleFeedPosts(page, (diag) => {
        if (diag.evalError && !extractEvalErrors.includes(diag.evalError)) {
          extractEvalErrors.push(diag.evalError);
        }
        if (
          !bestExtractionDiag ||
          diag.totalCandidates > bestExtractionDiag.totalCandidates ||
          (diag.totalCandidates === bestExtractionDiag.totalCandidates &&
            (diag.bottomUpLikeBtns > bestExtractionDiag.bottomUpLikeBtns ||
              diag.firstArticleButtonLabels.length >
                bestExtractionDiag.firstArticleButtonLabels.length ||
              (Boolean(diag.evalError) && !bestExtractionDiag.evalError)))
        ) {
          bestExtractionDiag = diag;
        }
      });
      const blacklist = parseBlacklistKeywords(liveSettings.blacklistKeywords);

      try {
        for (const post of posts) {
          detectedPostUrls.add(post.postUrl);
        }

        for (const post of posts) {
          if (likesThisCycle >= targetLikes) break;
          if (!getAppSettings().isEnabled || shuttingDown) {
            setNextRunAt(null);
            logWaveSummary({ interruptedReason: "worker nonaktif" });
            updateAccountStatus("STOPPED", null);
            return;
          }

          if (seenInMemory.has(post.postUrl)) continue;
          seenInMemory.add(post.postUrl);

          // 4. Skip if already in interacted_posts
          if (hasAlreadyInteracted(post.postUrl)) {
            cycleSkipped += 1;
            continue;
          }

          // Skip if Facebook UI already shows this post as liked
          if (post.isAlreadyLiked) {
            cycleSkipped += 1;
            continue;
          }

          const snippet = post.postText.replace(/\s+/g, " ").trim().slice(0, 140);
          const shortSnippet = (
            snippet ||
            post.author ||
            "Postingan Beranda"
          ).slice(0, 70);

          // Classify post type via Locator BEFORE clicking Like/Comment
          const filterSettings = getAppSettings();
          const postClassification = await classifyFeedPost(post.locator);
          const isSponsoredPost =
            post.isSponsored || postClassification.isSponsored;

          if (filterSettings.skipSponsored && isSponsoredPost) {
            recordPostInteraction({
              postUrl: post.postUrl,
              postSnippet: snippet || "[Bersponsor]",
              action: "SKIPPED",
            });
            appendActivityLog({
              level: "INFO",
              message: `Dilewati (Bersponsor): "${shortSnippet}"`,
              postUrl: post.postUrl,
            });
            cycleSkipped += 1;
            continue;
          }

          if (filterSettings.skipGroups && postClassification.isGroup) {
            recordPostInteraction({
              postUrl: post.postUrl,
              postSnippet: snippet || "[Grup]",
              action: "SKIPPED",
            });
            appendActivityLog({
              level: "INFO",
              message: `Dilewati (Grup): "${shortSnippet}"`,
              postUrl: post.postUrl,
            });
            cycleSkipped += 1;
            continue;
          }

          if (filterSettings.skipPages && postClassification.isPageOrSuggested) {
            recordPostInteraction({
              postUrl: post.postUrl,
              postSnippet: snippet || "[Halaman]",
              action: "SKIPPED",
            });
            appendActivityLog({
              level: "INFO",
              message: `Dilewati (Halaman): "${shortSnippet}"`,
              postUrl: post.postUrl,
            });
            cycleSkipped += 1;
            continue;
          }

          // Skip Blacklist Keywords
          const matchedKeyword = findMatchedBlacklistKeyword(
            post.postText,
            blacklist
          );
          if (matchedKeyword) {
            recordPostInteraction({
              postUrl: post.postUrl,
              postSnippet: snippet,
              action: "SKIPPED",
            });
            appendActivityLog({
              level: "INFO",
              message: `Melewati postingan karena mengandung kata kunci blacklist "${matchedKeyword}".`,
              postUrl: post.postUrl,
            });
            cycleSkipped += 1;
            continue;
          }

          // Checkpoint check strictly before performing interaction
          const preActionCheck = await detectCheckpointOrRestriction(page);
          if (preActionCheck.evalError) {
            recordEvalErrorWarn("checkpoint-aksi", preActionCheck.evalError, post.postUrl);
          }
          if (preActionCheck.detected) {
            await triggerCheckpointEmergencyStop(
              page,
              preActionCheck.reason || "Checkpoint terdeteksi sebelum melakukan Like."
            );
            return;
          }

          // 5. Decide action based on randomized wave comment target & comment probability
          const latestSettings = getAppSettings();
          const latestAccount = getPrimaryAccount();
          const remainingLikesInWave = Math.max(0, targetLikes - likesThisCycle);
          const remainingCommentsNeeded = Math.max(
            0,
            targetComments - commentsThisCycle
          );
          const canComment =
            remainingCommentsNeeded > 0 &&
            latestSettings.commentProbability > 0 &&
            post.postText.trim().length >= 12;
          const roll = Math.random() * 100;
          const wantsComment =
            canComment &&
            (remainingLikesInWave <= remainingCommentsNeeded ||
              roll < latestSettings.commentProbability);

          let plannedComment: string | null = null;

          if (wantsComment) {
            const llmRes = await generateComment(post.postText);
            if (llmRes.status === "SKIP") {
              recordPostInteraction({
                postUrl: post.postUrl,
                postSnippet: snippet,
                action: "SKIPPED",
              });
              appendActivityLog({
                level: "WARN",
                message: `Postingan dilewati sesuai aturan fallback LLM: ${llmRes.reason}`,
                postUrl: post.postUrl,
              });
              cycleSkipped += 1;
              continue;
            }

            if (llmRes.status === "LIKE_ONLY") {
              appendActivityLog({
                level: "WARN",
                message: llmRes.reason,
                postUrl: post.postUrl,
              });
            } else if (llmRes.status === "COMMENT") {
              plannedComment = llmRes.commentText;
              console.log(
                `[fb-worker] [lang=${llmRes.detectedLang ?? "auto"}] "${post.postText.slice(0, 60).replace(/\s+/g, " ")}" -> "${llmRes.commentText}"`
              );
              if (llmRes.usedFallback && llmRes.warning) {
                appendActivityLog({
                  level: "WARN",
                  message: llmRes.warning,
                  postUrl: post.postUrl,
                });
              }
            }
          }

          const likeResult = await performLikeOnArticle(
            page,
            post.handle,
            latestAccount.fbLanguage
          );

          if (likeResult.evalError) {
            recordEvalErrorWarn("like-button", likeResult.evalError, post.postUrl);
          }

          if (likeResult.alreadyLiked || !likeResult.liked) {
            cycleSkipped += 1;
            continue;
          }

          let finalAction: "LIKE" | "LIKE_AND_COMMENT" = "LIKE";
          let postedCommentText: string | null = null;

          if (plannedComment) {
            await sleep(randomInt(1200, 2600));

            const preCommentCheck = await detectCheckpointOrRestriction(page);
            if (preCommentCheck.evalError) {
              recordEvalErrorWarn(
                "checkpoint-komentar",
                preCommentCheck.evalError,
                post.postUrl
              );
            }
            if (preCommentCheck.detected) {
              await triggerCheckpointEmergencyStop(
                page,
                preCommentCheck.reason ||
                  "Checkpoint terdeteksi sebelum mengetik komentar."
              );
              return;
            }

            const commentResult = await performHumanCommentOnArticle(
              page,
              post.locator,
              plannedComment,
              latestAccount.fbLanguage
            );

            if (commentResult.commented) {
              finalAction = "LIKE_AND_COMMENT";
              postedCommentText = plannedComment;
            } else {
              const warnMessage =
                commentResult.failureReason === "comment_button_not_found"
                  ? "Komentar gagal: tombol Komentar tidak ditemukan pada postingan ini (kemungkinan komentar dikunci/nonaktif); tercatat sebagai Like saja."
                  : commentResult.failureReason ===
                      "textbox_not_found_after_click"
                    ? "Komentar gagal: tombol Komentar sudah diklik, tetapi kotak komentar (textbox) tidak muncul di postingan maupun modal; tercatat sebagai Like saja."
                    : `Komentar gagal (${commentResult.detail || "error tidak diketahui"}); tercatat sebagai Like saja.`;
              appendActivityLog({
                level: "WARN",
                message: warnMessage,
                postUrl: post.postUrl,
              });
            }
          }

          // 6. Record result to interacted_posts & activity_logs, then wait random delay
          recordPostInteraction({
            postUrl: post.postUrl,
            postSnippet: snippet,
            action: finalAction,
            commentText: postedCommentText,
          });

          appendActivityLog({
            level: "INFO",
            message:
              finalAction === "LIKE_AND_COMMENT"
                ? `Berhasil Like & Komentar AI: "${postedCommentText}"`
                : `Berhasil menyukai postingan: "${snippet.slice(0, 80) || "Postingan Beranda"}"`,
            postUrl: post.postUrl,
          });

          likesThisCycle += 1;
          if (finalAction === "LIKE_AND_COMMENT") {
            commentsThisCycle += 1;
          }

          if (likesThisCycle < targetLikes) {
            const delaySec = randomInt(
              latestSettings.actionDelayMinSec,
              latestSettings.actionDelayMaxSec
            );
            if (delaySec > 0) {
              const keepGoing = await interruptibleDelay(delaySec);
              if (!keepGoing) {
                setNextRunAt(null);
                logWaveSummary({ interruptedReason: "worker nonaktif" });
                updateAccountStatus("STOPPED", null);
                return;
              }
            }
          }
        }
      } finally {
        await Promise.all(
          posts.map((p) => p.handle.dispose().catch(() => undefined))
        );
      }

      if (
        round < maxScrollRounds - 1 &&
        likesThisCycle < targetLikes
      ) {
        await scrollFeedNaturally(page);
      }
    }

    if (detectedPostUrls.size === 0) {
      const pageUrl = page.url();
      const pageTitle = await page
        .title()
        .catch(() => "(gagal membaca judul halaman)");
      const domStats = await inspectFeedDomCandidates(page);
      const debugScreenshotPath = await captureWorkerScreenshot(
        page,
        "debug-empty-feed"
      );

      const cycleDiag = bestExtractionDiag as FeedRejectionStats | null;
      const rejectionStats: FeedRejectionStats =
        cycleDiag &&
        cycleDiag.totalCandidates > 0 &&
        cycleDiag.totalCandidates >= domStats.rejectionSummary.totalCandidates
          ? cycleDiag
          : domStats.rejectionSummary;

      const sampleLabels =
        rejectionStats.firstArticleButtonLabels.length > 0
          ? rejectionStats.firstArticleButtonLabels
          : cycleDiag && cycleDiag.firstArticleButtonLabels.length > 0
            ? cycleDiag.firstArticleButtonLabels
            : domStats.rejectionSummary.firstArticleButtonLabels;

      const formattedSampleLabels =
        sampleLabels.length > 0
          ? sampleLabels.map((label) => JSON.stringify(label)).join(", ")
          : "(tidak ada tombol terdeteksi di dalam article)";

      const mainDiag = domStats.mainDiagnostics;
      const formattedMainAriaLabels =
        mainDiag.mainButtonAriaLabels.length > 0
          ? mainDiag.mainButtonAriaLabels
              .map((label) => JSON.stringify(label))
              .join(", ")
          : "(kosong)";
      const formattedMainAdRoles =
        mainDiag.mainAdRenderingRoles.length > 0
          ? mainDiag.mainAdRenderingRoles
              .map((role) => JSON.stringify(role))
              .join(", ")
          : "(kosong)";
      const formattedMainTextPreview = JSON.stringify(
        mainDiag.mainTextPreview || ""
      );

      const allEvalErrors = Array.from(
        new Set(
          [
            mainDiag.evalError,
            domStats.rejectionSummary.evalError,
            cycleDiag?.evalError,
            ...extractEvalErrors,
          ].filter((msg): msg is string => Boolean(msg && msg.trim()))
        )
      );
      const formattedEvalError =
        allEvalErrors.length > 0
          ? JSON.stringify(allEvalErrors.join(" ; "))
          : "none";

      appendActivityLog({
        level: "WARN",
        message: `Diagnostik feed kosong (0 postingan terdeteksi dalam 1 siklus penuh): URL=${pageUrl} | Title="${pageTitle}" | hasMain=${String(mainDiag.hasMain)} | evalError=${formattedEvalError} | bottomUpLikeBtns=${mainDiag.bottomUpLikeBtns} (maxSiklus=${Math.max(mainDiag.bottomUpLikeBtns, cycleDiag?.bottomUpLikeBtns ?? 0)}) | Kandidat DOM mentah=${domStats.totalUnique} (bottomUp=${domStats.bySelector.bottomUp}, posinset=${domStats.bySelector.ariaPosinset}, feedUnit=${domStats.bySelector.feedUnit}, feedChild=${domStats.bySelector.feedDirectChild}, article=${domStats.bySelector.roleArticle}) | Alasan penolakan kandidat (total=${rejectionStats.totalCandidates}, diterima=${rejectionStats.accepted}): rejectedNested=${rejectionStats.rejectedNested}, rejectedComment=${rejectionStats.rejectedComment}, rejectedSmall=${rejectionStats.rejectedSmall}, rejectedSponsored=${rejectionStats.rejectedSponsored}, rejectedNoLikeBtn=${rejectionStats.rejectedNoLikeBtn}, rejectedNoUrl=${rejectionStats.rejectedNoUrl} | [role="main"] aria-label tombol (${mainDiag.mainButtonAriaLabels.length}): [${formattedMainAriaLabels}] | [role="main"] data-ad-rendering-role (${mainDiag.mainAdRenderingRoles.length}): [${formattedMainAdRoles}] | [role="main"] teks awal (120 char): ${formattedMainTextPreview} | Sample aria-label tombol article#1: [${formattedSampleLabels}].`,
        screenshotPath: debugScreenshotPath,
      });
    }

    const postWaveSettings = getAppSettings();
    const postWaveAccount = getPrimaryAccount();

    if (postWaveSettings.isEnabled && postWaveAccount.status !== "CHECKPOINT") {
      const cooldownMinutes = scheduleRandomCooldown(postWaveSettings);
      logWaveSummary({ cooldownMinutes });
      updateAccountStatus("IDLE", null);
    } else if (!postWaveSettings.isEnabled) {
      setNextRunAt(null);
      logWaveSummary({ interruptedReason: "worker nonaktif" });
      if (postWaveAccount.status !== "CHECKPOINT") {
        updateAccountStatus("STOPPED", null);
      }
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const screenshotPath = page
      ? await captureWorkerScreenshot(page, "error")
      : null;

    const latestSettings = getAppSettings();
    const latestAccount = getPrimaryAccount();
    if (latestAccount.status !== "CHECKPOINT") {
      updateAccountStatus(
        latestSettings.isEnabled ? "ERROR" : "STOPPED",
        errMsg
      );
      if (latestSettings.isEnabled) {
        scheduleRandomCooldown(latestSettings, 1);
      } else {
        setNextRunAt(null);
      }
    } else {
      setNextRunAt(null);
    }

    appendActivityLog({
      level: "ERROR",
      message: `Kesalahan pada siklus worker: ${errMsg}`,
      screenshotPath,
    });
  } finally {
    if (context) {
      await context.close().catch(() => undefined);
    }
    if (activeBrowser) {
      await activeBrowser.close().catch(() => undefined);
      activeBrowser = null;
    }
    isCycleRunning = false;
    lastCycleKind = "feed";

    scheduleImmediateFollowUpIfNeeded();
  }
}

function scheduleImmediateFollowUpIfNeeded(): void {
  if (shuttingDown || isCycleRunning) return;
  const current = getAppSettings();
  const account = getPrimaryAccount();
  if (account.status === "CHECKPOINT") {
    pendingImmediateStart = false;
    return;
  }

  if (current.autoPostTriggerNow) {
    setTimeout(() => {
      if (!shuttingDown && !isCycleRunning) {
        void executeAutoPostCycle("manual-trigger");
      }
    }, 250);
    return;
  }

  if (pendingImmediateStart && current.isEnabled) {
    pendingImmediateStart = false;
    setNextRunAt(null);
    setTimeout(() => {
      if (!shuttingDown && !isCycleRunning) {
        void executeFeedCycle("dashboard-start");
      }
    }, 250);
    return;
  }

  if (current.autoReplyEnabled && hasDueReplyReadyNow(current)) {
    setTimeout(() => {
      if (!shuttingDown && !isCycleRunning) {
        void executeAutoReplyCycle({
          runDispatch: true,
          runScan: false,
          triggerSource: "post-cycle-followup",
        });
      }
    }, 250);
  }
}

function extractOwnUserIdFromCookies(
  cookies: ReadonlyArray<{ name: string; value: string }>
): string | null {
  for (const cookie of cookies) {
    if (cookie.name === "c_user" && /^\d+$/.test(cookie.value.trim())) {
      return cookie.value.trim();
    }
  }
  return null;
}

async function executeAutoReplyCycle(options: {
  runDispatch: boolean;
  runScan: boolean;
  triggerSource: string;
}): Promise<void> {
  if (isCycleRunning || shuttingDown) return;
  if (!options.runDispatch && !options.runScan) return;
  isCycleRunning = true;

  let context: BrowserContext | null = null;
  let page: Page | null = null;

  try {
    const appSettings = getAppSettings();
    const account = getPrimaryAccount();

    if (!appSettings.autoReplyEnabled) {
      nextReplyPollAt = null;
      return;
    }

    if (account.status === "CHECKPOINT") {
      nextReplyPollAt = null;
      return;
    }

    if (!account.cookiesEncrypted) {
      const nextPoll = computeNextReplyPollAtMs(
        appSettings.autoReplyPollMinMinutes,
        appSettings.autoReplyPollMaxMinutes
      );
      nextReplyPollAt = nextPoll.nextPollAtMs;
      appendActivityLog({
        level: "ERROR",
        message:
          "Auto-Reply tidak dapat berjalan karena cookies akun Facebook belum tersimpan.",
      });
      return;
    }

    const decryptedCookiesJson = decryptSecret(account.cookiesEncrypted);
    const normalizedCookies =
      parseAndNormalizeFacebookCookies(decryptedCookiesJson);
    const ownUserId = extractOwnUserIdFromCookies(normalizedCookies);
    const proxyConfig = parsePlaywrightProxy(account.proxyUrl);

    const headlessResolution = resolvePlaywrightHeadless({
      defaultHeadless: false,
    });
    const headless = headlessResolution.headless;
    if (
      headlessResolution.fallbackToHeadless &&
      headlessResolution.fallbackReason
    ) {
      console.warn(`[fb-worker] ${headlessResolution.fallbackReason}`);
    }

    updateAccountStatus("RUNNING", null);

    const executablePath =
      process.env.CHROMIUM_EXECUTABLE_PATH?.trim() || undefined;
    activeBrowser = await chromium.launch(
      buildChromiumLaunchOptions({
        headless,
        executablePath,
      })
    );

    context = await activeBrowser.newContext(
      buildStealthContextOptions({ proxy: proxyConfig })
    );
    await applyPlaywrightStealth(context);

    await context.addCookies(normalizedCookies);
    page = await context.newPage();

    // 1. Fase Balas (maks 1 komentar jatuh tempo per siklus)
    if (options.runDispatch && !shuttingDown && getAppSettings().autoReplyEnabled) {
      const dispatchRes = await runAutoReplyDispatchPhase({
        page,
        appSettings: getAppSettings(),
        onCheckpoint: triggerCheckpointEmergencyStop,
      });
      if (dispatchRes.checkpointDetected) {
        return;
      }
    }

    // 2. Fase Scan (jika cooldown polling acak tercapai)
    if (options.runScan && !shuttingDown && getAppSettings().autoReplyEnabled) {
      const liveSettings = getAppSettings();
      const liveAccount = getPrimaryAccount();
      const scanRes = await runAutoReplyScanPhase({
        page,
        appSettings: liveSettings,
        account: liveAccount,
        ownUserId,
        onCheckpoint: triggerCheckpointEmergencyStop,
      });
      if (scanRes.checkpointDetected) {
        return;
      }

      const nextPoll = computeNextReplyPollAtMs(
        liveSettings.autoReplyPollMinMinutes,
        liveSettings.autoReplyPollMaxMinutes
      );
      nextReplyPollAt = nextPoll.nextPollAtMs;
    }

    const latestSettings = getAppSettings();
    const latestAccount = getPrimaryAccount();
    if (latestAccount.status !== "CHECKPOINT") {
      updateAccountStatus(
        latestSettings.isEnabled ||
          latestSettings.autoPostEnabled ||
          latestSettings.autoReplyEnabled
          ? "IDLE"
          : "STOPPED",
        null
      );
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const screenshotPath = page
      ? await captureWorkerScreenshot(page, "autoreply-error")
      : null;

    const latestSettings = getAppSettings();
    const latestAccount = getPrimaryAccount();
    if (options.runScan && latestSettings.autoReplyEnabled) {
      const nextPoll = computeNextReplyPollAtMs(
        latestSettings.autoReplyPollMinMinutes,
        latestSettings.autoReplyPollMaxMinutes
      );
      nextReplyPollAt = nextPoll.nextPollAtMs;
    }
    if (latestAccount.status !== "CHECKPOINT") {
      updateAccountStatus(
        latestSettings.isEnabled ||
          latestSettings.autoPostEnabled ||
          latestSettings.autoReplyEnabled
          ? "IDLE"
          : "STOPPED",
        errMsg
      );
    }

    appendActivityLog({
      level: "ERROR",
      message: `Kesalahan pada siklus Auto-Reply (${options.triggerSource}): ${errMsg}`,
      screenshotPath,
    });
  } finally {
    if (context) {
      await context.close().catch(() => undefined);
    }
    if (activeBrowser) {
      await activeBrowser.close().catch(() => undefined);
      activeBrowser = null;
    }
    isCycleRunning = false;
    lastCycleKind = "reply";

    scheduleImmediateFollowUpIfNeeded();
  }
}

async function executeAutoPostCycle(triggerSource: string): Promise<void> {
  if (isCycleRunning || shuttingDown) return;
  isCycleRunning = true;

  let context: BrowserContext | null = null;
  let page: Page | null = null;

  try {
    const db = getDb();
    const appSettings = getAppSettings();
    const account = getPrimaryAccount();

    // Always consume manual trigger flag once picked up so it runs strictly once
    if (appSettings.autoPostTriggerNow) {
      db.update(settings)
        .set({ autoPostTriggerNow: false })
        .where(eq(settings.id, appSettings.id))
        .run();
    }

    if (account.status === "CHECKPOINT") {
      return;
    }

    if (!account.cookiesEncrypted) {
      appendActivityLog({
        level: "ERROR",
        message:
          "Auto-Post tidak dapat berjalan karena cookies akun Facebook belum tersimpan.",
      });
      if (appSettings.autoPostEnabled) {
        const cooldownMin = randomInt(30, 60);
        db.update(settings)
          .set({ autoPostNextRunAt: Date.now() + cooldownMin * 60_000 })
          .where(eq(settings.id, appSettings.id))
          .run();
      }
      return;
    }

    const decryptedCookiesJson = decryptSecret(account.cookiesEncrypted);
    const normalizedCookies =
      parseAndNormalizeFacebookCookies(decryptedCookiesJson);
    const proxyConfig = parsePlaywrightProxy(account.proxyUrl);

    const headlessResolution = resolvePlaywrightHeadless({
      defaultHeadless: false,
    });
    const headless = headlessResolution.headless;
    if (
      headlessResolution.fallbackToHeadless &&
      headlessResolution.fallbackReason
    ) {
      console.warn(`[fb-worker] ${headlessResolution.fallbackReason}`);
    }

    updateAccountStatus("RUNNING", null);

    const executablePath =
      process.env.CHROMIUM_EXECUTABLE_PATH?.trim() || undefined;
    activeBrowser = await chromium.launch(
      buildChromiumLaunchOptions({
        headless,
        executablePath,
      })
    );

    context = await activeBrowser.newContext(
      buildStealthContextOptions({ proxy: proxyConfig })
    );
    await applyPlaywrightStealth(context);

    await context.addCookies(normalizedCookies);
    page = await context.newPage();

    await runAutoPostWave({
      page,
      appSettings,
      language: account.fbLanguage,
      triggerSource,
      onCheckpoint: triggerCheckpointEmergencyStop,
    });

    const latestSettings = getAppSettings();
    const latestAccount = getPrimaryAccount();
    if (latestAccount.status !== "CHECKPOINT") {
      updateAccountStatus(latestSettings.isEnabled ? "IDLE" : "STOPPED", null);
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const screenshotPath = page
      ? await captureWorkerScreenshot(page, "autopost-error")
      : null;

    const db = getDb();
    const latestSettings = getAppSettings();
    const latestAccount = getPrimaryAccount();
    if (latestSettings.autoPostEnabled && latestAccount.status !== "CHECKPOINT") {
      const safeCooldownMin = randomInt(30, 60);
      db.update(settings)
        .set({ autoPostNextRunAt: Date.now() + safeCooldownMin * 60_000 })
        .where(eq(settings.id, latestSettings.id))
        .run();
    }

    if (latestAccount.status !== "CHECKPOINT") {
      updateAccountStatus(latestSettings.isEnabled ? "IDLE" : "STOPPED", errMsg);
    }

    appendActivityLog({
      level: "ERROR",
      message: `Kesalahan fatal pada siklus Auto-Post: ${errMsg}`,
      screenshotPath,
    });
  } finally {
    if (context) {
      await context.close().catch(() => undefined);
    }
    if (activeBrowser) {
      await activeBrowser.close().catch(() => undefined);
      activeBrowser = null;
    }
    isCycleRunning = false;
    lastCycleKind = "autopost";

    scheduleImmediateFollowUpIfNeeded();
  }
}

function cleanupWorkerLock(): void {
  if (!hasAcquiredWorkerLock) return;
  hasAcquiredWorkerLock = false;
  releaseWorkerLock(WORKER_LOCK_PATH);
}

async function shutdownGracefully(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  if (schedulerTimer) {
    clearTimeout(schedulerTimer);
    schedulerTimer = null;
  }
  if (controlPollerTimer) {
    clearInterval(controlPollerTimer);
    controlPollerTimer = null;
  }
  console.log(`[fb-worker] Menerima sinyal ${signal}, menutup browser...`);

  if (activeBrowser) {
    await activeBrowser.close().catch(() => undefined);
    activeBrowser = null;
  }
  cleanupWorkerLock();
  process.exit(0);
}

async function bootstrapWorkerDaemon(): Promise<void> {
  const lockResult = acquireWorkerLock(WORKER_LOCK_PATH);
  if (!lockResult.acquired) {
    console.error(`[fb-worker] ${lockResult.reason}`);
    process.exit(1);
  }
  hasAcquiredWorkerLock = true;

  console.log(
    `[fb-worker] Proses Background Worker FB Auto-Interaksi dimulai (PID ${process.pid}, lockfile: ${WORKER_LOCK_PATH}).`
  );

  const initialSettings = getAppSettings();
  const initialAccount = getPrimaryAccount();
  lastKnownEnabled = initialSettings.isEnabled;
  lastKnownAutoPostEnabled = initialSettings.autoPostEnabled;
  lastKnownAutoReplyEnabled = initialSettings.autoReplyEnabled;

  if (!initialSettings.isEnabled) {
    setNextRunAt(null);
    if (
      !initialSettings.autoPostEnabled &&
      !initialSettings.autoReplyEnabled &&
      (initialAccount.status === "RUNNING" || initialAccount.status === "IDLE")
    ) {
      updateAccountStatus("STOPPED", null);
    }
  }

  // Scheduler dinamis berbasis nextRunAt, autoPostNextRunAt, & Auto-Reply (scan + balas) secara bergantian (1 browser)
  const scheduleNextEvaluation = (): void => {
    if (shuttingDown) return;
    let pollMs = randomInt(SCHEDULER_CHECK_MIN_MS, SCHEDULER_CHECK_MAX_MS);
    const currentSettings = getAppSettings();
    const nowMs = Date.now();

    const candidateDeadlines: number[] = [];
    if (currentSettings.isEnabled && nextRunAt !== null) {
      candidateDeadlines.push(nextRunAt);
    }
    if (
      currentSettings.autoPostEnabled &&
      currentSettings.autoPostNextRunAt !== null
    ) {
      candidateDeadlines.push(currentSettings.autoPostNextRunAt);
    }
    if (currentSettings.autoReplyEnabled) {
      const withinReplyHours = isWithinWibActiveHours(
        nowMs,
        currentSettings.autoReplyActiveStartHour,
        currentSettings.autoReplyActiveEndHour
      );
      if (nextReplyPollAt !== null && (withinReplyHours || nextReplyPollAt > nowMs)) {
        candidateDeadlines.push(nextReplyPollAt);
      }
      const nextPendingReplyMs = getNextPendingReplyTimestampMs();
      if (nextPendingReplyMs !== null) {
        const quotaOk = getAutoReplyQuotaStatus(currentSettings, nowMs).canReplyNow;
        if (nextPendingReplyMs > nowMs || (withinReplyHours && quotaOk)) {
          candidateDeadlines.push(nextPendingReplyMs);
        }
      }
    }

    if (candidateDeadlines.length > 0) {
      const soonest = Math.min(...candidateDeadlines);
      const remainingMs = soonest - nowMs;
      if (remainingMs <= 0) {
        pollMs = 500;
      } else if (remainingMs < pollMs) {
        pollMs = remainingMs + 250;
      }
    }

    schedulerTimer = setTimeout(() => {
      schedulerTimer = null;
      if (shuttingDown) return;

      if (!isCycleRunning) {
        const current = getAppSettings();
        const account = getPrimaryAccount();
        const now = Date.now();

        if (account.status !== "CHECKPOINT") {
          const manualAutoPost = Boolean(current.autoPostTriggerNow);
          const scheduledAutoPostDue =
            current.autoPostEnabled &&
            (current.autoPostNextRunAt === null ||
              now >= current.autoPostNextRunAt);
          const feedDue =
            current.isEnabled && (nextRunAt === null || now >= nextRunAt);

          if (current.autoReplyEnabled) {
            deferDueRepliesOutsideActiveHours(current, now);
          }

          const replyDispatchDue = hasDueReplyReadyNow(current, now);
          const replyScanDue =
            current.autoReplyEnabled &&
            isWithinWibActiveHours(
              now,
              current.autoReplyActiveStartHour,
              current.autoReplyActiveEndHour
            ) &&
            (nextReplyPollAt === null || now >= nextReplyPollAt);
          const replyDue = replyDispatchDue || replyScanDue;

          if (manualAutoPost) {
            void executeAutoPostCycle("manual-trigger");
          } else {
            // Rotasi sequential agar 1 browser tidak saling menahan antara feed, autopost, dan reply
            const dueOrder: Array<"feed" | "autopost" | "reply"> =
              lastCycleKind === "feed"
                ? ["reply", "autopost", "feed"]
                : lastCycleKind === "autopost"
                  ? ["reply", "feed", "autopost"]
                  : ["feed", "autopost", "reply"];

            const dueMap = {
              feed: feedDue,
              autopost: scheduledAutoPostDue,
              reply: replyDue,
            };

            const nextKind = dueOrder.find((kind) => dueMap[kind]);
            if (nextKind === "autopost") {
              void executeAutoPostCycle("scheduled-wave");
            } else if (nextKind === "feed") {
              void executeFeedCycle("dynamic-schedule");
            } else if (nextKind === "reply") {
              void executeAutoReplyCycle({
                runDispatch: replyDispatchDue,
                runScan: replyScanDue,
                triggerSource:
                  replyDispatchDue && replyScanDue
                    ? "scheduled-reply-and-scan"
                    : replyDispatchDue
                      ? "scheduled-reply"
                      : "scheduled-scan",
              });
            }
          }
        }
      }

      scheduleNextEvaluation();
    }, pollMs);
  };
  scheduleNextEvaluation();

  // Poller ringan agar tombol Start / Stop & Pemicu Manual Auto-Post / Auto-Reply di Dashboard direspons instan
  controlPollerTimer = setInterval(() => {
    if (shuttingDown) return;
    const current = getAppSettings();
    const account = getPrimaryAccount();

    if (current.isEnabled && !lastKnownEnabled) {
      lastKnownEnabled = true;
      setNextRunAt(null);
      if (isCycleRunning) {
        pendingImmediateStart = true;
      } else if (account.status !== "CHECKPOINT") {
        void executeFeedCycle("dashboard-start");
      }
    } else if (!current.isEnabled && lastKnownEnabled) {
      lastKnownEnabled = false;
      pendingImmediateStart = false;
      setNextRunAt(null);
      if (
        !isCycleRunning &&
        !current.autoPostEnabled &&
        !current.autoReplyEnabled &&
        account.status !== "CHECKPOINT"
      ) {
        updateAccountStatus("STOPPED", null);
      }
    }

    if (current.autoPostEnabled && !lastKnownAutoPostEnabled) {
      lastKnownAutoPostEnabled = true;
      if (
        !isCycleRunning &&
        account.status !== "CHECKPOINT" &&
        (current.autoPostNextRunAt === null ||
          Date.now() >= current.autoPostNextRunAt)
      ) {
        void executeAutoPostCycle("dashboard-enable");
      }
    } else if (!current.autoPostEnabled && lastKnownAutoPostEnabled) {
      lastKnownAutoPostEnabled = false;
    }

    if (current.autoReplyEnabled && !lastKnownAutoReplyEnabled) {
      lastKnownAutoReplyEnabled = true;
      nextReplyPollAt = null;
      if (!isCycleRunning && account.status !== "CHECKPOINT") {
        const now = Date.now();
        const canDispatch = hasDueReplyReadyNow(current, now);
        const canScan = isWithinWibActiveHours(
          now,
          current.autoReplyActiveStartHour,
          current.autoReplyActiveEndHour
        );
        if (canDispatch || canScan) {
          void executeAutoReplyCycle({
            runDispatch: canDispatch,
            runScan: canScan,
            triggerSource: "dashboard-enable",
          });
        }
      }
    } else if (!current.autoReplyEnabled && lastKnownAutoReplyEnabled) {
      lastKnownAutoReplyEnabled = false;
      nextReplyPollAt = null;
    }

    if (
      current.autoPostTriggerNow &&
      !isCycleRunning &&
      account.status !== "CHECKPOINT"
    ) {
      void executeAutoPostCycle("manual-trigger");
    }
  }, CONTROL_POLL_INTERVAL_MS);

  if (initialAccount.status !== "CHECKPOINT") {
    if (initialSettings.autoPostTriggerNow) {
      void executeAutoPostCycle("manual-trigger");
    } else if (initialSettings.isEnabled) {
      setNextRunAt(null);
      void executeFeedCycle("startup");
    } else if (
      initialSettings.autoPostEnabled &&
      (initialSettings.autoPostNextRunAt === null ||
        Date.now() >= initialSettings.autoPostNextRunAt)
    ) {
      void executeAutoPostCycle("startup");
    } else if (initialSettings.autoReplyEnabled) {
      const now = Date.now();
      const canDispatch = hasDueReplyReadyNow(initialSettings, now);
      const canScan = isWithinWibActiveHours(
        now,
        initialSettings.autoReplyActiveStartHour,
        initialSettings.autoReplyActiveEndHour
      );
      if (canDispatch || canScan) {
        void executeAutoReplyCycle({
          runDispatch: canDispatch,
          runScan: canScan,
          triggerSource: "startup",
        });
      }
    }
  }
}

process.on("exit", () => cleanupWorkerLock());
process.on("SIGINT", () => void shutdownGracefully("SIGINT"));
process.on("SIGTERM", () => void shutdownGracefully("SIGTERM"));

void bootstrapWorkerDaemon();
