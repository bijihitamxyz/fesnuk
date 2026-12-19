import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ElementHandle, Page } from "playwright";
import type { AccountLanguage } from "@/db/schema";

export interface ExtractedFeedPost {
  handle: ElementHandle<HTMLElement>;
  postUrl: string;
  postText: string;
  isSponsored: boolean;
}

export interface CheckpointCheckResult {
  detected: boolean;
  reason?: string;
}

const CHECKPOINT_URL_PATTERNS = [
  "/checkpoint",
  "checkpoint/",
  "/login",
  "login.php",
  "/recover",
  "/suspended",
  "/disabled",
  "account_quality",
];

const CHECKPOINT_TEXT_PATTERNS = [
  "akun anda telah dikunci",
  "your account has been locked",
  "kami menangguhkan akun anda",
  "we suspended your account",
  "anda diblokir sementara",
  "you're temporarily blocked",
  "you’re temporarily blocked",
  "konfirmasikan identitas anda",
  "confirm your identity",
  "kami membatasi aktivitas tertentu",
  "we restrict certain activity to protect our community",
  "fitur ini tidak tersedia saat ini untuk anda",
  "masukkan kode keamanan",
];

export function randomInt(min: number, max: number): number {
  const low = Math.ceil(Math.min(min, max));
  const high = Math.floor(Math.max(min, max));
  return Math.floor(Math.random() * (high - low + 1)) + low;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parsePlaywrightProxy(proxyUrl?: string | null):
  | {
      server: string;
      username?: string;
      password?: string;
    }
  | undefined {
  const trimmed = proxyUrl?.trim();
  if (!trimmed) return undefined;

  const parsed = new URL(trimmed);
  const server = `${parsed.protocol}//${parsed.hostname}${parsed.port ? `:${parsed.port}` : ""}`;
  const username = parsed.username
    ? decodeURIComponent(parsed.username)
    : undefined;
  const password = parsed.password
    ? decodeURIComponent(parsed.password)
    : undefined;

  return {
    server,
    ...(username ? { username } : {}),
    ...(password ? { password } : {}),
  };
}

export async function captureWorkerScreenshot(
  page: Page,
  prefix: "checkpoint" | "error"
): Promise<string | null> {
  try {
    const dir = path.resolve(process.cwd(), "public", "screenshots");
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const filename = `${prefix}-${stamp}.png`;
    const filePath = path.join(dir, filename);
    await page.screenshot({ path: filePath, fullPage: false });
    return `/api/screenshots/${filename}`;
  } catch {
    return null;
  }
}

/**
 * Checks URL, login forms, and restriction banners before each action.
 */
export async function detectCheckpointOrRestriction(
  page: Page
): Promise<CheckpointCheckResult> {
  const currentUrl = page.url().toLowerCase();

  for (const pattern of CHECKPOINT_URL_PATTERNS) {
    if (currentUrl.includes(pattern)) {
      return {
        detected: true,
        reason: `Redirect keamanan terdeteksi pada URL (${page.url()}).`,
      };
    }
  }

  const domStatus = await page
    .evaluate((phrases: string[]) => {
      const emailInput = document.querySelector('input[name="email"]');
      const passInput = document.querySelector('input[name="pass"]');
      if (emailInput && passInput) {
        return "Halaman form login Facebook muncul (cookies kedaluwarsa atau sesi keluar).";
      }

      const visibleText = (document.body?.innerText || "")
        .slice(0, 6000)
        .toLowerCase();

      for (const phrase of phrases) {
        if (visibleText.includes(phrase)) {
          return `Terdeteksi peringatan pembatasan/checkpoint Facebook: "${phrase}".`;
        }
      }

      return null;
    }, CHECKPOINT_TEXT_PATTERNS)
    .catch(() => null);

  if (domStatus) {
    return { detected: true, reason: domStatus };
  }

  return { detected: false };
}

export async function scrollFeedNaturally(page: Page): Promise<void> {
  const steps = randomInt(2, 4);
  for (let i = 0; i < steps; i++) {
    const deltaY = randomInt(260, 520);
    await page.mouse.wheel(0, deltaY);
    await sleep(randomInt(700, 1500));
  }
}

function cleanFacebookPostUrl(rawHref: string): string | null {
  try {
    const u = new URL(rawHref, "https://www.facebook.com");
    if (!u.hostname.includes("facebook.com")) return null;

    const pathname = u.pathname;
    const isPostLink =
      pathname.includes("/posts/") ||
      pathname.includes("/permalink/") ||
      pathname.includes("/videos/") ||
      pathname.includes("/reel/") ||
      pathname.includes("/photo") ||
      pathname.includes("pfbid") ||
      u.searchParams.has("story_fbid") ||
      u.searchParams.has("fbid");

    if (!isPostLink) return null;

    const clean = new URL(u.origin + u.pathname);
    for (const keepParam of ["story_fbid", "id", "fbid", "v"]) {
      const val = u.searchParams.get(keepParam);
      if (val) clean.searchParams.set(keepParam, val);
    }
    return clean.toString();
  } catch {
    return null;
  }
}

/**
 * Finds top-level feed articles (`role="article"`) using stable accessibility attributes.
 */
export async function extractVisibleFeedPosts(
  page: Page
): Promise<ExtractedFeedPost[]> {
  const rawHandles = await page.$$('div[role="article"]');
  const results: ExtractedFeedPost[] = [];

  for (const raw of rawHandles) {
    const handle = raw as ElementHandle<HTMLElement>;

    const isTopLevelPost = await handle
      .evaluate((el) => {
        // Ignore nested comment articles
        if (el.parentElement?.closest('[role="article"]')) return false;
        const ariaLabel = (el.getAttribute("aria-label") || "").toLowerCase();
        if (
          ariaLabel.startsWith("komentar oleh") ||
          ariaLabel.startsWith("comment by") ||
          ariaLabel.startsWith("balasan oleh") ||
          ariaLabel.startsWith("reply by")
        ) {
          return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.height > 120 && rect.width > 200;
      })
      .catch(() => false);

    if (!isTopLevelPost) continue;

    // Expand "Lihat selengkapnya" / "See more" if truncated
    await handle
      .evaluate((el) => {
        const buttons = Array.from(
          el.querySelectorAll<HTMLElement>('div[role="button"], span[role="button"]')
        );
        for (const btn of buttons) {
          const txt = (btn.innerText || "").trim().toLowerCase();
          if (txt === "lihat selengkapnya" || txt === "see more") {
            btn.click();
            break;
          }
        }
      })
      .catch(() => undefined);

    const metadata = await handle
      .evaluate((el) => {
        const anchors = Array.from(el.querySelectorAll<HTMLAnchorElement>("a[href]"));
        const hrefs = anchors.map((a) => a.getAttribute("href") || "").filter(Boolean);

        // Extract post message blocks first (dir="auto"), falling back to article text
        const dirAutoBlocks = Array.from(
          el.querySelectorAll<HTMLElement>('div[data-ad-preview="message"], div[dir="auto"]')
        )
          .map((node) => (node.innerText || "").trim())
          .filter((txt) => txt.length >= 8);

        const fullInnerText = (el.innerText || "").trim();
        const ariaTexts = Array.from(el.querySelectorAll<HTMLElement>("[aria-label]"))
          .map((n) => n.getAttribute("aria-label") || "")
          .join(" ");

        const combinedLower = `${fullInnerText.slice(0, 800)} ${ariaTexts}`.toLowerCase();
        const isSponsored =
          /\b(bersponsor|sponsored)\b/i.test(combinedLower);

        const postText =
          dirAutoBlocks.length > 0
            ? Array.from(new Set(dirAutoBlocks)).join("\n").slice(0, 1500)
            : fullInnerText.slice(0, 1000);

        return {
          hrefs,
          postText: postText.trim(),
          isSponsored,
        };
      })
      .catch(() => null);

    if (!metadata) continue;

    let resolvedUrl: string | null = null;
    for (const href of metadata.hrefs) {
      const candidate = cleanFacebookPostUrl(href);
      if (candidate) {
        resolvedUrl = candidate;
        break;
      }
    }

    if (!resolvedUrl && metadata.postText.length >= 20) {
      const digest = crypto
        .createHash("sha256")
        .update(metadata.postText.slice(0, 300))
        .digest("hex")
        .slice(0, 20);
      resolvedUrl = `https://www.facebook.com/#post-${digest}`;
    }

    if (!resolvedUrl) continue;

    results.push({
      handle,
      postUrl: resolvedUrl,
      postText: metadata.postText,
      isSponsored: metadata.isSponsored,
    });
  }

  return results;
}

/**
 * Clicks the Like/Suka button inside a post article using accessible aria-label selectors.
 */
export async function performLikeOnArticle(
  page: Page,
  article: ElementHandle<HTMLElement>,
  language: AccountLanguage
): Promise<{ liked: boolean; alreadyLiked: boolean }> {
  await article.scrollIntoViewIfNeeded().catch(() => undefined);
  await sleep(randomInt(450, 950));

  // Check if already liked via accessible state
  const alreadyLiked = await article
    .evaluate((el) => {
      const buttons = Array.from(
        el.querySelectorAll<HTMLElement>('[role="button"][aria-label]')
      );
      return buttons.some((btn) => {
        if (btn.closest('[role="article"]') !== el) return false;
        const label = (btn.getAttribute("aria-label") || "").trim().toLowerCase();
        const pressed = btn.getAttribute("aria-pressed");
        return (
          pressed === "true" ||
          label === "hapus suka" ||
          label === "remove like" ||
          label === "unlike" ||
          label === "batal suka"
        );
      });
    })
    .catch(() => false);

  if (alreadyLiked) {
    return { liked: false, alreadyLiked: true };
  }

  const labelCandidates =
    language === "id" ? ["Suka", "Like"] : ["Like", "Suka"];

  for (const label of labelCandidates) {
    const btnHandle = await article.$(
      `[role="button"][aria-label="${label}"]`
    );
    if (!btnHandle) continue;

    const belongsToRootArticle = await btnHandle
      .evaluate((btn, root) => btn.closest('[role="article"]') === root, article)
      .catch(() => false);

    if (!belongsToRootArticle) continue;

    await btnHandle.scrollIntoViewIfNeeded().catch(() => undefined);
    await sleep(randomInt(250, 600));
    await btnHandle.click({ delay: randomInt(55, 140) });
    await sleep(randomInt(800, 1600));
    return { liked: true, alreadyLiked: false };
  }

  return { liked: false, alreadyLiked: false };
}

/**
 * Focuses comment box (`div[contenteditable="true"]`), types character-by-character
 * at 60-180ms per char, and presses Enter.
 */
export async function performHumanCommentOnArticle(
  page: Page,
  article: ElementHandle<HTMLElement>,
  commentText: string,
  language: AccountLanguage
): Promise<boolean> {
  const commentTriggerLabels =
    language === "id"
      ? ["Beri komentar", "Komentari", "Tulis komentar", "Comment", "Leave a comment"]
      : ["Leave a comment", "Comment", "Write a comment", "Beri komentar", "Komentari"];

  let editor = await article.$(
    'div[contenteditable="true"][role="textbox"], div[contenteditable="true"]'
  );

  if (!editor) {
    for (const label of commentTriggerLabels) {
      const trigger = await article.$(
        `[role="button"][aria-label*="${label}"]`
      );
      if (trigger) {
        await trigger.scrollIntoViewIfNeeded().catch(() => undefined);
        await sleep(randomInt(250, 550));
        await trigger.click({ delay: randomInt(50, 120) });
        await sleep(randomInt(900, 1600));
        break;
      }
    }

    // Re-check inside article or inside opened post dialog
    editor =
      (await article.$(
        'div[contenteditable="true"][role="textbox"], div[contenteditable="true"]'
      )) ??
      (await page.$(
        'div[role="dialog"] div[contenteditable="true"][role="textbox"], div[role="dialog"] div[contenteditable="true"]'
      ));
  }

  if (!editor) {
    return false;
  }

  await editor.scrollIntoViewIfNeeded().catch(() => undefined);
  await sleep(randomInt(300, 650));
  await editor.click({ delay: randomInt(60, 130) });
  await sleep(randomInt(400, 800));

  // Type character-by-character with 60–180ms random human cadence
  for (const char of commentText) {
    await page.keyboard.type(char);
    await sleep(randomInt(60, 180));
  }

  await sleep(randomInt(500, 1100));
  await page.keyboard.press("Enter");
  await sleep(randomInt(1800, 3000));

  // If Facebook opened a modal dialog for the post, close it via Escape so feed loop continues cleanly
  const hasDialog = await page.$('div[role="dialog"]');
  if (hasDialog) {
    await page.keyboard.press("Escape").catch(() => undefined);
    await sleep(randomInt(500, 900));
  }

  return true;
}
