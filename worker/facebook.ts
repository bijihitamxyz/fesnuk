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

export interface FeedRejectionStats {
  totalCandidates: number;
  accepted: number;
  rejectedNested: number;
  rejectedComment: number;
  rejectedSmall: number;
  rejectedSponsored: number;
  rejectedNoLikeBtn: number;
  rejectedNoUrl: number;
  bottomUpLikeBtns: number;
  firstArticleButtonLabels: string[];
}

export interface FeedMainDiagnostics {
  hasMain: boolean;
  bottomUpLikeBtns: number;
  mainButtonAriaLabels: string[];
  mainAdRenderingRoles: string[];
  mainTextPreview: string;
}

export interface FeedDomCandidateStats {
  totalUnique: number;
  bySelector: {
    ariaPosinset: number;
    feedUnit: number;
    feedDirectChild: number;
    roleArticle: number;
    bottomUp: number;
  };
  mainDiagnostics: FeedMainDiagnostics;
  rejectionSummary: FeedRejectionStats;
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

export interface LikeButtonDescriptor {
  ariaLabel: string;
  innerText: string;
  ariaPressed: string | null;
  hasLikeRenderingRole?: boolean;
}

export function isCommentOrReplyLabel(ariaLabel: string): boolean {
  const normalized = ariaLabel.trim().toLowerCase();
  if (!normalized) return false;
  return (
    /^(komentar|balasan|comment|reply)\b/i.test(normalized) ||
    /\b(komentar oleh|balasan oleh|comment by|reply by)\b/i.test(normalized)
  );
}

export function isCommentAreaAriaLabel(ariaLabel: string): boolean {
  const normalized = ariaLabel.trim().toLowerCase();
  if (!normalized) return false;
  return (
    /\b(comment by|komentar oleh|reply by|balasan oleh)\b/i.test(normalized) ||
    isCommentOrReplyLabel(normalized)
  );
}

export function isBottomUpLikeAriaLabel(ariaLabel: string): boolean {
  const label = ariaLabel.trim().toLowerCase();
  if (!label) return false;
  if (
    /\b(remove\s+like|unlike|batal\s+suka|hapus\s+suka|comment|komentar|reply|balasan|share|bagikan|send|kirim|like\s+page|suka\s+halaman|sukai\s+halaman)\b/i.test(
      label
    ) ||
    /^(batal|hapus|remove)\s+(suka|like|super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(
      label
    )
  ) {
    return false;
  }
  return (
    label === "like" ||
    label === "suka" ||
    label === "change like reaction" ||
    label === "ubah reaksi suka" ||
    /^change\s+like\b/i.test(label) ||
    /^ubah\s+reaksi\s+suka\b/i.test(label) ||
    /^(like|suka)(?:\b|[\s:,(\d-]|$)/i.test(label)
  );
}

export function classifyLikeButtonState(
  input: LikeButtonDescriptor
): "unliked" | "already_liked" | "none" {
  const label = input.ariaLabel.trim().toLowerCase();
  const text = input.innerText.replace(/\s+/g, " ").trim().toLowerCase();
  const pressed = (input.ariaPressed || "").trim().toLowerCase();
  const hasRoleAttr = Boolean(input.hasLikeRenderingRole);

  // Exclude non-Like action buttons (and comment-like labels such as "Like comment")
  if (
    /\b(comment|komentar|share|bagikan|send|kirim)\b/i.test(label)
  ) {
    return "none";
  }

  // Already-liked states via explicit aria-label / text
  if (
    ALREADY_LIKED_EXACT_LABELS.includes(label) ||
    ALREADY_LIKED_EXACT_LABELS.includes(text) ||
    /\b(remove like|unlike|batal suka|hapus suka)\b/i.test(label) ||
    /^(batal|hapus|remove)\s+(suka|like|super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(
      label
    )
  ) {
    return "already_liked";
  }

  const isLikeAriaLabel =
    label === "like" ||
    label === "suka" ||
    label === "change like reaction" ||
    /^(like|suka)(?:\b|[\s:,(\d-]|$)/i.test(label);

  const isCleanLikeText = text === "like" || text === "suka";

  const isOtherReactionAria =
    label === "liked" ||
    /^(super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(label);

  if (
    pressed === "true" &&
    (hasRoleAttr || isLikeAriaLabel || isCleanLikeText || isOtherReactionAria)
  ) {
    return "already_liked";
  }

  if (pressed !== "true" && (hasRoleAttr || isLikeAriaLabel || isCleanLikeText)) {
    return "unliked";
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
    const isSharePostPath =
      lowerPath.includes("/share/p/") ||
      lowerPath.includes("/share/v/") ||
      lowerPath.includes("/share/r/");
    const isWatchVideoPath =
      lowerPath.startsWith("/watch") && u.searchParams.has("v");
    const isPostLink =
      lowerPath.includes("/posts/") ||
      isPermalinkPath ||
      isSharePostPath ||
      isWatchVideoPath ||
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

const EMPTY_REJECTION_STATS: FeedRejectionStats = {
  totalCandidates: 0,
  accepted: 0,
  rejectedNested: 0,
  rejectedComment: 0,
  rejectedSmall: 0,
  rejectedSponsored: 0,
  rejectedNoLikeBtn: 0,
  rejectedNoUrl: 0,
  bottomUpLikeBtns: 0,
  firstArticleButtonLabels: [],
};

const EMPTY_MAIN_DIAGNOSTICS: FeedMainDiagnostics = {
  hasMain: false,
  bottomUpLikeBtns: 0,
  mainButtonAriaLabels: [],
  mainAdRenderingRoles: [],
  mainTextPreview: "",
};

export async function inspectFeedDomCandidates(
  page: Page
): Promise<FeedDomCandidateStats> {
  return page
    .evaluate(
      ({ selectors, alreadyLikedLabels }) => {
        const [posinsetSel, feedUnitSel, feedChildSel, articleSel] = selectors;
        const mainEl = document.querySelector<HTMLElement>('[role="main"]');
        const hasMain = mainEl !== null;
        const searchRoot: HTMLElement = mainEl ?? document.body;

        const posinsetEls = Array.from(
          searchRoot.querySelectorAll<HTMLElement>(posinsetSel)
        );
        const feedUnitEls = Array.from(
          searchRoot.querySelectorAll<HTMLElement>(feedUnitSel)
        );
        const feedChildEls = Array.from(
          searchRoot.querySelectorAll<HTMLElement>(feedChildSel)
        );
        const articleEls = Array.from(
          searchRoot.querySelectorAll<HTMLElement>(articleSel)
        );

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

        const isInsideCommentArea = (
          node: HTMLElement,
          root: HTMLElement
        ): boolean => {
          let cur: HTMLElement | null = node.parentElement;
          while (cur && cur !== root && cur !== document.body) {
            const aria = (cur.getAttribute("aria-label") || "")
              .trim()
              .toLowerCase();
            if (
              /\b(comment by|komentar oleh|reply by|balasan oleh)\b/i.test(
                aria
              ) ||
              isCommentLabel(aria)
            ) {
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

        const isBottomUpLikeAria = (ariaLabel: string): boolean => {
          const label = ariaLabel.trim().toLowerCase();
          if (!label) return false;
          if (
            /\b(remove\s+like|unlike|batal\s+suka|hapus\s+suka|comment|komentar|reply|balasan|share|bagikan|send|kirim|like\s+page|suka\s+halaman|sukai\s+halaman)\b/i.test(
              label
            ) ||
            /^(batal|hapus|remove)\s+(suka|like|super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(
              label
            )
          ) {
            return false;
          }
          return (
            label === "like" ||
            label === "suka" ||
            label === "change like reaction" ||
            label === "ubah reaksi suka" ||
            /^change\s+like\b/i.test(label) ||
            /^ubah\s+reaksi\s+suka\b/i.test(label) ||
            /^(like|suka)(?:\b|[\s:,(\d-]|$)/i.test(label)
          );
        };

        const isCountOnlyLikeAria = (ariaLabel: string): boolean => {
          const label = ariaLabel.trim().toLowerCase();
          if (
            label === "like" ||
            label === "suka" ||
            label === "change like reaction" ||
            label === "ubah reaksi suka"
          ) {
            return false;
          }
          return /\d|\b(people|orang|others|lainnya|reactions|reaksi)\b/i.test(
            label
          );
        };

        const isCommentOrShareBtn = (btn: HTMLElement): boolean => {
          const label = (btn.getAttribute("aria-label") || "")
            .trim()
            .toLowerCase();
          const text = (btn.innerText || "")
            .replace(/\s+/g, " ")
            .trim()
            .toLowerCase();
          const roleAttr = (
            btn.getAttribute("data-ad-rendering-role") ||
            btn
              .querySelector<HTMLElement>("[data-ad-rendering-role]")
              ?.getAttribute("data-ad-rendering-role") ||
            ""
          )
            .trim()
            .toLowerCase();

          if (roleAttr === "comment_button" || roleAttr === "share_button") {
            return true;
          }

          const matches = (value: string): boolean => {
            if (!value || value.length > 80) return false;
            return (
              /^(comment|leave a comment|write a comment|komentar|beri komentar|tulis komentar|komentari|share|send this to friends|bagikan|kirim ini ke teman)\b/i.test(
                value
              ) ||
              /\b(leave a comment|beri komentar|bagikan postingan|share post)\b/i.test(
                value
              )
            );
          };

          return matches(label) || matches(text);
        };

        const getTopLevelButtonsIn = (container: HTMLElement): HTMLElement[] => {
          const all = Array.from(
            container.querySelectorAll<HTMLElement>(
              'div[role="button"], span[role="button"], button'
            )
          );
          return all.filter(
            (btn) => !all.some((other) => other !== btn && other.contains(btn))
          );
        };

        const findBottomUpLikeButtons = (root: HTMLElement): HTMLElement[] => {
          const matched = new Map<HTMLElement, boolean>();
          const addMatch = (btn: HTMLElement, strong: boolean): void => {
            if (!root.contains(btn)) return;
            if (isInsideCommentArea(btn, root)) return;
            const rect = btn.getBoundingClientRect();
            if (
              rect.width === 0 &&
              rect.height === 0 &&
              btn.getClientRects().length === 0
            ) {
              return;
            }
            const prev = matched.get(btn);
            if (prev === undefined || (!prev && strong)) {
              matched.set(btn, strong);
            }
          };

          // a1. [data-ad-rendering-role="like_button"]
          const roleLikeNodes = Array.from(
            root.querySelectorAll<HTMLElement>(
              '[data-ad-rendering-role="like_button"]'
            )
          );
          for (const node of roleLikeNodes) {
            const target =
              node.closest<HTMLElement>('[role="button"], button') ??
              node.querySelector<HTMLElement>('[role="button"], button') ??
              node;
            const aria = (target.getAttribute("aria-label") || "")
              .trim()
              .toLowerCase();
            if (/\b(comment|komentar|reply|balasan)\b/i.test(aria)) continue;
            addMatch(target, true);
          }

          // a2. div[role="button"], span[role="button"], button with Like/Suka aria-label
          const allButtons = Array.from(
            root.querySelectorAll<HTMLElement>(
              'div[role="button"], span[role="button"], button'
            )
          );
          for (const btn of allButtons) {
            const aria = btn.getAttribute("aria-label") || "";
            if (isBottomUpLikeAria(aria)) {
              addMatch(btn, !isCountOnlyLikeAria(aria));
            }
          }

          // a3. First button in an action bar adjacent to Comment/Komentar or Share/Bagikan
          for (const btn of allButtons) {
            if (isInsideCommentArea(btn, root)) continue;
            if (!isCommentOrShareBtn(btn)) continue;

            let bar: HTMLElement | null = btn.parentElement;
            let barButtons = bar ? getTopLevelButtonsIn(bar) : [];
            if (
              bar &&
              barButtons.length < 2 &&
              bar.parentElement &&
              bar.parentElement !== root &&
              bar.parentElement !== document.body
            ) {
              const parentBar = bar.parentElement;
              const parentBarButtons = getTopLevelButtonsIn(parentBar);
              const parentRect = parentBar.getBoundingClientRect();
              if (
                parentBarButtons.length >= 2 &&
                parentBarButtons.length <= 5 &&
                (parentRect.height === 0 || parentRect.height <= 96)
              ) {
                bar = parentBar;
                barButtons = parentBarButtons;
              }
            }

            if (barButtons.length < 2 || barButtons.length > 5) continue;
            const firstBtn = barButtons[0];
            if (!firstBtn || firstBtn === btn) continue;
            if (isCommentOrShareBtn(firstBtn)) continue;
            const firstAria = (firstBtn.getAttribute("aria-label") || "")
              .trim()
              .toLowerCase();
            if (
              /\b(comment|komentar|reply|balasan|share|bagikan|send|kirim)\b/i.test(
                firstAria
              )
            ) {
              continue;
            }
            const firstRect = firstBtn.getBoundingClientRect();
            const siblingRect = btn.getBoundingClientRect();
            if (
              firstRect.height > 0 &&
              siblingRect.height > 0 &&
              Math.abs(firstRect.top - siblingRect.top) > 32
            ) {
              continue;
            }
            addMatch(firstBtn, true);
          }

          // Drop inner buttons nested inside another matched button
          const entries = Array.from(matched.entries());
          const dedupedNested = entries.filter(
            ([btn]) =>
              !entries.some(
                ([other]) => other !== btn && other.contains(btn)
              )
          );

          // Avoid double-counting a reaction-summary count pill ("Like: 5 people")
          // when a strong action-bar Like button sits right below it on the same post.
          const strongEntries = dedupedNested.filter(([, strong]) => strong);
          const result: HTMLElement[] = [];
          for (const [btn, strong] of dedupedNested) {
            if (strong) {
              result.push(btn);
              continue;
            }
            const weakRect = btn.getBoundingClientRect();
            const shadowedByStrong = strongEntries.some(([strongBtn]) => {
              const strongRect = strongBtn.getBoundingClientRect();
              if (weakRect.height > 0 && strongRect.height > 0) {
                return Math.abs(weakRect.top - strongRect.top) <= 140;
              }
              return false;
            });
            if (!shadowedByStrong) {
              result.push(btn);
            }
          }

          return result;
        };

        const findBottomUpPostCard = (
          likeBtn: HTMLElement,
          root: HTMLElement,
          primaryLikeButtons: HTMLElement[]
        ): HTMLElement | null => {
          let bestContainer: HTMLElement | null = null;
          let cur: HTMLElement | null = likeBtn.parentElement;

          while (
            cur &&
            cur !== root &&
            cur !== document.body &&
            cur !== document.documentElement
          ) {
            let containedCount = 0;
            for (const candidateBtn of primaryLikeButtons) {
              if (cur.contains(candidateBtn)) {
                containedCount += 1;
                if (containedCount > 1) break;
              }
            }

            if (containedCount > 1) {
              break;
            }

            const rect = cur.getBoundingClientRect();
            const hasText = (cur.innerText || "").trim().length > 0;
            if (
              containedCount === 1 &&
              rect.width >= 350 &&
              rect.width <= 850 &&
              rect.height > 150 &&
              hasText
            ) {
              bestContainer = cur;
            }

            cur = cur.parentElement;
          }

          return bestContainer;
        };

        const primaryLikeButtons = findBottomUpLikeButtons(searchRoot);
        const bottomUpCardSet = new Set<HTMLElement>();
        for (const likeBtn of primaryLikeButtons) {
          const card = findBottomUpPostCard(
            likeBtn,
            searchRoot,
            primaryLikeButtons
          );
          if (card) {
            bottomUpCardSet.add(card);
          }
        }
        const bottomUpEls = Array.from(bottomUpCardSet);

        const unique = new Set<HTMLElement>([
          ...bottomUpEls,
          ...posinsetEls,
          ...feedUnitEls,
          ...feedChildEls,
          ...articleEls,
        ]);

        // Direct [role="main"] diagnostics for empty-feed troubleshooting
        const mainButtonAriaLabels: string[] = [];
        const mainAdRenderingRoles: string[] = [];
        if (mainEl) {
          const seenMainAria = new Set<string>();
          const mainRoleButtons = Array.from(
            mainEl.querySelectorAll<HTMLElement>('[role="button"]')
          );
          for (const btn of mainRoleButtons) {
            const aria = (btn.getAttribute("aria-label") || "").trim();
            if (aria && !seenMainAria.has(aria)) {
              seenMainAria.add(aria);
              mainButtonAriaLabels.push(aria);
              if (mainButtonAriaLabels.length >= 15) break;
            }
          }

          const seenAdRoles = new Set<string>();
          const adRoleEls = Array.from(
            mainEl.querySelectorAll<HTMLElement>("[data-ad-rendering-role]")
          );
          for (const el of adRoleEls) {
            const roleVal = (
              el.getAttribute("data-ad-rendering-role") || ""
            ).trim();
            if (roleVal && !seenAdRoles.has(roleVal)) {
              seenAdRoles.add(roleVal);
              mainAdRenderingRoles.push(roleVal);
              if (mainAdRenderingRoles.length >= 10) break;
            }
          }
        }
        const mainTextPreview = mainEl
          ? (mainEl.innerText || "").replace(/\s+/g, " ").trim().slice(0, 120)
          : "";

        const isCommentElement = (el: HTMLElement): boolean => {
          if (isCommentLabel(el.getAttribute("aria-label") || "")) {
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

        const isNestedArticleElement = (el: HTMLElement): boolean =>
          el.matches('[role="article"]') &&
          el.parentElement?.closest('[role="article"]') !== null;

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

        const isSponsoredCard = (card: HTMLElement): boolean => {
          const ariaNodes = Array.from(
            card.querySelectorAll<HTMLElement>("[aria-label]")
          );
          for (const n of ariaNodes) {
            if (isInsideNestedComment(n, card)) continue;
            const aria = (n.getAttribute("aria-label") || "")
              .trim()
              .toLowerCase();
            if (/\b(bersponsor|sponsored)\b/i.test(aria)) {
              return true;
            }
          }

          const adLinks = Array.from(
            card.querySelectorAll<HTMLAnchorElement>(
              'a[href*="/ads/about"], a[href*="ad_id="]'
            )
          );
          if (adLinks.some((a) => !isInsideNestedComment(a, card))) {
            return true;
          }

          const headerNodes = Array.from(
            card.querySelectorAll<HTMLElement>("a, span")
          );
          for (const n of headerNodes) {
            if (isInsideNestedComment(n, card)) continue;
            if (n.closest('div[data-ad-preview="message"]')) continue;
            const txt = (n.innerText || "")
              .replace(/\s+/g, " ")
              .trim()
              .toLowerCase();
            if (txt === "sponsored" || txt === "bersponsor") {
              return true;
            }
          }

          const headText = (card.innerText || "").slice(0, 350);
          return /^(?:bersponsor|sponsored)(?:\s*[·•\-].*)?$/im.test(headText);
        };

        const classifyButton = (
          btn: HTMLElement
        ): "unliked" | "already_liked" | "none" => {
          const label = (btn.getAttribute("aria-label") || "")
            .trim()
            .toLowerCase();
          const text = (btn.innerText || "")
            .replace(/\s+/g, " ")
            .trim()
            .toLowerCase();
          const pressed = (btn.getAttribute("aria-pressed") || "")
            .trim()
            .toLowerCase();
          const hasRoleAttr =
            btn.getAttribute("data-ad-rendering-role") === "like_button" ||
            btn.querySelector('[data-ad-rendering-role="like_button"]') !== null;

          if (/\b(comment|komentar|share|bagikan|send|kirim)\b/i.test(label)) {
            return "none";
          }

          if (
            alreadyLikedLabels.includes(label) ||
            alreadyLikedLabels.includes(text) ||
            /\b(remove like|unlike|batal suka|hapus suka)\b/i.test(label) ||
            /^(batal|hapus|remove)\s+(suka|like|super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(
              label
            )
          ) {
            return "already_liked";
          }

          const isLikeAriaLabel =
            label === "like" ||
            label === "suka" ||
            label === "change like reaction" ||
            /^(like|suka)(?:\b|[\s:,(\d-]|$)/i.test(label);
          const isCleanLikeText = text === "like" || text === "suka";
          const isOtherReactionAria =
            label === "liked" ||
            /^(super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(
              label
            );

          if (
            pressed === "true" &&
            (hasRoleAttr ||
              isLikeAriaLabel ||
              isCleanLikeText ||
              isOtherReactionAria)
          ) {
            return "already_liked";
          }

          if (
            pressed !== "true" &&
            (hasRoleAttr || isLikeAriaLabel || isCleanLikeText)
          ) {
            return "unliked";
          }

          return "none";
        };

        const hasPostLikeActionButton = (card: HTMLElement): boolean => {
          const buttons = Array.from(
            card.querySelectorAll<HTMLElement>(
              'div[role="button"], span[role="button"], button'
            )
          );
          for (const btn of buttons) {
            if (isInsideNestedComment(btn, card)) continue;
            if (classifyButton(btn) !== "none") {
              return true;
            }
          }
          return false;
        };

        const collectButtonSamples = (card: HTMLElement): string[] => {
          const samples: string[] = [];
          const seen = new Set<string>();
          const buttons = Array.from(
            card.querySelectorAll<HTMLElement>(
              'div[role="button"], span[role="button"], button'
            )
          );
          for (const btn of buttons) {
            if (isInsideNestedComment(btn, card)) continue;
            const aria = (btn.getAttribute("aria-label") || "").trim();
            const roleAttr =
              btn.getAttribute("data-ad-rendering-role") ||
              btn
                .querySelector<HTMLElement>("[data-ad-rendering-role]")
                ?.getAttribute("data-ad-rendering-role") ||
              "";
            const text = (btn.innerText || "")
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 24);
            let entry = "";
            if (aria) {
              entry = roleAttr ? `${aria} [role=${roleAttr}]` : aria;
            } else if (roleAttr || text) {
              entry = `(no-aria${roleAttr ? ` role=${roleAttr}` : ""}${text ? ` text="${text}"` : ""})`;
            }
            if (entry && !seen.has(entry)) {
              seen.add(entry);
              samples.push(entry);
              if (samples.length >= 12) break;
            }
          }
          return samples;
        };

        const firstSampleArticle =
          articleEls.find(
            (el) => !isCommentElement(el) && !isNestedArticleElement(el)
          ) ?? articleEls[0];

        const rejectionSummary = {
          totalCandidates: 0,
          accepted: 0,
          rejectedNested: 0,
          rejectedComment: 0,
          rejectedSmall: 0,
          rejectedSponsored: 0,
          rejectedNoLikeBtn: 0,
          rejectedNoUrl: 0,
          bottomUpLikeBtns: primaryLikeButtons.length,
          firstArticleButtonLabels: firstSampleArticle
            ? collectButtonSamples(firstSampleArticle)
            : [],
        };

        const seen = new Set<HTMLElement>();
        const accepted: HTMLElement[] = [];

        // Strategy 1 (primary): bottom-up post card containers
        for (const el of bottomUpEls) {
          if (seen.has(el)) continue;
          seen.add(el);
          rejectionSummary.totalCandidates += 1;

          if (isCommentElement(el)) {
            rejectionSummary.rejectedComment += 1;
            continue;
          }

          if (
            accepted.some(
              (existing) => existing.contains(el) || el.contains(existing)
            )
          ) {
            rejectionSummary.rejectedNested += 1;
            continue;
          }

          if (isSponsoredCard(el)) {
            rejectionSummary.rejectedSponsored += 1;
            continue;
          }

          const hasAnyIdentity =
            (el.innerText || "").trim().length > 0 ||
            el.querySelector("a[href], img, video") !== null;
          if (!hasAnyIdentity) {
            rejectionSummary.rejectedNoUrl += 1;
            continue;
          }

          accepted.push(el);
          rejectionSummary.accepted += 1;
        }

        // Strategy 2 (legacy fallback): canonical selectors inside searchRoot
        const priorityOrder = [
          posinsetEls,
          feedUnitEls,
          articleEls,
          feedChildEls,
        ];

        for (const list of priorityOrder) {
          for (const el of list) {
            if (seen.has(el)) continue;
            seen.add(el);
            rejectionSummary.totalCandidates += 1;

            if (isCommentElement(el)) {
              rejectionSummary.rejectedComment += 1;
              continue;
            }

            if (
              isNestedArticleElement(el) ||
              accepted.some(
                (existing) => existing.contains(el) || el.contains(existing)
              )
            ) {
              rejectionSummary.rejectedNested += 1;
              continue;
            }

            const rect = el.getBoundingClientRect();
            if (rect.height < 80 || rect.width < 180) {
              rejectionSummary.rejectedSmall += 1;
              continue;
            }

            if (isSponsoredCard(el)) {
              rejectionSummary.rejectedSponsored += 1;
              continue;
            }

            if (!hasPostLikeActionButton(el)) {
              rejectionSummary.rejectedNoLikeBtn += 1;
              continue;
            }

            const hasAnyIdentity =
              (el.innerText || "").trim().length > 0 ||
              el.querySelector("a[href], img, video") !== null;
            if (!hasAnyIdentity) {
              rejectionSummary.rejectedNoUrl += 1;
              continue;
            }

            accepted.push(el);
            rejectionSummary.accepted += 1;
          }
        }

        return {
          totalUnique: unique.size,
          bySelector: {
            ariaPosinset: posinsetEls.length,
            feedUnit: feedUnitEls.length,
            feedDirectChild: feedChildEls.length,
            roleArticle: articleEls.length,
            bottomUp: bottomUpEls.length,
          },
          mainDiagnostics: {
            hasMain,
            bottomUpLikeBtns: primaryLikeButtons.length,
            mainButtonAriaLabels,
            mainAdRenderingRoles,
            mainTextPreview,
          },
          rejectionSummary,
        };
      },
      {
        selectors: [...FEED_CARD_CANDIDATE_SELECTORS],
        alreadyLikedLabels: [...ALREADY_LIKED_EXACT_LABELS],
      }
    )
    .catch(() => ({
      totalUnique: 0,
      bySelector: {
        ariaPosinset: 0,
        feedUnit: 0,
        feedDirectChild: 0,
        roleArticle: 0,
        bottomUp: 0,
      },
      mainDiagnostics: {
        ...EMPTY_MAIN_DIAGNOSTICS,
        mainButtonAriaLabels: [],
        mainAdRenderingRoles: [],
      },
      rejectionSummary: { ...EMPTY_REJECTION_STATS, firstArticleButtonLabels: [] },
    }));
}

/**
 * Finds desktop feed post cards across resilient selectors,
 * deduplicating nested elements, skipping ads and comments,
 * and verifying each card has a Like/Suka action button in the DOM.
 */
export async function extractVisibleFeedPosts(
  page: Page,
  onDiagnostics?: (stats: FeedRejectionStats) => void
): Promise<ExtractedFeedPost[]> {
  // Query in priority order: most specific canonical post wrappers first,
  // broad `div[role="feed"] > div` last so ancestor wrappers don't collapse multiple posts.
  const prioritySelectors = [
    'div[role="feed"] [aria-posinset]',
    'div[data-pagelet^="FeedUnit"]',
    'div[role="article"]',
    'div[role="feed"] > div',
  ];

  const evalHandle = await page
    .evaluateHandle(
      ({ selectors, alreadyLikedLabels }) => {
        const mainEl = document.querySelector<HTMLElement>('[role="main"]');
        const searchRoot: HTMLElement = mainEl ?? document.body;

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

        const isInsideCommentArea = (
          node: HTMLElement,
          root: HTMLElement
        ): boolean => {
          let cur: HTMLElement | null = node.parentElement;
          while (cur && cur !== root && cur !== document.body) {
            const aria = (cur.getAttribute("aria-label") || "")
              .trim()
              .toLowerCase();
            if (
              /\b(comment by|komentar oleh|reply by|balasan oleh)\b/i.test(
                aria
              ) ||
              isCommentLabel(aria)
            ) {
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

        const isBottomUpLikeAria = (ariaLabel: string): boolean => {
          const label = ariaLabel.trim().toLowerCase();
          if (!label) return false;
          if (
            /\b(remove\s+like|unlike|batal\s+suka|hapus\s+suka|comment|komentar|reply|balasan|share|bagikan|send|kirim|like\s+page|suka\s+halaman|sukai\s+halaman)\b/i.test(
              label
            ) ||
            /^(batal|hapus|remove)\s+(suka|like|super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(
              label
            )
          ) {
            return false;
          }
          return (
            label === "like" ||
            label === "suka" ||
            label === "change like reaction" ||
            label === "ubah reaksi suka" ||
            /^change\s+like\b/i.test(label) ||
            /^ubah\s+reaksi\s+suka\b/i.test(label) ||
            /^(like|suka)(?:\b|[\s:,(\d-]|$)/i.test(label)
          );
        };

        const isCountOnlyLikeAria = (ariaLabel: string): boolean => {
          const label = ariaLabel.trim().toLowerCase();
          if (
            label === "like" ||
            label === "suka" ||
            label === "change like reaction" ||
            label === "ubah reaksi suka"
          ) {
            return false;
          }
          return /\d|\b(people|orang|others|lainnya|reactions|reaksi)\b/i.test(
            label
          );
        };

        const isCommentOrShareBtn = (btn: HTMLElement): boolean => {
          const label = (btn.getAttribute("aria-label") || "")
            .trim()
            .toLowerCase();
          const text = (btn.innerText || "")
            .replace(/\s+/g, " ")
            .trim()
            .toLowerCase();
          const roleAttr = (
            btn.getAttribute("data-ad-rendering-role") ||
            btn
              .querySelector<HTMLElement>("[data-ad-rendering-role]")
              ?.getAttribute("data-ad-rendering-role") ||
            ""
          )
            .trim()
            .toLowerCase();

          if (roleAttr === "comment_button" || roleAttr === "share_button") {
            return true;
          }

          const matches = (value: string): boolean => {
            if (!value || value.length > 80) return false;
            return (
              /^(comment|leave a comment|write a comment|komentar|beri komentar|tulis komentar|komentari|share|send this to friends|bagikan|kirim ini ke teman)\b/i.test(
                value
              ) ||
              /\b(leave a comment|beri komentar|bagikan postingan|share post)\b/i.test(
                value
              )
            );
          };

          return matches(label) || matches(text);
        };

        const getTopLevelButtonsIn = (container: HTMLElement): HTMLElement[] => {
          const all = Array.from(
            container.querySelectorAll<HTMLElement>(
              'div[role="button"], span[role="button"], button'
            )
          );
          return all.filter(
            (btn) => !all.some((other) => other !== btn && other.contains(btn))
          );
        };

        const findBottomUpLikeButtons = (root: HTMLElement): HTMLElement[] => {
          const matched = new Map<HTMLElement, boolean>();
          const addMatch = (btn: HTMLElement, strong: boolean): void => {
            if (!root.contains(btn)) return;
            if (isInsideCommentArea(btn, root)) return;
            const rect = btn.getBoundingClientRect();
            if (
              rect.width === 0 &&
              rect.height === 0 &&
              btn.getClientRects().length === 0
            ) {
              return;
            }
            const prev = matched.get(btn);
            if (prev === undefined || (!prev && strong)) {
              matched.set(btn, strong);
            }
          };

          // a1. [data-ad-rendering-role="like_button"]
          const roleLikeNodes = Array.from(
            root.querySelectorAll<HTMLElement>(
              '[data-ad-rendering-role="like_button"]'
            )
          );
          for (const node of roleLikeNodes) {
            const target =
              node.closest<HTMLElement>('[role="button"], button') ??
              node.querySelector<HTMLElement>('[role="button"], button') ??
              node;
            const aria = (target.getAttribute("aria-label") || "")
              .trim()
              .toLowerCase();
            if (/\b(comment|komentar|reply|balasan)\b/i.test(aria)) continue;
            addMatch(target, true);
          }

          // a2. div[role="button"], span[role="button"], button with Like/Suka aria-label
          const allButtons = Array.from(
            root.querySelectorAll<HTMLElement>(
              'div[role="button"], span[role="button"], button'
            )
          );
          for (const btn of allButtons) {
            const aria = btn.getAttribute("aria-label") || "";
            if (isBottomUpLikeAria(aria)) {
              addMatch(btn, !isCountOnlyLikeAria(aria));
            }
          }

          // a3. First button in an action bar adjacent to Comment/Komentar or Share/Bagikan
          for (const btn of allButtons) {
            if (isInsideCommentArea(btn, root)) continue;
            if (!isCommentOrShareBtn(btn)) continue;

            let bar: HTMLElement | null = btn.parentElement;
            let barButtons = bar ? getTopLevelButtonsIn(bar) : [];
            if (
              bar &&
              barButtons.length < 2 &&
              bar.parentElement &&
              bar.parentElement !== root &&
              bar.parentElement !== document.body
            ) {
              const parentBar = bar.parentElement;
              const parentBarButtons = getTopLevelButtonsIn(parentBar);
              const parentRect = parentBar.getBoundingClientRect();
              if (
                parentBarButtons.length >= 2 &&
                parentBarButtons.length <= 5 &&
                (parentRect.height === 0 || parentRect.height <= 96)
              ) {
                bar = parentBar;
                barButtons = parentBarButtons;
              }
            }

            if (barButtons.length < 2 || barButtons.length > 5) continue;
            const firstBtn = barButtons[0];
            if (!firstBtn || firstBtn === btn) continue;
            if (isCommentOrShareBtn(firstBtn)) continue;
            const firstAria = (firstBtn.getAttribute("aria-label") || "")
              .trim()
              .toLowerCase();
            if (
              /\b(comment|komentar|reply|balasan|share|bagikan|send|kirim)\b/i.test(
                firstAria
              )
            ) {
              continue;
            }
            const firstRect = firstBtn.getBoundingClientRect();
            const siblingRect = btn.getBoundingClientRect();
            if (
              firstRect.height > 0 &&
              siblingRect.height > 0 &&
              Math.abs(firstRect.top - siblingRect.top) > 32
            ) {
              continue;
            }
            addMatch(firstBtn, true);
          }

          // Drop inner buttons nested inside another matched button
          const entries = Array.from(matched.entries());
          const dedupedNested = entries.filter(
            ([btn]) =>
              !entries.some(
                ([other]) => other !== btn && other.contains(btn)
              )
          );

          // Avoid double-counting a reaction-summary count pill ("Like: 5 people")
          // when a strong action-bar Like button sits right below it on the same post.
          const strongEntries = dedupedNested.filter(([, strong]) => strong);
          const result: HTMLElement[] = [];
          for (const [btn, strong] of dedupedNested) {
            if (strong) {
              result.push(btn);
              continue;
            }
            const weakRect = btn.getBoundingClientRect();
            const shadowedByStrong = strongEntries.some(([strongBtn]) => {
              const strongRect = strongBtn.getBoundingClientRect();
              if (weakRect.height > 0 && strongRect.height > 0) {
                return Math.abs(weakRect.top - strongRect.top) <= 140;
              }
              return false;
            });
            if (!shadowedByStrong) {
              result.push(btn);
            }
          }

          return result;
        };

        const findBottomUpPostCard = (
          likeBtn: HTMLElement,
          root: HTMLElement,
          primaryLikeButtons: HTMLElement[]
        ): HTMLElement | null => {
          let bestContainer: HTMLElement | null = null;
          let cur: HTMLElement | null = likeBtn.parentElement;

          while (
            cur &&
            cur !== root &&
            cur !== document.body &&
            cur !== document.documentElement
          ) {
            let containedCount = 0;
            for (const candidateBtn of primaryLikeButtons) {
              if (cur.contains(candidateBtn)) {
                containedCount += 1;
                if (containedCount > 1) break;
              }
            }

            if (containedCount > 1) {
              break;
            }

            const rect = cur.getBoundingClientRect();
            const hasText = (cur.innerText || "").trim().length > 0;
            if (
              containedCount === 1 &&
              rect.width >= 350 &&
              rect.width <= 850 &&
              rect.height > 150 &&
              hasText
            ) {
              bestContainer = cur;
            }

            cur = cur.parentElement;
          }

          return bestContainer;
        };

        const isCommentElement = (el: HTMLElement): boolean => {
          if (isCommentLabel(el.getAttribute("aria-label") || "")) {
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

        const isNestedArticleElement = (el: HTMLElement): boolean =>
          el.matches('[role="article"]') &&
          el.parentElement?.closest('[role="article"]') !== null;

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

        const isSponsoredCard = (card: HTMLElement): boolean => {
          const ariaNodes = Array.from(
            card.querySelectorAll<HTMLElement>("[aria-label]")
          );
          for (const n of ariaNodes) {
            if (isInsideNestedComment(n, card)) continue;
            const aria = (n.getAttribute("aria-label") || "")
              .trim()
              .toLowerCase();
            if (/\b(bersponsor|sponsored)\b/i.test(aria)) {
              return true;
            }
          }

          const adLinks = Array.from(
            card.querySelectorAll<HTMLAnchorElement>(
              'a[href*="/ads/about"], a[href*="ad_id="]'
            )
          );
          if (adLinks.some((a) => !isInsideNestedComment(a, card))) {
            return true;
          }

          const headerNodes = Array.from(
            card.querySelectorAll<HTMLElement>("a, span")
          );
          for (const n of headerNodes) {
            if (isInsideNestedComment(n, card)) continue;
            if (n.closest('div[data-ad-preview="message"]')) continue;
            const txt = (n.innerText || "")
              .replace(/\s+/g, " ")
              .trim()
              .toLowerCase();
            if (txt === "sponsored" || txt === "bersponsor") {
              return true;
            }
          }

          const headText = (card.innerText || "").slice(0, 350);
          return /^(?:bersponsor|sponsored)(?:\s*[·•\-].*)?$/im.test(headText);
        };

        const classifyButton = (
          btn: HTMLElement
        ): "unliked" | "already_liked" | "none" => {
          const label = (btn.getAttribute("aria-label") || "")
            .trim()
            .toLowerCase();
          const text = (btn.innerText || "")
            .replace(/\s+/g, " ")
            .trim()
            .toLowerCase();
          const pressed = (btn.getAttribute("aria-pressed") || "")
            .trim()
            .toLowerCase();
          const hasRoleAttr =
            btn.getAttribute("data-ad-rendering-role") === "like_button" ||
            btn.querySelector('[data-ad-rendering-role="like_button"]') !== null;

          if (/\b(comment|komentar|share|bagikan|send|kirim)\b/i.test(label)) {
            return "none";
          }

          if (
            alreadyLikedLabels.includes(label) ||
            alreadyLikedLabels.includes(text) ||
            /\b(remove like|unlike|batal suka|hapus suka)\b/i.test(label) ||
            /^(batal|hapus|remove)\s+(suka|like|super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(
              label
            )
          ) {
            return "already_liked";
          }

          const isLikeAriaLabel =
            label === "like" ||
            label === "suka" ||
            label === "change like reaction" ||
            /^(like|suka)(?:\b|[\s:,(\d-]|$)/i.test(label);
          const isCleanLikeText = text === "like" || text === "suka";
          const isOtherReactionAria =
            label === "liked" ||
            /^(super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(
              label
            );

          if (
            pressed === "true" &&
            (hasRoleAttr ||
              isLikeAriaLabel ||
              isCleanLikeText ||
              isOtherReactionAria)
          ) {
            return "already_liked";
          }

          if (
            pressed !== "true" &&
            (hasRoleAttr || isLikeAriaLabel || isCleanLikeText)
          ) {
            return "unliked";
          }

          return "none";
        };

        const hasPostLikeActionButton = (card: HTMLElement): boolean => {
          const buttons = Array.from(
            card.querySelectorAll<HTMLElement>(
              'div[role="button"], span[role="button"], button'
            )
          );
          for (const btn of buttons) {
            if (isInsideNestedComment(btn, card)) continue;
            if (classifyButton(btn) !== "none") {
              return true;
            }
          }
          return false;
        };

        const collectButtonSamples = (card: HTMLElement): string[] => {
          const samples: string[] = [];
          const seen = new Set<string>();
          const buttons = Array.from(
            card.querySelectorAll<HTMLElement>(
              'div[role="button"], span[role="button"], button'
            )
          );
          for (const btn of buttons) {
            if (isInsideNestedComment(btn, card)) continue;
            const aria = (btn.getAttribute("aria-label") || "").trim();
            const roleAttr =
              btn.getAttribute("data-ad-rendering-role") ||
              btn
                .querySelector<HTMLElement>("[data-ad-rendering-role]")
                ?.getAttribute("data-ad-rendering-role") ||
              "";
            const text = (btn.innerText || "")
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 24);
            let entry = "";
            if (aria) {
              entry = roleAttr ? `${aria} [role=${roleAttr}]` : aria;
            } else if (roleAttr || text) {
              entry = `(no-aria${roleAttr ? ` role=${roleAttr}` : ""}${text ? ` text="${text}"` : ""})`;
            }
            if (entry && !seen.has(entry)) {
              seen.add(entry);
              samples.push(entry);
              if (samples.length >= 12) break;
            }
          }
          return samples;
        };

        const articleNodes = Array.from(
          searchRoot.querySelectorAll<HTMLElement>('div[role="article"]')
        );
        const firstSampleArticle =
          articleNodes.find(
            (el) => !isCommentElement(el) && !isNestedArticleElement(el)
          ) ?? articleNodes[0];

        const primaryLikeButtons = findBottomUpLikeButtons(searchRoot);

        const diagnostics = {
          totalCandidates: 0,
          accepted: 0,
          rejectedNested: 0,
          rejectedComment: 0,
          rejectedSmall: 0,
          rejectedSponsored: 0,
          rejectedNoLikeBtn: 0,
          rejectedNoUrl: 0,
          bottomUpLikeBtns: primaryLikeButtons.length,
          firstArticleButtonLabels: firstSampleArticle
            ? collectButtonSamples(firstSampleArticle)
            : [],
        };

        const seenElements = new Set<HTMLElement>();
        const accepted: HTMLElement[] = [];

        // Strategy 1 (primary): bottom-up post card discovery from valid Like buttons inside searchRoot
        for (const likeBtn of primaryLikeButtons) {
          const card = findBottomUpPostCard(
            likeBtn,
            searchRoot,
            primaryLikeButtons
          );
          if (!card) {
            diagnostics.totalCandidates += 1;
            diagnostics.rejectedSmall += 1;
            continue;
          }
          if (seenElements.has(card)) continue;
          seenElements.add(card);
          diagnostics.totalCandidates += 1;

          if (isCommentElement(card)) {
            diagnostics.rejectedComment += 1;
            continue;
          }

          if (
            accepted.some(
              (existing) => existing.contains(card) || card.contains(existing)
            )
          ) {
            diagnostics.rejectedNested += 1;
            continue;
          }

          if (isSponsoredCard(card)) {
            diagnostics.rejectedSponsored += 1;
            continue;
          }

          accepted.push(card);
        }

        // Strategy 2 (legacy fallback): canonical selectors inside searchRoot
        for (const selector of selectors) {
          const nodes = Array.from(
            searchRoot.querySelectorAll<HTMLElement>(selector)
          );
          for (const el of nodes) {
            if (seenElements.has(el)) continue;
            seenElements.add(el);
            diagnostics.totalCandidates += 1;

            if (isCommentElement(el)) {
              diagnostics.rejectedComment += 1;
              continue;
            }

            if (
              isNestedArticleElement(el) ||
              accepted.some(
                (existing) => existing.contains(el) || el.contains(existing)
              )
            ) {
              diagnostics.rejectedNested += 1;
              continue;
            }

            const rect = el.getBoundingClientRect();
            if (rect.height < 80 || rect.width < 180) {
              diagnostics.rejectedSmall += 1;
              continue;
            }

            if (isSponsoredCard(el)) {
              diagnostics.rejectedSponsored += 1;
              continue;
            }

            if (!hasPostLikeActionButton(el)) {
              diagnostics.rejectedNoLikeBtn += 1;
              continue;
            }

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

        return { accepted, diagnostics };
      },
      {
        selectors: prioritySelectors,
        alreadyLikedLabels: [...ALREADY_LIKED_EXACT_LABELS],
      }
    )
    .catch(() => null);

  if (!evalHandle) {
    onDiagnostics?.({ ...EMPTY_REJECTION_STATS, firstArticleButtonLabels: [] });
    return [];
  }

  const acceptedProp = await evalHandle.getProperty("accepted").catch(() => null);
  const diagProp = await evalHandle.getProperty("diagnostics").catch(() => null);
  const diagnostics: FeedRejectionStats = diagProp
    ? ((await diagProp.jsonValue().catch(() => null)) as FeedRejectionStats | null) ?? {
        ...EMPTY_REJECTION_STATS,
        firstArticleButtonLabels: [],
      }
    : { ...EMPTY_REJECTION_STATS, firstArticleButtonLabels: [] };

  if (diagProp) {
    await diagProp.dispose().catch(() => undefined);
  }

  const properties = acceptedProp
    ? await acceptedProp.getProperties().catch(() => null)
    : null;
  if (acceptedProp) {
    await acceptedProp.dispose().catch(() => undefined);
  }
  await evalHandle.dispose().catch(() => undefined);

  if (!properties) {
    onDiagnostics?.(diagnostics);
    return [];
  }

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
        const ignoredAuthorLabels = new Set([
          "bersponsor",
          "sponsored",
          "ikuti",
          "follow",
          "lihat selengkapnya",
          "see more",
          "like",
          "suka",
          "comment",
          "komentar",
          "share",
          "bagikan",
          "send",
          "kirim",
        ]);
        const authorCandidates = Array.from(
          el.querySelectorAll<HTMLElement>(
            "h2 a, h3 a, h4 a, h2, h3, h4, strong a, a[role='link'] strong, span strong, a[role='link']"
          )
        );
        for (const node of authorCandidates) {
          if (isInsideNestedComment(node)) continue;
          const rawText = (node.innerText || "")
            .replace(/\s+/g, " ")
            .trim();
          const cleanedText = rawText
            .replace(/(?:\s*[·•]\s*(?:follow|ikuti))+$/i, "")
            .trim();
          const lower = cleanedText.toLowerCase();
          if (
            cleanedText.length >= 2 &&
            cleanedText.length <= 100 &&
            !ignoredAuthorLabels.has(lower) &&
            !/^\d+\s*[smhdwj]?$/i.test(lower)
          ) {
            author = cleanedText;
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

        let isSponsored = false;
        const ariaNodes = Array.from(
          el.querySelectorAll<HTMLElement>("[aria-label]")
        );
        for (const n of ariaNodes) {
          if (isInsideNestedComment(n)) continue;
          const aria = (n.getAttribute("aria-label") || "")
            .trim()
            .toLowerCase();
          if (/\b(bersponsor|sponsored)\b/i.test(aria)) {
            isSponsored = true;
            break;
          }
        }
        if (!isSponsored) {
          const adLinks = Array.from(
            el.querySelectorAll<HTMLAnchorElement>(
              'a[href*="/ads/about"], a[href*="ad_id="]'
            )
          );
          if (adLinks.some((a) => !isInsideNestedComment(a))) {
            isSponsored = true;
          }
        }
        if (!isSponsored) {
          const headerNodes = Array.from(
            el.querySelectorAll<HTMLElement>("a, span")
          );
          for (const n of headerNodes) {
            if (isInsideNestedComment(n)) continue;
            if (n.closest('div[data-ad-preview="message"]')) continue;
            const txt = (n.innerText || "")
              .replace(/\s+/g, " ")
              .trim()
              .toLowerCase();
            if (txt === "sponsored" || txt === "bersponsor") {
              isSponsored = true;
              break;
            }
          }
        }
        if (!isSponsored) {
          isSponsored = /^(?:bersponsor|sponsored)(?:\s*[·•\-].*)?$/im.test(
            fullInnerText.slice(0, 350)
          );
        }

        const postText =
          dirAutoBlocks.length > 0
            ? Array.from(new Set(dirAutoBlocks)).join("\n").slice(0, 1500)
            : fullInnerText.slice(0, 1000);

        // Media / structural hint for captionless photo/video posts when permalink href is hidden
        let mediaHint = "";
        const images = Array.from(
          el.querySelectorAll<HTMLImageElement>("img")
        ).filter((img) => !isInsideNestedComment(img));
        for (const img of images) {
          const src = img.getAttribute("src") || "";
          if (/emoji\.php|\/images\/emoji/i.test(src)) continue;
          const rect = img.getBoundingClientRect();
          const alt = (img.getAttribute("alt") || "").trim();
          const isSubstantialImage =
            (rect.width >= 100 && rect.height >= 100) ||
            img.naturalWidth >= 100 ||
            alt.length >= 4;
          if (!isSubstantialImage) continue;
          if (alt.length >= 4) {
            mediaHint = alt.slice(0, 120);
            break;
          }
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

        if (!mediaHint) {
          const videos = Array.from(
            el.querySelectorAll<HTMLVideoElement>("video")
          ).filter((v) => !isInsideNestedComment(v));
          for (const vid of videos) {
            const hint =
              (vid.getAttribute("aria-label") || "").trim() ||
              (vid.getAttribute("poster") || "").trim() ||
              (vid.getAttribute("src") || "").trim();
            if (hint) {
              mediaHint = hint.slice(-120);
              break;
            }
          }
        }

        if (!mediaHint) {
          for (const rawHref of hrefs) {
            if (!rawHref || rawHref === "#" || rawHref.startsWith("javascript:")) {
              continue;
            }
            try {
              const parsedHref = new URL(rawHref, "https://www.facebook.com");
              if (parsedHref.pathname && parsedHref.pathname !== "/") {
                mediaHint = parsedHref.pathname.slice(0, 120);
                break;
              }
            } catch {
              // ignore malformed href
            }
          }
        }

        // Detect whether this post card is already liked (no viewport visibility required)
        let isAlreadyLiked = false;
        const actionButtons = Array.from(
          el.querySelectorAll<HTMLElement>(
            'div[role="button"], span[role="button"], button'
          )
        ).filter((btn) => !isInsideNestedComment(btn));

        for (const btn of actionButtons) {
          const label = (btn.getAttribute("aria-label") || "")
            .trim()
            .toLowerCase();
          const text = (btn.innerText || "")
            .replace(/\s+/g, " ")
            .trim()
            .toLowerCase();
          const pressed = (btn.getAttribute("aria-pressed") || "")
            .trim()
            .toLowerCase();
          const hasRoleAttr =
            btn.getAttribute("data-ad-rendering-role") === "like_button" ||
            btn.querySelector('[data-ad-rendering-role="like_button"]') !== null;

          if (/\b(comment|komentar|share|bagikan|send|kirim)\b/i.test(label)) {
            continue;
          }

          if (
            alreadyLikedLabels.includes(label) ||
            alreadyLikedLabels.includes(text) ||
            /\b(remove like|unlike|batal suka|hapus suka)\b/i.test(label) ||
            /^(batal|hapus|remove)\s+(suka|like|super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(
              label
            )
          ) {
            isAlreadyLiked = true;
            break;
          }

          const isLikeAriaLabel =
            label === "like" ||
            label === "suka" ||
            label === "change like reaction" ||
            /^(like|suka)(?:\b|[\s:,(\d-]|$)/i.test(label);
          const isCleanLikeText = text === "like" || text === "suka";
          const isOtherReactionAria =
            label === "liked" ||
            /^(super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(
              label
            );

          if (
            pressed === "true" &&
            (hasRoleAttr ||
              isLikeAriaLabel ||
              isCleanLikeText ||
              isOtherReactionAria)
          ) {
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
      diagnostics.rejectedNoUrl += 1;
      await handle.dispose().catch(() => undefined);
      continue;
    }

    if (metadata.isSponsored) {
      diagnostics.rejectedSponsored += 1;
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

    if (!resolvedUrl) {
      diagnostics.rejectedNoUrl += 1;
      await handle.dispose().catch(() => undefined);
      continue;
    }

    if (seenResolvedUrls.has(resolvedUrl)) {
      diagnostics.rejectedNested += 1;
      await handle.dispose().catch(() => undefined);
      continue;
    }

    seenResolvedUrls.add(resolvedUrl);
    diagnostics.accepted += 1;
    results.push({
      handle,
      postUrl: resolvedUrl,
      postText: metadata.postText,
      author: metadata.author,
      isSponsored: metadata.isSponsored,
      isAlreadyLiked: metadata.isAlreadyLiked,
    });
  }

  onDiagnostics?.(diagnostics);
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

  // Check if already liked via accessible state (supporting ID & EN + compact icon bar, ignoring nested comments)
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
        el.querySelectorAll<HTMLElement>(
          'div[role="button"], span[role="button"], button'
        )
      );
      return buttons.some((btn) => {
        if (isInsideNestedComment(btn)) return false;
        const label = (btn.getAttribute("aria-label") || "")
          .trim()
          .toLowerCase();
        const text = (btn.innerText || "")
          .replace(/\s+/g, " ")
          .trim()
          .toLowerCase();
        const pressed = (btn.getAttribute("aria-pressed") || "")
          .trim()
          .toLowerCase();
        const hasRoleAttr =
          btn.getAttribute("data-ad-rendering-role") === "like_button" ||
          btn.querySelector('[data-ad-rendering-role="like_button"]') !== null;

        if (/\b(comment|komentar|share|bagikan|send|kirim)\b/i.test(label)) {
          return false;
        }

        if (
          alreadyLikedLabels.includes(label) ||
          alreadyLikedLabels.includes(text) ||
          /\b(remove like|unlike|batal suka|hapus suka)\b/i.test(label) ||
          /^(batal|hapus|remove)\s+(suka|like|super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(
            label
          )
        ) {
          return true;
        }

        const isLikeAriaLabel =
          label === "like" ||
          label === "suka" ||
          label === "change like reaction" ||
          /^(like|suka)(?:\b|[\s:,(\d-]|$)/i.test(label);
        const isCleanLikeText = text === "like" || text === "suka";
        const isOtherReactionAria =
          label === "liked" ||
          /^(super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(
            label
          );

        return (
          pressed === "true" &&
          (hasRoleAttr ||
            isLikeAriaLabel ||
            isCleanLikeText ||
            isOtherReactionAria)
        );
      });
    }, [...ALREADY_LIKED_EXACT_LABELS])
    .catch(() => false);

  if (alreadyLiked) {
    return { liked: false, alreadyLiked: true };
  }

  const btnJsHandle = await article
    .evaluateHandle(
      (el, { labels, alreadyLikedLabels }) => {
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
            'div[role="button"], span[role="button"], button'
          )
        ).filter((btn) => !isInsideNestedComment(btn));

        let bestBtn: HTMLElement | null = null;
        let bestScore = -1;

        for (const btn of buttons) {
          const label = (btn.getAttribute("aria-label") || "")
            .trim()
            .toLowerCase();
          const text = (btn.innerText || "")
            .replace(/\s+/g, " ")
            .trim()
            .toLowerCase();
          const pressed = (btn.getAttribute("aria-pressed") || "")
            .trim()
            .toLowerCase();
          const hasRoleAttr =
            btn.getAttribute("data-ad-rendering-role") === "like_button" ||
            btn.querySelector('[data-ad-rendering-role="like_button"]') !== null;

          if (pressed === "true") continue;
          if (/\b(comment|komentar|share|bagikan|send|kirim)\b/i.test(label)) {
            continue;
          }
          if (
            alreadyLikedLabels.includes(label) ||
            alreadyLikedLabels.includes(text) ||
            /\b(remove like|unlike|batal suka|hapus suka)\b/i.test(label) ||
            /^(batal|hapus|remove)\s+(suka|like|super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(
              label
            )
          ) {
            continue;
          }

          const isExactPrimaryAria = label === labels[0];
          const isExactSecondaryAria = label === labels[1];
          const isChangeLikeReaction = label === "change like reaction";
          const isPrefixPrimaryAria = new RegExp(
            `^${labels[0]}(?:\\b|[\\s:,(\\d-]|$)`,
            "i"
          ).test(label);
          const isPrefixSecondaryAria = new RegExp(
            `^${labels[1]}(?:\\b|[\\s:,(\\d-]|$)`,
            "i"
          ).test(label);
          const isExactPrimaryText = text === labels[0];
          const isExactSecondaryText = text === labels[1];

          const isCandidate =
            hasRoleAttr ||
            isExactPrimaryAria ||
            isExactSecondaryAria ||
            isChangeLikeReaction ||
            isPrefixPrimaryAria ||
            isPrefixSecondaryAria ||
            isExactPrimaryText ||
            isExactSecondaryText;

          if (!isCandidate) continue;

          let score = 0;
          if (hasRoleAttr) score += 100;
          if (isExactPrimaryAria) score += 80;
          else if (isExactSecondaryAria) score += 75;
          else if (isPrefixPrimaryAria) score += 45;
          else if (isPrefixSecondaryAria) score += 40;
          else if (isChangeLikeReaction) score += 20;

          if (isExactPrimaryText) score += 60;
          else if (isExactSecondaryText) score += 55;

          if (/\b(people|orang|reactions|reaksi|see who|lihat siapa)\b/i.test(label)) {
            score -= 30;
          }

          const rect = btn.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            score += 5;
          }

          if (score > bestScore) {
            bestScore = score;
            bestBtn = btn;
          }
        }

        return bestBtn;
      },
      {
        labels: preferredLabels,
        alreadyLikedLabels: [...ALREADY_LIKED_EXACT_LABELS],
      }
    )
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
