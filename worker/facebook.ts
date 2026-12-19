import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ElementHandle, Page } from "playwright";
import type { AccountLanguage } from "@/db/schema";

export interface ExtractedFeedPost {
  handle: ElementHandle<HTMLElement>;
  postUrl: string;
  postText: string;
  author: string;
  isSponsored: boolean;
  isAlreadyLiked: boolean;
}

export interface FeedDomCandidateStats {
  totalUnique: number;
  bySelector: {
    ariaPosinset: number;
    feedUnit: number;
    feedDirectChild: number;
    roleArticle: number;
  };
}

export const FEED_CARD_CANDIDATE_SELECTORS = [
  'div[role="feed"] [aria-posinset]',
  'div[data-pagelet^="FeedUnit"]',
  'div[role="feed"] > div',
  'div[role="article"]',
] as const;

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
  prefix: "checkpoint" | "error" | "debug-empty-feed"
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

const ALREADY_LIKED_EXACT_LABELS: readonly string[] = [
  "batal suka",
  "hapus suka",
  "remove like",
  "unlike",
];

export function isCommentOrReplyLabel(ariaLabel: string): boolean {
  const normalized = ariaLabel.trim().toLowerCase();
  if (!normalized) return false;
  return (
    /^(komentar|balasan|comment|reply)\b/i.test(normalized) ||
    /\b(komentar oleh|balasan oleh|comment by|reply by)\b/i.test(normalized)
  );
}

export function classifyLikeButtonState(input: {
  ariaLabel: string;
  innerText: string;
  ariaPressed: string | null;
}): "unliked" | "already_liked" | "none" {
  const label = input.ariaLabel.trim().toLowerCase();
  const text = input.innerText.trim().toLowerCase();
  const pressed = (input.ariaPressed || "").trim().toLowerCase();

  if (
    ALREADY_LIKED_EXACT_LABELS.includes(label) ||
    ALREADY_LIKED_EXACT_LABELS.includes(text) ||
    /^(batal|hapus|remove)\s+(suka|like|super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(
      label
    )
  ) {
    return "already_liked";
  }

  const isLikeOrReactionText =
    label === "suka" ||
    label === "like" ||
    text === "suka" ||
    text === "like" ||
    /^(suka|like|super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(
      label
    );

  if (pressed === "true" && isLikeOrReactionText) {
    return "already_liked";
  }

  if (pressed !== "true") {
    if (
      label === "suka" ||
      label === "like" ||
      (label === "" && (text === "suka" || text === "like"))
    ) {
      return "unliked";
    }
  }

  return "none";
}

export function cleanFacebookPostUrl(rawHref: string): string | null {
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed === "#" || trimmed.startsWith("javascript:")) {
    return null;
  }

  try {
    const u = new URL(trimmed, "https://www.facebook.com");
    const host = u.hostname.toLowerCase();
    if (
      !host.includes("facebook.com") ||
      host === "l.facebook.com" ||
      host.startsWith("l.")
    ) {
      return null;
    }

    const lowerPath = u.pathname.toLowerCase();
    if (
      lowerPath === "/l.php" ||
      lowerPath.startsWith("/sharer") ||
      lowerPath.startsWith("/login") ||
      lowerPath.startsWith("/checkpoint")
    ) {
      return null;
    }

    const lowerSearch = u.search.toLowerCase();
    const hasStoryFbid =
      u.searchParams.has("story_fbid") || lowerSearch.includes("story_fbid=");
    const hasFbid = u.searchParams.has("fbid");
    const hasPfbid =
      lowerPath.includes("pfbid") || lowerSearch.includes("pfbid");

    const isPhotoPath = lowerPath.includes("/photo");
    const isPermalinkPath = lowerPath.includes("/permalink");
    const isPostLink =
      lowerPath.includes("/posts/") ||
      isPermalinkPath ||
      hasStoryFbid ||
      hasPfbid ||
      isPhotoPath ||
      lowerPath.includes("/reel/") ||
      lowerPath.includes("/videos/");

    if (!isPostLink) return null;

    // Avoid generic /photo or /permalink.php links that lack an item identifier
    if (
      (lowerPath === "/photo" ||
        lowerPath === "/photo/" ||
        lowerPath === "/photo.php" ||
        lowerPath === "/permalink.php") &&
      !hasStoryFbid &&
      !hasFbid &&
      !hasPfbid
    ) {
      return null;
    }

    const normalizedPath =
      u.pathname.length > 1 ? u.pathname.replace(/\/+$/, "") : u.pathname;
    const clean = new URL(`https://www.facebook.com${normalizedPath}`);
    for (const keepParam of ["story_fbid", "id", "fbid", "v"]) {
      const val = u.searchParams.get(keepParam);
      if (val) clean.searchParams.set(keepParam, val);
    }
    return clean.toString();
  } catch {
    return null;
  }
}

export function pickBestFacebookPostUrl(hrefs: string[]): string | null {
  let secondaryMatch: string | null = null;

  for (const href of hrefs) {
    const cleaned = cleanFacebookPostUrl(href);
    if (!cleaned) continue;

    const lower = cleaned.toLowerCase();
    const isPrimaryPermalink =
      lower.includes("/posts/") ||
      lower.includes("/permalink") ||
      lower.includes("story_fbid=") ||
      lower.includes("pfbid");

    if (isPrimaryPermalink) {
      return cleaned;
    }
    if (!secondaryMatch) {
      secondaryMatch = cleaned;
    }
  }

  return secondaryMatch;
}

export function buildDeterministicFallbackPostId(
  author: string,
  postText: string,
  mediaHint?: string
): string | null {
  const authorNorm = author.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 80);
  const snippetNorm = postText
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 220);
  const mediaNorm = (mediaHint || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);

  const bodyPart = snippetNorm || mediaNorm;
  const seed = [authorNorm, bodyPart].filter(Boolean).join("|");
  if (!seed) return null;

  const digest = crypto
    .createHash("sha256")
    .update(seed)
    .digest("hex")
    .slice(0, 16);
  return `fb-post://${digest}`;
}

export async function inspectFeedDomCandidates(
  page: Page
): Promise<FeedDomCandidateStats> {
  return page
    .evaluate((selectors) => {
      const [posinsetSel, feedUnitSel, feedChildSel, articleSel] = selectors;
      const posinsetEls = Array.from(document.querySelectorAll(posinsetSel));
      const feedUnitEls = Array.from(document.querySelectorAll(feedUnitSel));
      const feedChildEls = Array.from(document.querySelectorAll(feedChildSel));
      const articleEls = Array.from(document.querySelectorAll(articleSel));

      const unique = new Set<Element>([
        ...posinsetEls,
        ...feedUnitEls,
        ...feedChildEls,
        ...articleEls,
      ]);

      return {
        totalUnique: unique.size,
        bySelector: {
          ariaPosinset: posinsetEls.length,
          feedUnit: feedUnitEls.length,
          feedDirectChild: feedChildEls.length,
          roleArticle: articleEls.length,
        },
      };
    }, [...FEED_CARD_CANDIDATE_SELECTORS])
    .catch(() => ({
      totalUnique: 0,
      bySelector: {
        ariaPosinset: 0,
        feedUnit: 0,
        feedDirectChild: 0,
        roleArticle: 0,
      },
    }));
}

/**
 * Finds visible desktop feed post cards across resilient selectors,
 * deduplicating nested elements and verifying each card has a Like/Suka action button.
 */
export async function extractVisibleFeedPosts(
  page: Page
): Promise<ExtractedFeedPost[]> {
  // Query in priority order: most specific canonical post wrappers first,
  // broad `div[role="feed"] > div` last so ancestor wrappers don't collapse multiple posts.
  const prioritySelectors = [
    'div[role="feed"] [aria-posinset]',
    'div[data-pagelet^="FeedUnit"]',
    'div[role="article"]',
    'div[role="feed"] > div',
  ];

  const arrayHandle = await page
    .evaluateHandle(
      ({ selectors, alreadyLikedLabels }) => {
        const isCommentLabel = (ariaLabel: string): boolean => {
          const normalized = ariaLabel.trim().toLowerCase();
          if (!normalized) return false;
          return (
            /^(komentar|balasan|comment|reply)\b/i.test(normalized) ||
            /\b(komentar oleh|balasan oleh|comment by|reply by)\b/i.test(
              normalized
            )
          );
        };

        const isNestedCommentElement = (el: HTMLElement): boolean => {
          if (isCommentLabel(el.getAttribute("aria-label") || "")) {
            return true;
          }
          if (
            el.matches('[role="article"]') &&
            el.parentElement?.closest('[role="article"]') !== null
          ) {
            return true;
          }
          if (
            el.matches('[role="article"]') &&
            el.parentElement?.closest("ul, li") !== null &&
            el.closest('[role="feed"]') !== null
          ) {
            return true;
          }
          return false;
        };

        const isInsideNestedComment = (
          node: HTMLElement,
          rootCard: HTMLElement
        ): boolean => {
          let cur: HTMLElement | null = node.parentElement;
          while (cur && cur !== rootCard) {
            if (isCommentLabel(cur.getAttribute("aria-label") || "")) {
              return true;
            }
            if (
              cur.getAttribute("role") === "article" &&
              cur.parentElement?.closest('[role="article"]') !== null
            ) {
              return true;
            }
            cur = cur.parentElement;
          }
          return false;
        };

        const classifyButton = (
          btn: HTMLElement
        ): "unliked" | "already_liked" | "none" => {
          const label = (btn.getAttribute("aria-label") || "")
            .trim()
            .toLowerCase();
          const text = (btn.innerText || "").trim().toLowerCase();
          const pressed = (btn.getAttribute("aria-pressed") || "")
            .trim()
            .toLowerCase();

          if (
            alreadyLikedLabels.includes(label) ||
            alreadyLikedLabels.includes(text) ||
            /^(batal|hapus|remove)\s+(suka|like|super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(
              label
            )
          ) {
            return "already_liked";
          }

          const isLikeOrReaction =
            label === "suka" ||
            label === "like" ||
            text === "suka" ||
            text === "like" ||
            /^(suka|like|super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(
              label
            );

          if (pressed === "true" && isLikeOrReaction) {
            return "already_liked";
          }

          if (pressed !== "true") {
            if (
              label === "suka" ||
              label === "like" ||
              (label === "" && (text === "suka" || text === "like"))
            ) {
              return "unliked";
            }
          }

          return "none";
        };

        const hasPostLikeActionButton = (card: HTMLElement): boolean => {
          const buttons = Array.from(
            card.querySelectorAll<HTMLElement>('[role="button"], button')
          );
          for (const btn of buttons) {
            if (isInsideNestedComment(btn, card)) continue;
            const rect = btn.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) continue;
            if (classifyButton(btn) !== "none") {
              return true;
            }
          }
          return false;
        };

        const accepted: HTMLElement[] = [];

        for (const selector of selectors) {
          const nodes = Array.from(
            document.querySelectorAll<HTMLElement>(selector)
          );
          for (const el of nodes) {
            if (isNestedCommentElement(el)) continue;

            const rect = el.getBoundingClientRect();
            if (rect.height <= 120 || rect.width <= 200) continue;

            // Avoid double-counting overlapping ancestors/descendants across tiers
            if (
              accepted.some(
                (existing) =>
                  existing === el ||
                  existing.contains(el) ||
                  el.contains(existing)
              )
            ) {
              continue;
            }

            if (!hasPostLikeActionButton(el)) continue;

            accepted.push(el);
          }
        }

        // Preserve top-to-bottom DOM order
        accepted.sort((a, b) => {
          if (a === b) return 0;
          const pos = a.compareDocumentPosition(b);
          if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
          if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
          return 0;
        });

        return accepted;
      },
      {
        selectors: prioritySelectors,
        alreadyLikedLabels: [...ALREADY_LIKED_EXACT_LABELS],
      }
    )
    .catch(() => null);

  if (!arrayHandle) return [];

  const properties = await arrayHandle.getProperties().catch(() => null);
  await arrayHandle.dispose().catch(() => undefined);
  if (!properties) return [];

  const indexedHandles: Array<{
    index: number;
    handle: ElementHandle<HTMLElement>;
  }> = [];

  for (const [key, prop] of properties.entries()) {
    const idx = Number(key);
    const el = Number.isInteger(idx)
      ? (prop.asElement() as ElementHandle<HTMLElement> | null)
      : null;
    if (el) {
      indexedHandles.push({ index: idx, handle: el });
    } else {
      await prop.dispose().catch(() => undefined);
    }
  }

  indexedHandles.sort((a, b) => a.index - b.index);

  const results: ExtractedFeedPost[] = [];
  const seenResolvedUrls = new Set<string>();

  for (const { handle } of indexedHandles) {
    // Expand "Lihat selengkapnya" / "See more" in the post body (excluding comments)
    await handle
      .evaluate((el) => {
        const isCommentLabel = (ariaLabel: string): boolean => {
          const normalized = ariaLabel.trim().toLowerCase();
          if (!normalized) return false;
          return (
            /^(komentar|balasan|comment|reply)\b/i.test(normalized) ||
            /\b(komentar oleh|balasan oleh|comment by|reply by)\b/i.test(
              normalized
            )
          );
        };
        const isInsideNestedComment = (node: HTMLElement): boolean => {
          let cur: HTMLElement | null = node.parentElement;
          while (cur && cur !== el) {
            if (isCommentLabel(cur.getAttribute("aria-label") || "")) {
              return true;
            }
            if (
              cur.getAttribute("role") === "article" &&
              cur.parentElement?.closest('[role="article"]') !== null
            ) {
              return true;
            }
            cur = cur.parentElement;
          }
          return false;
        };

        const buttons = Array.from(
          el.querySelectorAll<HTMLElement>(
            'div[role="button"], span[role="button"]'
          )
        );
        for (const btn of buttons) {
          if (isInsideNestedComment(btn)) continue;
          const txt = (btn.innerText || "").trim().toLowerCase();
          if (txt === "lihat selengkapnya" || txt === "see more") {
            btn.click();
            break;
          }
        }
      })
      .catch(() => undefined);

    const metadata = await handle
      .evaluate((el, alreadyLikedLabels) => {
        const isCommentLabel = (ariaLabel: string): boolean => {
          const normalized = ariaLabel.trim().toLowerCase();
          if (!normalized) return false;
          return (
            /^(komentar|balasan|comment|reply)\b/i.test(normalized) ||
            /\b(komentar oleh|balasan oleh|comment by|reply by)\b/i.test(
              normalized
            )
          );
        };

        const isInsideNestedComment = (node: HTMLElement): boolean => {
          let cur: HTMLElement | null = node.parentElement;
          while (cur && cur !== el) {
            if (isCommentLabel(cur.getAttribute("aria-label") || "")) {
              return true;
            }
            if (
              cur.getAttribute("role") === "article" &&
              cur.parentElement?.closest('[role="article"]') !== null
            ) {
              return true;
            }
            cur = cur.parentElement;
          }
          return false;
        };

        const anchors = Array.from(
          el.querySelectorAll<HTMLAnchorElement>("a[href]")
        ).filter((a) => !isInsideNestedComment(a));
        const hrefs = anchors
          .map((a) => a.getAttribute("href") || "")
          .filter(Boolean);

        // Extract author name from heading or strong link outside comments
        let author = "";
        const authorCandidates = Array.from(
          el.querySelectorAll<HTMLElement>(
            "h2 a, h3 a, h4 a, h2, h3, h4, strong a, a[role='link'] strong, span strong"
          )
        );
        for (const node of authorCandidates) {
          if (isInsideNestedComment(node)) continue;
          const candidateText = (node.innerText || "")
            .replace(/\s+/g, " ")
            .trim();
          const lower = candidateText.toLowerCase();
          if (
            candidateText.length >= 2 &&
            candidateText.length <= 100 &&
            lower !== "bersponsor" &&
            lower !== "sponsored" &&
            lower !== "ikuti" &&
            lower !== "follow" &&
            lower !== "lihat selengkapnya" &&
            lower !== "see more"
          ) {
            author = candidateText;
            break;
          }
        }

        // Extract post message blocks outside nested comments
        const dirAutoBlocks = Array.from(
          el.querySelectorAll<HTMLElement>(
            'div[data-ad-preview="message"], div[dir="auto"]'
          )
        )
          .filter((node) => !isInsideNestedComment(node))
          .map((node) => (node.innerText || "").trim())
          .filter((txt) => txt.length >= 4);

        const fullInnerText = (el.innerText || "").trim();
        const ariaTexts = Array.from(
          el.querySelectorAll<HTMLElement>("[aria-label]")
        )
          .filter((n) => !isInsideNestedComment(n))
          .map((n) => n.getAttribute("aria-label") || "")
          .join(" ");

        const combinedLower = `${fullInnerText.slice(0, 800)} ${ariaTexts}`.toLowerCase();
        const isSponsored = /\b(bersponsor|sponsored)\b/i.test(combinedLower);

        const postText =
          dirAutoBlocks.length > 0
            ? Array.from(new Set(dirAutoBlocks)).join("\n").slice(0, 1500)
            : fullInnerText.slice(0, 1000);

        // Media hint for captionless photo/video posts when permalink href is hidden
        let mediaHint = "";
        const images = Array.from(
          el.querySelectorAll<HTMLImageElement>("img")
        ).filter((img) => !isInsideNestedComment(img));
        for (const img of images) {
          const rect = img.getBoundingClientRect();
          if (rect.width < 120 || rect.height < 120) continue;
          const alt = (img.getAttribute("alt") || "").trim();
          if (alt.length >= 4) {
            mediaHint = alt.slice(0, 120);
            break;
          }
          const src = img.getAttribute("src") || "";
          if (src) {
            try {
              const parsedSrc = new URL(src, "https://www.facebook.com");
              mediaHint = parsedSrc.pathname.slice(-80);
              break;
            } catch {
              // ignore malformed img src
            }
          }
        }

        // Detect whether this post card is already liked
        let isAlreadyLiked = false;
        const actionButtons = Array.from(
          el.querySelectorAll<HTMLElement>('[role="button"], button')
        ).filter((btn) => !isInsideNestedComment(btn));

        for (const btn of actionButtons) {
          const rect = btn.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) continue;
          const label = (btn.getAttribute("aria-label") || "")
            .trim()
            .toLowerCase();
          const text = (btn.innerText || "").trim().toLowerCase();
          const pressed = (btn.getAttribute("aria-pressed") || "")
            .trim()
            .toLowerCase();

          if (
            alreadyLikedLabels.includes(label) ||
            alreadyLikedLabels.includes(text) ||
            /^(batal|hapus|remove)\s+(suka|like|super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(
              label
            )
          ) {
            isAlreadyLiked = true;
            break;
          }

          const isLikeOrReaction =
            label === "suka" ||
            label === "like" ||
            text === "suka" ||
            text === "like" ||
            /^(suka|like|super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(
              label
            );

          if (pressed === "true" && isLikeOrReaction) {
            isAlreadyLiked = true;
            break;
          }
        }

        return {
          hrefs,
          author,
          postText: postText.trim(),
          mediaHint,
          isSponsored,
          isAlreadyLiked,
        };
      }, [...ALREADY_LIKED_EXACT_LABELS])
      .catch(() => null);

    if (!metadata) {
      await handle.dispose().catch(() => undefined);
      continue;
    }

    const resolvedUrl =
      pickBestFacebookPostUrl(metadata.hrefs) ??
      buildDeterministicFallbackPostId(
        metadata.author,
        metadata.postText,
        metadata.mediaHint
      );

    if (!resolvedUrl || seenResolvedUrls.has(resolvedUrl)) {
      await handle.dispose().catch(() => undefined);
      continue;
    }

    seenResolvedUrls.add(resolvedUrl);
    results.push({
      handle,
      postUrl: resolvedUrl,
      postText: metadata.postText,
      author: metadata.author,
      isSponsored: metadata.isSponsored,
      isAlreadyLiked: metadata.isAlreadyLiked,
    });
  }

  return results;
}

/**
 * Clicks the Like/Suka button inside a post card (any root container) while ignoring nested comments.
 */
export async function performLikeOnArticle(
  page: Page,
  article: ElementHandle<HTMLElement>,
  language: AccountLanguage
): Promise<{ liked: boolean; alreadyLiked: boolean }> {
  await article.scrollIntoViewIfNeeded().catch(() => undefined);
  await sleep(randomInt(450, 950));

  const preferredLabels =
    language === "id" ? ["suka", "like"] : ["like", "suka"];

  // Check if already liked via accessible state (supporting ID & EN, ignoring nested comments)
  const alreadyLiked = await article
    .evaluate((el, alreadyLikedLabels) => {
      const isCommentLabel = (ariaLabel: string): boolean => {
        const normalized = ariaLabel.trim().toLowerCase();
        if (!normalized) return false;
        return (
          /^(komentar|balasan|comment|reply)\b/i.test(normalized) ||
          /\b(komentar oleh|balasan oleh|comment by|reply by)\b/i.test(
            normalized
          )
        );
      };

      const isInsideNestedComment = (node: HTMLElement): boolean => {
        let cur: HTMLElement | null = node.parentElement;
        while (cur && cur !== el) {
          if (isCommentLabel(cur.getAttribute("aria-label") || "")) {
            return true;
          }
          if (
            cur.getAttribute("role") === "article" &&
            cur.parentElement?.closest('[role="article"]') !== null
          ) {
            return true;
          }
          cur = cur.parentElement;
        }
        return false;
      };

      const buttons = Array.from(
        el.querySelectorAll<HTMLElement>('[role="button"], button')
      );
      return buttons.some((btn) => {
        if (isInsideNestedComment(btn)) return false;
        const rect = btn.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const label = (btn.getAttribute("aria-label") || "")
          .trim()
          .toLowerCase();
        const text = (btn.innerText || "").trim().toLowerCase();
        const pressed = (btn.getAttribute("aria-pressed") || "")
          .trim()
          .toLowerCase();

        if (
          alreadyLikedLabels.includes(label) ||
          alreadyLikedLabels.includes(text) ||
          /^(batal|hapus|remove)\s+(suka|like|super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(
            label
          )
        ) {
          return true;
        }

        const isLikeOrReaction =
          label === "suka" ||
          label === "like" ||
          text === "suka" ||
          text === "like" ||
          /^(suka|like|super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(
            label
          );

        return pressed === "true" && isLikeOrReaction;
      });
    }, [...ALREADY_LIKED_EXACT_LABELS])
    .catch(() => false);

  if (alreadyLiked) {
    return { liked: false, alreadyLiked: true };
  }

  const btnJsHandle = await article
    .evaluateHandle((el, labels) => {
      const isCommentLabel = (ariaLabel: string): boolean => {
        const normalized = ariaLabel.trim().toLowerCase();
        if (!normalized) return false;
        return (
          /^(komentar|balasan|comment|reply)\b/i.test(normalized) ||
          /\b(komentar oleh|balasan oleh|comment by|reply by)\b/i.test(
            normalized
          )
        );
      };

      const isInsideNestedComment = (node: HTMLElement): boolean => {
        let cur: HTMLElement | null = node.parentElement;
        while (cur && cur !== el) {
          if (isCommentLabel(cur.getAttribute("aria-label") || "")) {
            return true;
          }
          if (
            cur.getAttribute("role") === "article" &&
            cur.parentElement?.closest('[role="article"]') !== null
          ) {
            return true;
          }
          cur = cur.parentElement;
        }
        return false;
      };

      const buttons = Array.from(
        el.querySelectorAll<HTMLElement>('[role="button"], button')
      ).filter((btn) => {
        if (isInsideNestedComment(btn)) return false;
        const rect = btn.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });

      // Prefer exact aria-label match in configured language order
      for (const targetLabel of labels) {
        const foundByAria = buttons.find((btn) => {
          const aria = (btn.getAttribute("aria-label") || "")
            .trim()
            .toLowerCase();
          const pressed = (btn.getAttribute("aria-pressed") || "")
            .trim()
            .toLowerCase();
          return aria === targetLabel && pressed !== "true";
        });
        if (foundByAria) return foundByAria;
      }

      // Fallback to visible text match when aria-label is absent
      for (const targetLabel of labels) {
        const foundByText = buttons.find((btn) => {
          const aria = (btn.getAttribute("aria-label") || "")
            .trim()
            .toLowerCase();
          const text = (btn.innerText || "").trim().toLowerCase();
          const pressed = (btn.getAttribute("aria-pressed") || "")
            .trim()
            .toLowerCase();
          return aria === "" && text === targetLabel && pressed !== "true";
        });
        if (foundByText) return foundByText;
      }

      return null;
    }, preferredLabels)
    .catch(() => null);

  if (!btnJsHandle) {
    return { liked: false, alreadyLiked: false };
  }

  const btnHandle = btnJsHandle.asElement() as ElementHandle<HTMLElement> | null;
  if (!btnHandle) {
    await btnJsHandle.dispose().catch(() => undefined);
    return { liked: false, alreadyLiked: false };
  }

  try {
    await btnHandle.scrollIntoViewIfNeeded().catch(() => undefined);
    await sleep(randomInt(250, 600));
    await btnHandle.click({ delay: randomInt(55, 140) });
    await sleep(randomInt(800, 1600));
    return { liked: true, alreadyLiked: false };
  } finally {
    await btnHandle.dispose().catch(() => undefined);
  }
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
