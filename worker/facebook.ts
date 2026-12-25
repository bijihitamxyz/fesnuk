import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ElementHandle, Locator, Page } from "playwright";
import type { AccountLanguage } from "@/db/schema";

export interface ExtractedFeedPost {
  handle: ElementHandle<HTMLElement>;
  locator: Locator;
  postUrl: string;
  postText: string;
  author: string;
  isSponsored: boolean;
  isAlreadyLiked: boolean;
}

export interface FeedPostClassificationSignals {
  rootAriaLabel: string;
  headerLines: string[];
  sponsoredAriaLabels: string[];
  obfuscatedHeaderCandidates: string[];
  adLinks: string[];
  ctaLabels: string[];
  groupLinks: string[];
  groupAriaLabels: string[];
  pageLinks: string[];
  pageSuggestedAriaLabels: string[];
  headerFollowLabels: string[];
}

export interface FeedPostClassification {
  isSponsored: boolean;
  isGroup: boolean;
  isPageOrSuggested: boolean;
  reasons: {
    sponsored?: string;
    group?: string;
    pageOrSuggested?: string;
  };
}

export interface CommentActionResult {
  commented: boolean;
  usedDialog: boolean;
  failureReason?:
    | "comment_button_not_found"
    | "textbox_not_found_after_click"
    | "interaction_error";
  detail?: string;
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
  evalError: string | null;
}

export interface FeedMainDiagnostics {
  hasMain: boolean;
  bottomUpLikeBtns: number;
  mainButtonAriaLabels: string[];
  mainAdRenderingRoles: string[];
  mainTextPreview: string;
  evalError: string | null;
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
  evalError?: string;
}

function formatEvaluateError(err: unknown): string {
  if (err instanceof Error) {
    return err.message || String(err);
  }
  return String(err);
}

function buildDetectCheckpointScript(phrases: readonly string[]): string {
  return (
    "(function(phrases) {" +
    String.raw`
      var emailInput = document.querySelector('input[name="email"]');
      var passInput = document.querySelector('input[name="pass"]');
      if (emailInput && passInput) {
        return "Halaman form login Facebook muncul (cookies kedaluwarsa atau sesi keluar).";
      }

      var visibleText = ((document.body && document.body.innerText) || "")
        .slice(0, 6000)
        .toLowerCase();

      for (var i = 0; i < phrases.length; i++) {
        var phrase = phrases[i];
        if (visibleText.indexOf(phrase) !== -1) {
          return 'Terdeteksi peringatan pembatasan/checkpoint Facebook: "' + phrase + '".';
        }
      }

      return null;
    ` +
    "})(" +
    JSON.stringify(phrases) +
    ")"
  );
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
  prefix:
    | "checkpoint"
    | "error"
    | "debug-empty-feed"
    | "autopost-error"
    | "autoreply-error"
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

  let domStatus: string | null = null;
  let evalError: string | undefined;

  try {
    domStatus = await page.evaluate<string | null>(
      buildDetectCheckpointScript(CHECKPOINT_TEXT_PATTERNS)
    );
  } catch (err) {
    evalError = formatEvaluateError(err);
    console.error(
      `[fb-worker] detectCheckpointOrRestriction page.evaluate error: ${evalError}`
    );
  }

  if (domStatus) {
    return { detected: true, reason: domStatus };
  }

  return evalError ? { detected: false, evalError } : { detected: false };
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
  if (/\b(comment|komentar|share|bagikan|send|kirim)\b/i.test(label)) {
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

function createEmptyRejectionStats(
  evalError: string | null = null
): FeedRejectionStats {
  return {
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
    evalError,
  };
}

function createEmptyMainDiagnostics(
  evalError: string | null = null
): FeedMainDiagnostics {
  return {
    hasMain: false,
    bottomUpLikeBtns: 0,
    mainButtonAriaLabels: [],
    mainAdRenderingRoles: [],
    mainTextPreview: "",
    evalError,
  };
}

/**
 * Pure JavaScript browser DOM helpers kept in raw string literals so tsx/esbuild
 * (keepNames) can never inject __name(...) into code evaluated inside Chromium.
 */
const BROWSER_DOM_HELPERS_JS = String.raw`
  function isCommentLabel(ariaLabel) {
    var normalized = (ariaLabel || "").trim().toLowerCase();
    if (!normalized) return false;
    return (
      /^(komentar|balasan|comment|reply)\b/i.test(normalized) ||
      /\b(komentar oleh|balasan oleh|comment by|reply by)\b/i.test(normalized)
    );
  }

  function isInsideCommentArea(node, stopRoot) {
    var cur = node ? node.parentElement : null;
    while (cur && cur !== stopRoot && cur !== document.body && cur !== document.documentElement) {
      var aria = (cur.getAttribute("aria-label") || "").trim().toLowerCase();
      if (
        /\b(comment by|komentar oleh|reply by|balasan oleh)\b/i.test(aria) ||
        isCommentLabel(aria)
      ) {
        return true;
      }
      if (
        cur.getAttribute("role") === "article" &&
        cur.parentElement &&
        cur.parentElement.closest('[role="article"]') !== null
      ) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function isCommentElement(el) {
    if (isCommentLabel(el.getAttribute("aria-label") || "")) {
      return true;
    }
    if (
      el.matches('[role="article"]') &&
      el.parentElement &&
      el.parentElement.closest("ul, li") !== null &&
      el.closest('[role="feed"]') !== null
    ) {
      return true;
    }
    return false;
  }

  function isNestedArticleElement(el) {
    return (
      el.matches('[role="article"]') &&
      el.parentElement !== null &&
      el.parentElement.closest('[role="article"]') !== null
    );
  }

  function isAlreadyLikedLabel(label, text, alreadyLikedLabels) {
    if (
      alreadyLikedLabels.indexOf(label) !== -1 ||
      alreadyLikedLabels.indexOf(text) !== -1 ||
      /\b(remove\s+like|unlike|batal\s+suka|hapus\s+suka)\b/i.test(label) ||
      /^(batal|hapus|remove)\s+(suka|like|super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(
        label
      )
    ) {
      return true;
    }
    return false;
  }

  function isNonLikeActionLabel(label) {
    return /\b(comment|komentar|reply|balasan|share|bagikan|send|kirim|like\s+page|suka\s+halaman|sukai\s+halaman)\b/i.test(
      label
    );
  }

  function isBottomUpLikeAria(ariaLabel, alreadyLikedLabels) {
    var label = (ariaLabel || "").trim().toLowerCase();
    if (!label) return false;
    if (
      isNonLikeActionLabel(label) ||
      isAlreadyLikedLabel(label, "", alreadyLikedLabels)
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

  function isCountOnlyLikeAria(ariaLabel) {
    var label = (ariaLabel || "").trim().toLowerCase();
    if (
      label === "like" ||
      label === "suka" ||
      label === "change like reaction" ||
      label === "ubah reaksi suka"
    ) {
      return false;
    }
    return /\d|\b(people|orang|others|lainnya|reactions|reaksi|see who|lihat siapa)\b/i.test(
      label
    );
  }

  function isReactionSummaryAria(ariaLabel) {
    var label = (ariaLabel || "").trim().toLowerCase();
    if (!label) return false;
    return /\b(see who|lihat siapa|all reactions|semua reaksi|people reacted|orang menanggapi|reacted to this|menanggapi ini)\b/i.test(
      label
    );
  }

  function hasLikeRenderingRoleAttr(btn) {
    return (
      btn.getAttribute("data-ad-rendering-role") === "like_button" ||
      btn.querySelector('[data-ad-rendering-role="like_button"]') !== null
    );
  }

  function isCommentOrShareBtn(btn) {
    var label = (btn.getAttribute("aria-label") || "").trim().toLowerCase();
    var text = (btn.innerText || "").replace(/\s+/g, " ").trim().toLowerCase();
    var roleEl = btn.querySelector("[data-ad-rendering-role]");
    var roleAttr = (
      btn.getAttribute("data-ad-rendering-role") ||
      (roleEl ? roleEl.getAttribute("data-ad-rendering-role") : "") ||
      ""
    )
      .trim()
      .toLowerCase();

    if (roleAttr === "comment_button" || roleAttr === "share_button") {
      return true;
    }

    var values = [label, text];
    for (var i = 0; i < values.length; i++) {
      var val = values[i];
      if (!val || val.length > 90) continue;
      if (
        /^(comment|leave a comment|write a comment|komentar|beri komentar|tulis komentar|komentari|share|send this to friends|bagikan|kirim ini ke teman)(?:\b|[\s:,(\d-]|$)/i.test(
          val
        ) ||
        /\b(leave a comment|write a comment|beri komentar|tulis komentar|bagikan postingan|share post|send this to friends|kirim ini ke teman)\b/i.test(
          val
        ) ||
        /^\d[\d.,\s]*(?:[kmb]|rb|jt)?\s+(?:comments?|komentar|shares?|bagikan|kali dibagikan)\b/i.test(
          val
        )
      ) {
        return true;
      }
    }

    return false;
  }

  function getTopLevelButtonsIn(container) {
    var all = Array.prototype.slice.call(
      container.querySelectorAll('div[role="button"], span[role="button"], button')
    );
    var topLevel = [];
    for (var i = 0; i < all.length; i++) {
      var btn = all[i];
      var nested = false;
      for (var j = 0; j < all.length; j++) {
        if (i !== j && all[j].contains(btn)) {
          nested = true;
          break;
        }
      }
      if (!nested) {
        topLevel.push(btn);
      }
    }
    return topLevel;
  }

  function isDisallowedFirstActionBarBtn(btn) {
    if (isCommentOrShareBtn(btn)) return true;
    var aria = (btn.getAttribute("aria-label") || "").trim().toLowerCase();
    if (isReactionSummaryAria(aria)) return true;
    if (
      /\b(comment|komentar|reply|balasan|share|bagikan|send|kirim|close|tutup|hide|sembunyikan|actions for|tindakan untuk|menu|options|opsi|profile|profil)\b/i.test(
        aria
      )
    ) {
      return true;
    }
    return false;
  }

  function findActionBarLikeButtonsIn(root) {
    var allButtons = Array.prototype.slice.call(
      root.querySelectorAll('div[role="button"], span[role="button"], button')
    );
    var found = [];
    var seen = new Set();

    for (var i = 0; i < allButtons.length; i++) {
      var btn = allButtons[i];
      if (isInsideCommentArea(btn, root)) continue;
      if (!isCommentOrShareBtn(btn)) continue;

      var curBar = btn.parentElement;
      for (
        var depth = 0;
        depth < 4 &&
        curBar &&
        curBar !== root &&
        curBar !== document.body &&
        curBar !== document.documentElement;
        depth++
      ) {
        var barButtons = getTopLevelButtonsIn(curBar);
        var barRect = curBar.getBoundingClientRect();

        if (
          barButtons.length >= 2 &&
          barButtons.length <= 6 &&
          (barRect.height === 0 || barRect.height <= 120)
        ) {
          var firstBtn = barButtons[0];
          if (
            firstBtn &&
            firstBtn !== btn &&
            !isInsideCommentArea(firstBtn, root) &&
            !isDisallowedFirstActionBarBtn(firstBtn)
          ) {
            var firstRect = firstBtn.getBoundingClientRect();
            var siblingRect = btn.getBoundingClientRect();
            var alignedY =
              firstRect.height === 0 ||
              siblingRect.height === 0 ||
              Math.abs(firstRect.top - siblingRect.top) <= 36;
            var orderedX =
              firstRect.width === 0 ||
              siblingRect.width === 0 ||
              firstRect.left < siblingRect.left;

            if (alignedY && orderedX) {
              if (!seen.has(firstBtn)) {
                seen.add(firstBtn);
                found.push(firstBtn);
              }
              break;
            }
          }
        }

        if (barButtons.length > 6 || (barRect.height > 120 && barButtons.length >= 2)) {
          break;
        }
        curBar = curBar.parentElement;
      }
    }

    return found;
  }

  function isElementRendered(el) {
    var rect = el.getBoundingClientRect();
    return !(
      rect.width === 0 &&
      rect.height === 0 &&
      el.getClientRects().length === 0
    );
  }

  function findBottomUpLikeButtons(root, alreadyLikedLabels) {
    var matched = new Map();

    function addMatch(btn, strong) {
      if (!btn || !root.contains(btn)) return;
      if (isInsideCommentArea(btn, root)) return;
      if (!isElementRendered(btn)) return;
      var prev = matched.get(btn);
      if (prev === undefined || (!prev && strong)) {
        matched.set(btn, strong);
      }
    }

    // a1. [data-ad-rendering-role="like_button"]
    var roleLikeNodes = Array.prototype.slice.call(
      root.querySelectorAll('[data-ad-rendering-role="like_button"]')
    );
    for (var i = 0; i < roleLikeNodes.length; i++) {
      var node = roleLikeNodes[i];
      var target =
        node.closest('[role="button"], button') ||
        node.querySelector('[role="button"], button') ||
        node;
      var targetAria = (target.getAttribute("aria-label") || "")
        .trim()
        .toLowerCase();
      if (/\b(comment|komentar|reply|balasan)\b/i.test(targetAria)) continue;
      addMatch(target, true);
    }

    // a2. div[role="button"], span[role="button"], button with Like/Suka aria-label
    var allButtons = Array.prototype.slice.call(
      root.querySelectorAll('div[role="button"], span[role="button"], button')
    );
    for (var j = 0; j < allButtons.length; j++) {
      var btn = allButtons[j];
      var aria = btn.getAttribute("aria-label") || "";
      if (isBottomUpLikeAria(aria, alreadyLikedLabels)) {
        addMatch(btn, !isCountOnlyLikeAria(aria));
      }
    }

    // a3. First role="button" in a horizontal action bar aligned with Comment/Komentar or Share/Bagikan
    var actionBarLikeButtons = findActionBarLikeButtonsIn(root);
    for (var k = 0; k < actionBarLikeButtons.length; k++) {
      var barBtn = actionBarLikeButtons[k];
      var barAria = barBtn.getAttribute("aria-label") || "";
      var isWeakSummary = isCountOnlyLikeAria(barAria) && !hasLikeRenderingRoleAttr(barBtn);
      addMatch(barBtn, !isWeakSummary);
    }

    // Drop inner buttons nested inside another matched button
    var entries = Array.from(matched.entries());
    var dedupedNested = [];
    for (var e = 0; e < entries.length; e++) {
      var curBtn = entries[e][0];
      var isNested = false;
      for (var o = 0; o < entries.length; o++) {
        if (e !== o && entries[o][0].contains(curBtn)) {
          isNested = true;
          break;
        }
      }
      if (!isNested) {
        dedupedNested.push(entries[e]);
      }
    }

    // Avoid double-counting a reaction-summary count pill ("Like: 5 people")
    // when a strong action-bar Like button sits right below it on the same post.
    var strongEntries = [];
    for (var s = 0; s < dedupedNested.length; s++) {
      if (dedupedNested[s][1]) {
        strongEntries.push(dedupedNested[s][0]);
      }
    }

    var result = [];
    for (var r = 0; r < dedupedNested.length; r++) {
      var entryBtn = dedupedNested[r][0];
      var entryStrong = dedupedNested[r][1];
      if (entryStrong) {
        result.push(entryBtn);
        continue;
      }
      var weakRect = entryBtn.getBoundingClientRect();
      var shadowedByStrong = false;
      if (weakRect.height > 0) {
        for (var st = 0; st < strongEntries.length; st++) {
          var strongRect = strongEntries[st].getBoundingClientRect();
          if (
            strongRect.height > 0 &&
            Math.abs(weakRect.top - strongRect.top) <= 140
          ) {
            shadowedByStrong = true;
            break;
          }
        }
      }
      if (!shadowedByStrong) {
        result.push(entryBtn);
      }
    }

    return result;
  }

  function findBottomUpPostCard(likeBtn, root, primaryLikeButtons) {
    var bestContainer = null;
    var cur = likeBtn.parentElement;

    while (
      cur &&
      cur !== root &&
      cur !== document.body &&
      cur !== document.documentElement &&
      cur.getAttribute("role") !== "feed"
    ) {
      var containedCount = 0;
      for (var i = 0; i < primaryLikeButtons.length; i++) {
        if (cur.contains(primaryLikeButtons[i])) {
          containedCount += 1;
          if (containedCount > 1) break;
        }
      }

      if (containedCount > 1) {
        break;
      }

      var rect = cur.getBoundingClientRect();
      var hasContent =
        (cur.innerText || "").trim().length > 0 ||
        cur.querySelector("img, video") !== null;
      if (
        containedCount === 1 &&
        rect.width >= 260 &&
        rect.width <= 960 &&
        rect.height >= 100 &&
        hasContent
      ) {
        bestContainer = cur;
        var pagelet = cur.getAttribute("data-pagelet") || "";
        var isCanonicalBoundary =
          cur.hasAttribute("aria-posinset") ||
          pagelet.indexOf("FeedUnit") === 0 ||
          (cur.getAttribute("role") === "article" && !isNestedArticleElement(cur));
        if (isCanonicalBoundary) {
          break;
        }
      }

      cur = cur.parentElement;
    }

    return bestContainer;
  }

  function isSponsoredCard(card) {
    var ariaNodes = Array.prototype.slice.call(card.querySelectorAll("[aria-label]"));
    for (var i = 0; i < ariaNodes.length; i++) {
      var n = ariaNodes[i];
      if (isInsideCommentArea(n, card)) continue;
      var aria = (n.getAttribute("aria-label") || "").trim().toLowerCase();
      if (/\b(bersponsor|sponsored)\b/i.test(aria)) {
        return true;
      }
    }

    var adLinks = Array.prototype.slice.call(
      card.querySelectorAll('a[href*="/ads/about"], a[href*="ad_id="]')
    );
    for (var j = 0; j < adLinks.length; j++) {
      if (!isInsideCommentArea(adLinks[j], card)) {
        return true;
      }
    }

    var headerNodes = Array.prototype.slice.call(card.querySelectorAll("a, span"));
    for (var k = 0; k < headerNodes.length; k++) {
      var hn = headerNodes[k];
      if (isInsideCommentArea(hn, card)) continue;
      if (hn.closest('div[data-ad-preview="message"]')) continue;
      var txt = (hn.innerText || "").replace(/\s+/g, " ").trim().toLowerCase();
      if (txt === "sponsored" || txt === "bersponsor") {
        return true;
      }
    }

    var headText = (card.innerText || "").slice(0, 350);
    return /^(?:bersponsor|sponsored)(?:\s*[·•\-].*)?$/im.test(headText);
  }

  function classifyButton(btn, alreadyLikedLabels, actionBarLikeSet) {
    var label = (btn.getAttribute("aria-label") || "").trim().toLowerCase();
    var text = (btn.innerText || "").replace(/\s+/g, " ").trim().toLowerCase();
    var pressed = (btn.getAttribute("aria-pressed") || "").trim().toLowerCase();
    var hasRoleAttr = hasLikeRenderingRoleAttr(btn);
    var isActionBarBtn = actionBarLikeSet ? actionBarLikeSet.has(btn) : false;

    if (isNonLikeActionLabel(label) || isReactionSummaryAria(label)) {
      return "none";
    }

    if (isAlreadyLikedLabel(label, text, alreadyLikedLabels)) {
      return "already_liked";
    }

    var isLikeAriaLabel =
      label === "like" ||
      label === "suka" ||
      label === "change like reaction" ||
      label === "ubah reaksi suka" ||
      /^(like|suka)(?:\b|[\s:,(\d-]|$)/i.test(label);
    var isCleanLikeText = text === "like" || text === "suka";
    var isOtherReactionAria =
      label === "liked" ||
      /^(super|love|peduli|care|haha|wow|sedih|sad|marah|angry)\b/i.test(label);

    if (
      pressed === "true" &&
      (hasRoleAttr ||
        isActionBarBtn ||
        isLikeAriaLabel ||
        isCleanLikeText ||
        isOtherReactionAria)
    ) {
      return "already_liked";
    }

    if (
      pressed !== "true" &&
      (hasRoleAttr || isActionBarBtn || isLikeAriaLabel || isCleanLikeText)
    ) {
      return "unliked";
    }

    return "none";
  }

  function hasPostLikeActionButton(card, alreadyLikedLabels) {
    var actionBarSet = new Set(findActionBarLikeButtonsIn(card));
    var buttons = Array.prototype.slice.call(
      card.querySelectorAll('div[role="button"], span[role="button"], button')
    );
    for (var i = 0; i < buttons.length; i++) {
      var btn = buttons[i];
      if (isInsideCommentArea(btn, card)) continue;
      if (classifyButton(btn, alreadyLikedLabels, actionBarSet) !== "none") {
        return true;
      }
    }
    return false;
  }

  function collectButtonSamples(card) {
    var samples = [];
    var seen = new Set();
    var buttons = Array.prototype.slice.call(
      card.querySelectorAll('div[role="button"], span[role="button"], button')
    );
    for (var i = 0; i < buttons.length; i++) {
      var btn = buttons[i];
      if (isInsideCommentArea(btn, card)) continue;
      var aria = (btn.getAttribute("aria-label") || "").trim();
      var roleChild = btn.querySelector("[data-ad-rendering-role]");
      var roleAttr =
        btn.getAttribute("data-ad-rendering-role") ||
        (roleChild ? roleChild.getAttribute("data-ad-rendering-role") : "") ||
        "";
      var text = (btn.innerText || "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 24);
      var entry = "";
      if (aria) {
        entry = roleAttr ? aria + " [role=" + roleAttr + "]" : aria;
      } else if (roleAttr || text) {
        entry =
          "(no-aria" +
          (roleAttr ? " role=" + roleAttr : "") +
          (text ? ' text="' + text + '"' : "") +
          ")";
      }
      if (entry && !seen.has(entry)) {
        seen.add(entry);
        samples.push(entry);
        if (samples.length >= 12) break;
      }
    }
    return samples;
  }

  function isContainedByAny(el, list) {
    for (var i = 0; i < list.length; i++) {
      var existing = list[i];
      if (existing.contains(el) || el.contains(existing)) {
        return true;
      }
    }
    return false;
  }
`;

function buildInspectFeedDomScript(params: {
  selectors: readonly string[];
  alreadyLikedLabels: readonly string[];
}): string {
  return (
    "(function(params) {" +
    BROWSER_DOM_HELPERS_JS +
    String.raw`
      var selectors = params.selectors;
      var alreadyLikedLabels = params.alreadyLikedLabels;
      var posinsetSel = selectors[0];
      var feedUnitSel = selectors[1];
      var feedChildSel = selectors[2];
      var articleSel = selectors[3];

      var mainEl = document.querySelector('[role="main"]');
      var hasMain = mainEl !== null;
      var searchRoot = mainEl || document.body || document.documentElement;

      var posinsetEls = Array.prototype.slice.call(searchRoot.querySelectorAll(posinsetSel));
      var feedUnitEls = Array.prototype.slice.call(searchRoot.querySelectorAll(feedUnitSel));
      var feedChildEls = Array.prototype.slice.call(searchRoot.querySelectorAll(feedChildSel));
      var articleEls = Array.prototype.slice.call(searchRoot.querySelectorAll(articleSel));

      var primaryLikeButtons = findBottomUpLikeButtons(searchRoot, alreadyLikedLabels);
      var bottomUpCardSet = new Set();
      for (var bi = 0; bi < primaryLikeButtons.length; bi++) {
        var card = findBottomUpPostCard(primaryLikeButtons[bi], searchRoot, primaryLikeButtons);
        if (card) {
          bottomUpCardSet.add(card);
        }
      }
      var bottomUpEls = Array.from(bottomUpCardSet);

      var unique = new Set();
      var allGroups = [bottomUpEls, posinsetEls, feedUnitEls, feedChildEls, articleEls];
      for (var g = 0; g < allGroups.length; g++) {
        for (var gi = 0; gi < allGroups[g].length; gi++) {
          unique.add(allGroups[g][gi]);
        }
      }

      var mainButtonAriaLabels = [];
      var mainAdRenderingRoles = [];
      if (mainEl) {
        var seenMainAria = new Set();
        var mainRoleButtons = Array.prototype.slice.call(
          mainEl.querySelectorAll('[role="button"]')
        );
        for (var mb = 0; mb < mainRoleButtons.length; mb++) {
          var ariaVal = (mainRoleButtons[mb].getAttribute("aria-label") || "").trim();
          if (ariaVal && !seenMainAria.has(ariaVal)) {
            seenMainAria.add(ariaVal);
            mainButtonAriaLabels.push(ariaVal);
            if (mainButtonAriaLabels.length >= 15) break;
          }
        }

        var seenAdRoles = new Set();
        var adRoleEls = Array.prototype.slice.call(
          mainEl.querySelectorAll("[data-ad-rendering-role]")
        );
        for (var ar = 0; ar < adRoleEls.length; ar++) {
          var roleVal = (adRoleEls[ar].getAttribute("data-ad-rendering-role") || "").trim();
          if (roleVal && !seenAdRoles.has(roleVal)) {
            seenAdRoles.add(roleVal);
            mainAdRenderingRoles.push(roleVal);
            if (mainAdRenderingRoles.length >= 10) break;
          }
        }
      }

      var mainTextPreview = mainEl
        ? (mainEl.innerText || "").replace(/\s+/g, " ").trim().slice(0, 120)
        : "";

      var firstSampleArticle = null;
      for (var fa = 0; fa < articleEls.length; fa++) {
        if (!isCommentElement(articleEls[fa]) && !isNestedArticleElement(articleEls[fa])) {
          firstSampleArticle = articleEls[fa];
          break;
        }
      }
      if (!firstSampleArticle) {
        firstSampleArticle = articleEls[0] || bottomUpEls[0] || null;
      }

      var rejectionSummary = {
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
        evalError: null
      };

      var seen = new Set();
      var accepted = [];

      for (var b = 0; b < bottomUpEls.length; b++) {
        var bEl = bottomUpEls[b];
        if (seen.has(bEl)) continue;
        seen.add(bEl);
        rejectionSummary.totalCandidates += 1;

        if (isCommentElement(bEl)) {
          rejectionSummary.rejectedComment += 1;
          continue;
        }
        if (isContainedByAny(bEl, accepted)) {
          rejectionSummary.rejectedNested += 1;
          continue;
        }
        if (isSponsoredCard(bEl)) {
          rejectionSummary.rejectedSponsored += 1;
          continue;
        }
        var hasBottomUpIdentity =
          (bEl.innerText || "").trim().length > 0 ||
          bEl.querySelector("a[href], img, video") !== null;
        if (!hasBottomUpIdentity) {
          rejectionSummary.rejectedNoUrl += 1;
          continue;
        }
        accepted.push(bEl);
        rejectionSummary.accepted += 1;
      }

      var priorityOrder = [posinsetEls, feedUnitEls, articleEls, feedChildEls];
      for (var p = 0; p < priorityOrder.length; p++) {
        var list = priorityOrder[p];
        for (var li = 0; li < list.length; li++) {
          var el = list[li];
          if (seen.has(el)) continue;
          seen.add(el);
          rejectionSummary.totalCandidates += 1;

          if (isCommentElement(el)) {
            rejectionSummary.rejectedComment += 1;
            continue;
          }
          if (isNestedArticleElement(el) || isContainedByAny(el, accepted)) {
            rejectionSummary.rejectedNested += 1;
            continue;
          }
          var rect = el.getBoundingClientRect();
          if (rect.height < 80 || rect.width < 180) {
            rejectionSummary.rejectedSmall += 1;
            continue;
          }
          if (isSponsoredCard(el)) {
            rejectionSummary.rejectedSponsored += 1;
            continue;
          }
          if (!hasPostLikeActionButton(el, alreadyLikedLabels)) {
            rejectionSummary.rejectedNoLikeBtn += 1;
            continue;
          }
          var hasAnyIdentity =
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
          bottomUp: bottomUpEls.length
        },
        mainDiagnostics: {
          hasMain: hasMain,
          bottomUpLikeBtns: primaryLikeButtons.length,
          mainButtonAriaLabels: mainButtonAriaLabels,
          mainAdRenderingRoles: mainAdRenderingRoles,
          mainTextPreview: mainTextPreview,
          evalError: null
        },
        rejectionSummary: rejectionSummary
      };
    ` +
    "})(" +
    JSON.stringify(params) +
    ")"
  );
}

function buildExtractFeedCardsScript(params: {
  selectors: readonly string[];
  alreadyLikedLabels: readonly string[];
}): string {
  return (
    "(function(params) {" +
    BROWSER_DOM_HELPERS_JS +
    String.raw`
      var selectors = params.selectors;
      var alreadyLikedLabels = params.alreadyLikedLabels;
      var mainEl = document.querySelector('[role="main"]');
      var searchRoot = mainEl || document.body || document.documentElement;

      var articleNodes = Array.prototype.slice.call(
        searchRoot.querySelectorAll('div[role="article"]')
      );
      var firstSampleArticle = null;
      for (var fa = 0; fa < articleNodes.length; fa++) {
        if (!isCommentElement(articleNodes[fa]) && !isNestedArticleElement(articleNodes[fa])) {
          firstSampleArticle = articleNodes[fa];
          break;
        }
      }

      var primaryLikeButtons = findBottomUpLikeButtons(searchRoot, alreadyLikedLabels);
      var diagnostics = {
        totalCandidates: 0,
        accepted: 0,
        rejectedNested: 0,
        rejectedComment: 0,
        rejectedSmall: 0,
        rejectedSponsored: 0,
        rejectedNoLikeBtn: 0,
        rejectedNoUrl: 0,
        bottomUpLikeBtns: primaryLikeButtons.length,
        firstArticleButtonLabels: [],
        evalError: null
      };

      var seenElements = new Set();
      var accepted = [];
      var firstBottomUpCard = null;

      // Strategy 1 (primary): bottom-up post card discovery from valid Like buttons inside searchRoot
      for (var bi = 0; bi < primaryLikeButtons.length; bi++) {
        var card = findBottomUpPostCard(
          primaryLikeButtons[bi],
          searchRoot,
          primaryLikeButtons
        );
        if (!card) {
          diagnostics.totalCandidates += 1;
          diagnostics.rejectedSmall += 1;
          continue;
        }
        if (!firstBottomUpCard) {
          firstBottomUpCard = card;
        }
        if (seenElements.has(card)) continue;
        seenElements.add(card);
        diagnostics.totalCandidates += 1;

        if (isCommentElement(card)) {
          diagnostics.rejectedComment += 1;
          continue;
        }
        if (isContainedByAny(card, accepted)) {
          diagnostics.rejectedNested += 1;
          continue;
        }

        accepted.push(card);
      }

      // Strategy 2 (legacy fallback): canonical selectors inside searchRoot
      for (var si = 0; si < selectors.length; si++) {
        var nodes = Array.prototype.slice.call(searchRoot.querySelectorAll(selectors[si]));
        for (var ni = 0; ni < nodes.length; ni++) {
          var el = nodes[ni];
          if (seenElements.has(el)) continue;
          seenElements.add(el);
          diagnostics.totalCandidates += 1;

          if (isCommentElement(el)) {
            diagnostics.rejectedComment += 1;
            continue;
          }
          if (isNestedArticleElement(el) || isContainedByAny(el, accepted)) {
            diagnostics.rejectedNested += 1;
            continue;
          }
          var rect = el.getBoundingClientRect();
          if (rect.height < 80 || rect.width < 180) {
            diagnostics.rejectedSmall += 1;
            continue;
          }
          if (!hasPostLikeActionButton(el, alreadyLikedLabels)) {
            diagnostics.rejectedNoLikeBtn += 1;
            continue;
          }

          accepted.push(el);
        }
      }

      var sampleCard = firstSampleArticle || articleNodes[0] || firstBottomUpCard;
      if (sampleCard) {
        diagnostics.firstArticleButtonLabels = collectButtonSamples(sampleCard);
      }

      // Preserve top-to-bottom DOM order
      accepted.sort(function(a, b) {
        if (a === b) return 0;
        var pos = a.compareDocumentPosition(b);
        if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
        if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
        return 0;
      });

      return { accepted: accepted, diagnostics: diagnostics };
    ` +
    "})(" +
    JSON.stringify(params) +
    ")"
  );
}

interface ExtractedPostMetadata {
  hrefs: string[];
  author: string;
  postText: string;
  mediaHint: string;
  isSponsored: boolean;
  isAlreadyLiked: boolean;
}

/**
 * ElementHandle.evaluate / evaluateHandle require a JS Function so Playwright
 * sets isFunction=true and passes (element, arg). Building these functions in
 * Node from raw string literals ensures tsx/esbuild never injects __name(...).
 */
const EXPAND_SEE_MORE_EVAL_FN = new Function(
  "el",
  BROWSER_DOM_HELPERS_JS +
    String.raw`
      var buttons = Array.prototype.slice.call(
        el.querySelectorAll('div[role="button"], span[role="button"]')
      );
      for (var i = 0; i < buttons.length; i++) {
        var btn = buttons[i];
        if (isInsideCommentArea(btn, el)) continue;
        var txt = (btn.innerText || "").trim().toLowerCase();
        if (txt === "lihat selengkapnya" || txt === "see more") {
          btn.click();
          break;
        }
      }
    `
) as (el: HTMLElement) => void;

const EXTRACT_POST_METADATA_EVAL_FN = new Function(
  "el",
  "alreadyLikedLabels",
  BROWSER_DOM_HELPERS_JS +
    String.raw`
      var anchorNodes = Array.prototype.slice.call(el.querySelectorAll("a[href]"));
      var hrefs = [];
      for (var ai = 0; ai < anchorNodes.length; ai++) {
        var anchor = anchorNodes[ai];
        if (isInsideCommentArea(anchor, el)) continue;
        var href = anchor.getAttribute("href") || "";
        if (href) hrefs.push(href);
      }

      var author = "";
      var ignoredAuthorLabels = new Set([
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
        "kirim"
      ]);
      var authorCandidates = Array.prototype.slice.call(
        el.querySelectorAll(
          "h2 a, h3 a, h4 a, h2, h3, h4, strong a, a[role='link'] strong, span strong, a[role='link']"
        )
      );
      for (var ac = 0; ac < authorCandidates.length; ac++) {
        var node = authorCandidates[ac];
        if (isInsideCommentArea(node, el)) continue;
        var rawText = (node.innerText || "").replace(/\s+/g, " ").trim();
        var cleanedText = rawText
          .replace(/(?:\s*[·•]\s*(?:follow|ikuti))+$/i, "")
          .trim();
        var lower = cleanedText.toLowerCase();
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

      var messageNodes = Array.prototype.slice.call(
        el.querySelectorAll('div[data-ad-preview="message"], div[dir="auto"]')
      );
      var dirAutoBlocks = [];
      var seenBlocks = new Set();
      for (var mi = 0; mi < messageNodes.length; mi++) {
        var mNode = messageNodes[mi];
        if (isInsideCommentArea(mNode, el)) continue;
        var mTxt = (mNode.innerText || "").trim();
        if (mTxt.length >= 4 && !seenBlocks.has(mTxt)) {
          seenBlocks.add(mTxt);
          dirAutoBlocks.push(mTxt);
        }
      }

      var fullInnerText = (el.innerText || "").trim();
      var isSponsored = isSponsoredCard(el);
      var postText =
        dirAutoBlocks.length > 0
          ? dirAutoBlocks.join("\n").slice(0, 1500)
          : fullInnerText.slice(0, 1000);

      var mediaHint = "";
      var images = Array.prototype.slice.call(el.querySelectorAll("img"));
      for (var ii = 0; ii < images.length; ii++) {
        var img = images[ii];
        if (isInsideCommentArea(img, el)) continue;
        var src = img.getAttribute("src") || "";
        if (/emoji\.php|\/images\/emoji/i.test(src)) continue;
        var imgRect = img.getBoundingClientRect();
        var alt = (img.getAttribute("alt") || "").trim();
        var isSubstantialImage =
          (imgRect.width >= 100 && imgRect.height >= 100) ||
          img.naturalWidth >= 100 ||
          alt.length >= 4;
        if (!isSubstantialImage) continue;
        if (alt.length >= 4) {
          mediaHint = alt.slice(0, 120);
          break;
        }
        if (src) {
          try {
            var parsedSrc = new URL(src, "https://www.facebook.com");
            mediaHint = parsedSrc.pathname.slice(-80);
            break;
          } catch (e) {
            // ignore malformed img src
          }
        }
      }

      if (!mediaHint) {
        var videos = Array.prototype.slice.call(el.querySelectorAll("video"));
        for (var vi = 0; vi < videos.length; vi++) {
          var vid = videos[vi];
          if (isInsideCommentArea(vid, el)) continue;
          var hint =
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
        for (var hi = 0; hi < hrefs.length; hi++) {
          var rawHref = hrefs[hi];
          if (!rawHref || rawHref === "#" || rawHref.indexOf("javascript:") === 0) {
            continue;
          }
          try {
            var parsedHref = new URL(rawHref, "https://www.facebook.com");
            if (parsedHref.pathname && parsedHref.pathname !== "/") {
              mediaHint = parsedHref.pathname.slice(0, 120);
              break;
            }
          } catch (e) {
            // ignore malformed href
          }
        }
      }

      var isAlreadyLiked = false;
      var actionBarSet = new Set(findActionBarLikeButtonsIn(el));
      var actionButtons = Array.prototype.slice.call(
        el.querySelectorAll('div[role="button"], span[role="button"], button')
      );
      for (var bi = 0; bi < actionButtons.length; bi++) {
        var btn = actionButtons[bi];
        if (isInsideCommentArea(btn, el)) continue;
        if (classifyButton(btn, alreadyLikedLabels, actionBarSet) === "already_liked") {
          isAlreadyLiked = true;
          break;
        }
      }

      return {
        hrefs: hrefs,
        author: author,
        postText: postText.trim(),
        mediaHint: mediaHint,
        isSponsored: isSponsored,
        isAlreadyLiked: isAlreadyLiked
      };
    `
) as (el: HTMLElement, alreadyLikedLabels: string[]) => ExtractedPostMetadata;

const CHECK_ALREADY_LIKED_EVAL_FN = new Function(
  "el",
  "alreadyLikedLabels",
  BROWSER_DOM_HELPERS_JS +
    String.raw`
      var actionBarSet = new Set(findActionBarLikeButtonsIn(el));
      var buttons = Array.prototype.slice.call(
        el.querySelectorAll('div[role="button"], span[role="button"], button')
      );
      for (var i = 0; i < buttons.length; i++) {
        var btn = buttons[i];
        if (isInsideCommentArea(btn, el)) continue;
        if (classifyButton(btn, alreadyLikedLabels, actionBarSet) === "already_liked") {
          return true;
        }
      }
      return false;
    `
) as (el: HTMLElement, alreadyLikedLabels: string[]) => boolean;

const FIND_LIKE_BUTTON_EVAL_FN = new Function(
  "el",
  "params",
  BROWSER_DOM_HELPERS_JS +
    String.raw`
      var labels = params.labels;
      var alreadyLikedLabels = params.alreadyLikedLabels;
      var actionBarSet = new Set(findActionBarLikeButtonsIn(el));
      var buttons = Array.prototype.slice.call(
        el.querySelectorAll('div[role="button"], span[role="button"], button')
      );

      var primaryPrefixRe = new RegExp("^" + labels[0] + "(?:\\b|[\\s:,(\\d-]|$)", "i");
      var secondaryPrefixRe = new RegExp("^" + labels[1] + "(?:\\b|[\\s:,(\\d-]|$)", "i");

      var bestBtn = null;
      var bestScore = -1;

      for (var i = 0; i < buttons.length; i++) {
        var btn = buttons[i];
        if (isInsideCommentArea(btn, el)) continue;
        if (!isElementRendered(btn)) continue;

        var label = (btn.getAttribute("aria-label") || "").trim().toLowerCase();
        var text = (btn.innerText || "").replace(/\s+/g, " ").trim().toLowerCase();
        var pressed = (btn.getAttribute("aria-pressed") || "").trim().toLowerCase();
        var hasRoleAttr = hasLikeRenderingRoleAttr(btn);
        var isActionBarBtn = actionBarSet.has(btn);

        if (pressed === "true") continue;
        if (isNonLikeActionLabel(label) || isReactionSummaryAria(label)) continue;
        if (isAlreadyLikedLabel(label, text, alreadyLikedLabels)) continue;

        var isExactPrimaryAria = label === labels[0];
        var isExactSecondaryAria = label === labels[1];
        var isChangeLikeReaction =
          label === "change like reaction" || label === "ubah reaksi suka";
        var isPrefixPrimaryAria = primaryPrefixRe.test(label);
        var isPrefixSecondaryAria = secondaryPrefixRe.test(label);
        var isExactPrimaryText = text === labels[0];
        var isExactSecondaryText = text === labels[1];

        var isCandidate =
          hasRoleAttr ||
          isActionBarBtn ||
          isExactPrimaryAria ||
          isExactSecondaryAria ||
          isChangeLikeReaction ||
          isPrefixPrimaryAria ||
          isPrefixSecondaryAria ||
          isExactPrimaryText ||
          isExactSecondaryText;

        if (!isCandidate) continue;

        var score = 0;
        if (hasRoleAttr) score += 100;
        if (isActionBarBtn) score += 70;
        if (isExactPrimaryAria) score += 80;
        else if (isExactSecondaryAria) score += 75;
        else if (isPrefixPrimaryAria) score += 45;
        else if (isPrefixSecondaryAria) score += 40;
        else if (isChangeLikeReaction) score += 20;

        if (isExactPrimaryText) score += 60;
        else if (isExactSecondaryText) score += 55;

        if (
          !isActionBarBtn &&
          !hasRoleAttr &&
          /\b(people|orang|reactions|reaksi|see who|lihat siapa)\b/i.test(label)
        ) {
          score -= 60;
        }

        var rect = btn.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          score += 5;
        }

        if (score > bestScore) {
          bestScore = score;
          bestBtn = btn;
        }
      }

      return bestBtn;
    `
) as (
  el: HTMLElement,
  params: { labels: string[]; alreadyLikedLabels: string[] }
) => HTMLElement | null;

let feedPostUidCounter = 0;

const TAG_FEED_POST_UID_EVAL_FN = new Function(
  "el",
  "uid",
  'el.setAttribute("data-fesnuk-post-uid", uid);'
) as (el: HTMLElement, uid: string) => void;

const IS_INSIDE_COMMENT_AREA_EVAL_FN = new Function(
  "el",
  `
    var cur = el;
    var depth = 0;
    while (cur && depth < 25) {
      if (cur.hasAttribute && cur.hasAttribute("data-fesnuk-post-uid")) {
        return false;
      }
      var role = cur.getAttribute ? (cur.getAttribute("role") || "") : "";
      var aria = cur.getAttribute ? (cur.getAttribute("aria-label") || "").trim().toLowerCase() : "";
      if (
        aria.indexOf("komentar oleh") === 0 ||
        aria.indexOf("comment by") === 0 ||
        aria.indexOf("balasan oleh") === 0 ||
        aria.indexOf("reply by") === 0 ||
        aria.indexOf("komentar dari") === 0 ||
        aria.indexOf("comment from") === 0 ||
        aria.indexOf("tulis komentar") !== -1 ||
        aria.indexOf("write a comment") !== -1
      ) {
        return true;
      }
      if (
        role === "article" &&
        cur.parentElement &&
        cur.parentElement.closest &&
        cur.parentElement.closest('[role="article"]') !== null
      ) {
        return true;
      }
      cur = cur.parentElement;
      depth += 1;
    }
    return false;
  `
) as (el: Element) => boolean;

const IS_INSIDE_MESSAGE_BODY_EVAL_FN = new Function(
  "el",
  'return Boolean(el.closest && el.closest(\'div[data-ad-preview="message"]\'));'
) as (el: Element) => boolean;

const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g;

function normalizeSpaces(raw: string): string {
  return raw.replace(ZERO_WIDTH_RE, "").replace(/\s+/g, " ").trim();
}

function collapseLetters(raw: string): string {
  return raw
    .replace(ZERO_WIDTH_RE, "")
    .replace(/[\s·•\-_.,:|/]+/g, "")
    .trim()
    .toLowerCase();
}

const SPONSORED_TEXT_RE =
  /\b(bersponsor|sponsored|kemitraan\s+berbayar|paid\s+partnership)\b/i;

const SPONSORED_AD_HREF_RE = /(\/ads\/|ads_preferences|ad_id=)/i;

const SPONSORED_CTA_EXACT_RE =
  /^(selengkapnya|learn\s+more|beli\s+sekarang|shop\s+now|daftar(\s+sekarang)?|sign\s+up|kirim\s+pesan|send\s+message)$/i;

const GROUP_HREF_RE = /\/groups\//i;

const GROUP_MARKER_RE =
  /\b(grup\s+publik|public\s+group|grup\s+privat|private\s+group|postingan\s+grup|group\s+post|gabung\s+grup|join\s+group)\b/i;

const PAGE_HREF_RE = /\/pages\//i;

const PAGE_SUGGESTED_MARKER_RE =
  /\b(disarankan\s+untuk\s+anda|suggested\s+for\s+you|reels\s+dan\s+video\s+pendek|reels\s+and\s+short\s+videos)\b/i;

const FOLLOW_BUTTON_LABEL_RE = /^(ikuti|follow)(?:\s+.+)?$/i;
const FOLLOWING_EXCLUDED_RE =
  /\b(mengikuti|following|berhenti\s+mengikuti|unfollow)\b/i;

/**
 * Pure classification logic over extracted post signals so it can be unit-tested
 * without a live browser.
 */
export function classifyFeedPostSignals(
  signals: FeedPostClassificationSignals
): FeedPostClassification {
  let sponsoredReason: string | undefined;
  let groupReason: string | undefined;
  let pageReason: string | undefined;

  // 1. Sponsored / Ad signals
  const rootAria = normalizeSpaces(signals.rootAriaLabel);
  if (SPONSORED_TEXT_RE.test(rootAria)) {
    sponsoredReason = `aria-label:${rootAria.slice(0, 60)}`;
  }

  if (!sponsoredReason) {
    for (const label of signals.sponsoredAriaLabels) {
      const cleaned = normalizeSpaces(label);
      if (SPONSORED_TEXT_RE.test(cleaned)) {
        sponsoredReason = `aria-label:${cleaned.slice(0, 60)}`;
        break;
      }
    }
  }

  if (!sponsoredReason) {
    for (const href of signals.adLinks) {
      if (SPONSORED_AD_HREF_RE.test(href)) {
        sponsoredReason = `ad-link:${href.slice(0, 80)}`;
        break;
      }
    }
  }

  if (!sponsoredReason) {
    for (const line of signals.headerLines) {
      const cleaned = normalizeSpaces(line);
      if (!cleaned) continue;
      if (SPONSORED_TEXT_RE.test(cleaned)) {
        sponsoredReason = `header-text:${cleaned.slice(0, 60)}`;
        break;
      }
      if (cleaned.length <= 36) {
        const collapsed = collapseLetters(cleaned);
        if (collapsed === "sponsored" || collapsed === "bersponsor") {
          sponsoredReason = `header-split-text:${collapsed}`;
          break;
        }
      }
    }
  }

  if (!sponsoredReason) {
    for (const candidate of signals.obfuscatedHeaderCandidates) {
      const cleaned = normalizeSpaces(candidate);
      if (!cleaned || cleaned.length > 48) continue;
      if (SPONSORED_TEXT_RE.test(cleaned)) {
        sponsoredReason = `header-span:${cleaned.slice(0, 60)}`;
        break;
      }
      const collapsed = collapseLetters(cleaned);
      if (collapsed === "sponsored" || collapsed === "bersponsor") {
        sponsoredReason = `header-obfuscated-span:${collapsed}`;
        break;
      }
    }
  }

  if (!sponsoredReason) {
    for (const cta of signals.ctaLabels) {
      const cleaned = normalizeSpaces(cta);
      if (SPONSORED_CTA_EXACT_RE.test(cleaned)) {
        sponsoredReason = `cta:${cleaned}`;
        break;
      }
    }
  }

  // 2. Group post signals
  for (const href of signals.groupLinks) {
    if (GROUP_HREF_RE.test(href)) {
      groupReason = `group-link:${href.slice(0, 80)}`;
      break;
    }
  }

  if (!groupReason && GROUP_MARKER_RE.test(rootAria)) {
    groupReason = `group-root-aria:${rootAria.slice(0, 60)}`;
  }

  if (!groupReason) {
    for (const aria of signals.groupAriaLabels) {
      const cleaned = normalizeSpaces(aria);
      if (
        GROUP_MARKER_RE.test(cleaned) ||
        /^(grup|group)\b/i.test(cleaned)
      ) {
        groupReason = `group-aria:${cleaned.slice(0, 60)}`;
        break;
      }
    }
  }

  if (!groupReason) {
    for (const line of signals.headerLines) {
      const cleaned = normalizeSpaces(line);
      if (GROUP_MARKER_RE.test(cleaned)) {
        groupReason = `group-header:${cleaned.slice(0, 60)}`;
        break;
      }
    }
  }

  // 3. Page / Suggested post signals
  for (const href of signals.pageLinks) {
    if (PAGE_HREF_RE.test(href)) {
      pageReason = `page-link:${href.slice(0, 80)}`;
      break;
    }
  }

  if (!pageReason && PAGE_SUGGESTED_MARKER_RE.test(rootAria)) {
    pageReason = `suggested-root-aria:${rootAria.slice(0, 60)}`;
  }

  if (!pageReason) {
    for (const aria of signals.pageSuggestedAriaLabels) {
      const cleaned = normalizeSpaces(aria);
      if (PAGE_SUGGESTED_MARKER_RE.test(cleaned)) {
        pageReason = `suggested-aria:${cleaned.slice(0, 60)}`;
        break;
      }
    }
  }

  if (!pageReason) {
    for (const line of signals.headerLines) {
      const cleaned = normalizeSpaces(line);
      if (PAGE_SUGGESTED_MARKER_RE.test(cleaned)) {
        pageReason = `suggested-header:${cleaned.slice(0, 60)}`;
        break;
      }
    }
  }

  if (!pageReason) {
    for (const followLabel of signals.headerFollowLabels) {
      const cleaned = normalizeSpaces(followLabel);
      if (!cleaned || FOLLOWING_EXCLUDED_RE.test(cleaned)) continue;
      if (FOLLOW_BUTTON_LABEL_RE.test(cleaned)) {
        pageReason = `header-follow:${cleaned.slice(0, 60)}`;
        break;
      }
    }
  }

  return {
    isSponsored: Boolean(sponsoredReason),
    isGroup: Boolean(groupReason),
    isPageOrSuggested: Boolean(pageReason),
    reasons: {
      ...(sponsoredReason ? { sponsored: sponsoredReason } : {}),
      ...(groupReason ? { group: groupReason } : {}),
      ...(pageReason ? { pageOrSuggested: pageReason } : {}),
    },
  };
}

async function isLocatorInCommentArea(locator: Locator): Promise<boolean> {
  try {
    return await locator.evaluate(IS_INSIDE_COMMENT_AREA_EVAL_FN, undefined, {
      timeout: 450,
    });
  } catch {
    return false;
  }
}

async function isLocatorInMessageBody(locator: Locator): Promise<boolean> {
  try {
    return await locator.evaluate(IS_INSIDE_MESSAGE_BODY_EVAL_FN, undefined, {
      timeout: 450,
    });
  } catch {
    return false;
  }
}

/**
 * Safely classifies a feed post Locator before Like/Comment actions.
 * Uses Playwright Locator APIs (never ElementHandle) with per-item try/catch so
 * transient/re-rendered DOM nodes never throw or go stale.
 */
export async function classifyFeedPost(
  postLocator: Locator
): Promise<FeedPostClassification> {
  const signals: FeedPostClassificationSignals = {
    rootAriaLabel: "",
    headerLines: [],
    sponsoredAriaLabels: [],
    obfuscatedHeaderCandidates: [],
    adLinks: [],
    ctaLabels: [],
    groupLinks: [],
    groupAriaLabels: [],
    pageLinks: [],
    pageSuggestedAriaLabels: [],
    headerFollowLabels: [],
  };

  let postBox: { x: number; y: number; width: number; height: number } | null =
    null;
  try {
    postBox = await postLocator.boundingBox({ timeout: 600 });
  } catch {
    postBox = null;
  }

  const isWithinHeaderZone = async (cand: Locator): Promise<boolean> => {
    if (!postBox) return true;
    try {
      const box = await cand.boundingBox({ timeout: 400 });
      if (!box) return true;
      return box.y - postBox.y <= 280;
    } catch {
      return true;
    }
  };

  // Root aria-label & top header lines
  try {
    signals.rootAriaLabel =
      (await postLocator.getAttribute("aria-label", { timeout: 500 })) || "";
  } catch {
    // ignore
  }

  try {
    const rawInnerText = await postLocator.innerText({ timeout: 1200 });
    const lines = rawInnerText
      .split(/\r?\n/)
      .map((l) => normalizeSpaces(l))
      .filter(Boolean);
    // Keep only top header lines (before post body / comments)
    signals.headerLines = lines.slice(0, 6);
  } catch {
    // ignore
  }

  // 1. Sponsored aria-label indicators
  try {
    const sponsoredAriaLoc = postLocator.locator(
      '[aria-label*="Bersponsor" i], [aria-label*="Sponsored" i], [aria-label*="Kemitraan berbayar" i], [aria-label*="Paid partnership" i]'
    );
    const count = Math.min(await sponsoredAriaLoc.count(), 6);
    for (let i = 0; i < count; i++) {
      try {
        const item = sponsoredAriaLoc.nth(i);
        if (await isLocatorInCommentArea(item)) continue;
        const aria = await item.getAttribute("aria-label", { timeout: 400 });
        if (aria) signals.sponsoredAriaLabels.push(aria);
      } catch {
        // per-item safe guard
      }
    }
  } catch {
    // ignore
  }

  // 2. Sponsored ad links (/ads/, ads_preferences, ad_id=)
  try {
    const adLinkLoc = postLocator.locator(
      'a[href*="/ads/" i], a[href*="ads_preferences" i], a[href*="ad_id=" i]'
    );
    const count = Math.min(await adLinkLoc.count(), 6);
    for (let i = 0; i < count; i++) {
      try {
        const item = adLinkLoc.nth(i);
        if (await isLocatorInCommentArea(item)) continue;
        const href = await item.getAttribute("href", { timeout: 400 });
        if (href) signals.adLinks.push(href);
      } catch {
        // per-item safe guard
      }
    }
  } catch {
    // ignore
  }

  // 3. Obfuscated / split-letter Sponsored header spans & links
  try {
    const headerSpanLoc = postLocator.locator(
      'a[role="link"], span[id], h2 a, h3 a, h4 a'
    );
    const count = Math.min(await headerSpanLoc.count(), 20);
    for (let i = 0; i < count; i++) {
      try {
        const item = headerSpanLoc.nth(i);
        if (await isLocatorInCommentArea(item)) continue;
        if (await isLocatorInMessageBody(item)) continue;
        if (!(await isWithinHeaderZone(item))) continue;

        const txt = await item.innerText({ timeout: 400 }).catch(() => "");
        if (txt && txt.length <= 48) {
          signals.obfuscatedHeaderCandidates.push(txt);
        }

        // Check split-letter child spans (ignoring aria-hidden decoys)
        const childSpans = item.locator('span:not([aria-hidden="true"])');
        const spanCount = await childSpans.count().catch(() => 0);
        if (spanCount >= 6 && spanCount <= 50) {
          const pieceTexts = await childSpans.allInnerTexts().catch(() => []);
          const joined = pieceTexts
            .map((p) => normalizeSpaces(p))
            .filter((p) => p.length > 0 && p.length <= 3)
            .join("");
          if (joined.length >= 8 && joined.length <= 32) {
            signals.obfuscatedHeaderCandidates.push(joined);
          }
        }
      } catch {
        // per-item safe guard
      }
    }
  } catch {
    // ignore
  }

  // 4. Typical Ad CTA buttons/links (exact label so "Lihat selengkapnya" & "Kirim" won't false-positive)
  try {
    const ctaTextLoc = postLocator
      .locator('[role="button"], button, a[role="link"]')
      .filter({
        hasText:
          /^\s*(selengkapnya|learn\s+more|beli\s+sekarang|shop\s+now|daftar(\s+sekarang)?|sign\s+up|kirim\s+pesan|send\s+message)\s*$/i,
      });
    const count = Math.min(await ctaTextLoc.count(), 6);
    for (let i = 0; i < count; i++) {
      try {
        const item = ctaTextLoc.nth(i);
        if (await isLocatorInCommentArea(item)) continue;
        if (!(await item.isVisible().catch(() => false))) continue;
        const txt = await item.innerText({ timeout: 400 });
        if (txt) signals.ctaLabels.push(txt);
      } catch {
        // per-item safe guard
      }
    }
  } catch {
    // ignore
  }

  try {
    const ctaAriaLoc = postLocator.locator(
      [
        '[aria-label="Selengkapnya" i]',
        '[aria-label="Learn More" i]',
        '[aria-label="Beli Sekarang" i]',
        '[aria-label="Shop Now" i]',
        '[aria-label="Daftar" i]',
        '[aria-label="Daftar Sekarang" i]',
        '[aria-label="Sign Up" i]',
        '[aria-label="Kirim Pesan" i]',
        '[aria-label="Send Message" i]',
      ].join(", ")
    );
    const count = Math.min(await ctaAriaLoc.count(), 6);
    for (let i = 0; i < count; i++) {
      try {
        const item = ctaAriaLoc.nth(i);
        if (await isLocatorInCommentArea(item)) continue;
        if (!(await item.isVisible().catch(() => false))) continue;
        const aria = await item.getAttribute("aria-label", { timeout: 400 });
        if (aria) signals.ctaLabels.push(aria);
      } catch {
        // per-item safe guard
      }
    }
  } catch {
    // ignore
  }

  // 5. Group links & aria-label markers
  try {
    const groupLinkLoc = postLocator.locator('a[href*="/groups/" i]');
    const count = Math.min(await groupLinkLoc.count(), 8);
    for (let i = 0; i < count; i++) {
      try {
        const item = groupLinkLoc.nth(i);
        if (await isLocatorInCommentArea(item)) continue;
        const href = await item.getAttribute("href", { timeout: 400 });
        if (href) signals.groupLinks.push(href);
      } catch {
        // per-item safe guard
      }
    }
  } catch {
    // ignore
  }

  try {
    const groupAriaLoc = postLocator.locator(
      '[aria-label*="Grup" i], [aria-label*="Group" i]'
    );
    const count = Math.min(await groupAriaLoc.count(), 8);
    for (let i = 0; i < count; i++) {
      try {
        const item = groupAriaLoc.nth(i);
        if (await isLocatorInCommentArea(item)) continue;
        if (!(await isWithinHeaderZone(item))) continue;
        const aria = await item.getAttribute("aria-label", { timeout: 400 });
        if (aria) signals.groupAriaLabels.push(aria);
      } catch {
        // per-item safe guard
      }
    }
  } catch {
    // ignore
  }

  // 6. Page links (/pages/), Suggested/Reels markers, and header Follow/Ikuti buttons
  try {
    const pageLinkLoc = postLocator.locator('a[href*="/pages/" i]');
    const count = Math.min(await pageLinkLoc.count(), 6);
    for (let i = 0; i < count; i++) {
      try {
        const item = pageLinkLoc.nth(i);
        if (await isLocatorInCommentArea(item)) continue;
        const href = await item.getAttribute("href", { timeout: 400 });
        if (href) signals.pageLinks.push(href);
      } catch {
        // per-item safe guard
      }
    }
  } catch {
    // ignore
  }

  try {
    const suggestedAriaLoc = postLocator.locator(
      '[aria-label*="Disarankan" i], [aria-label*="Suggested" i], [aria-label*="Reels" i]'
    );
    const count = Math.min(await suggestedAriaLoc.count(), 6);
    for (let i = 0; i < count; i++) {
      try {
        const item = suggestedAriaLoc.nth(i);
        if (await isLocatorInCommentArea(item)) continue;
        if (!(await isWithinHeaderZone(item))) continue;
        const aria = await item.getAttribute("aria-label", { timeout: 400 });
        if (aria) signals.pageSuggestedAriaLabels.push(aria);
      } catch {
        // per-item safe guard
      }
    }
  } catch {
    // ignore
  }

  try {
    const followBtnTextLoc = postLocator
      .locator('[role="button"], button, a[role="link"]')
      .filter({ hasText: /^\s*(ikuti|follow)\s*$/i });
    const count = Math.min(await followBtnTextLoc.count(), 6);
    for (let i = 0; i < count; i++) {
      try {
        const item = followBtnTextLoc.nth(i);
        if (await isLocatorInCommentArea(item)) continue;
        if (!(await isWithinHeaderZone(item))) continue;
        if (!(await item.isVisible().catch(() => false))) continue;
        const txt = await item.innerText({ timeout: 400 });
        if (txt) signals.headerFollowLabels.push(txt);
      } catch {
        // per-item safe guard
      }
    }
  } catch {
    // ignore
  }

  try {
    const followBtnAriaLoc = postLocator.locator(
      '[role="button"][aria-label^="Ikuti" i], [role="button"][aria-label^="Follow" i], button[aria-label^="Ikuti" i], button[aria-label^="Follow" i]'
    );
    const count = Math.min(await followBtnAriaLoc.count(), 6);
    for (let i = 0; i < count; i++) {
      try {
        const item = followBtnAriaLoc.nth(i);
        if (await isLocatorInCommentArea(item)) continue;
        if (!(await isWithinHeaderZone(item))) continue;
        if (!(await item.isVisible().catch(() => false))) continue;
        const aria = await item.getAttribute("aria-label", { timeout: 400 });
        if (aria) signals.headerFollowLabels.push(aria);
      } catch {
        // per-item safe guard
      }
    }
  } catch {
    // ignore
  }

  return classifyFeedPostSignals(signals);
}

export async function inspectFeedDomCandidates(
  page: Page
): Promise<FeedDomCandidateStats> {
  try {
    return await page.evaluate<FeedDomCandidateStats>(
      buildInspectFeedDomScript({
        selectors: [...FEED_CARD_CANDIDATE_SELECTORS],
        alreadyLikedLabels: [...ALREADY_LIKED_EXACT_LABELS],
      })
    );
  } catch (err) {
    const evalError = formatEvaluateError(err);
    console.error(
      `[fb-worker] inspectFeedDomCandidates page.evaluate error: ${evalError}`
    );
    return {
      totalUnique: 0,
      bySelector: {
        ariaPosinset: 0,
        feedUnit: 0,
        feedDirectChild: 0,
        roleArticle: 0,
        bottomUp: 0,
      },
      mainDiagnostics: createEmptyMainDiagnostics(evalError),
      rejectionSummary: createEmptyRejectionStats(evalError),
    };
  }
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

  let evalHandle = null;
  try {
    evalHandle = await page.evaluateHandle(
      buildExtractFeedCardsScript({
        selectors: prioritySelectors,
        alreadyLikedLabels: [...ALREADY_LIKED_EXACT_LABELS],
      })
    );
  } catch (err) {
    const evalError = formatEvaluateError(err);
    console.error(
      `[fb-worker] extractVisibleFeedPosts page.evaluateHandle error: ${evalError}`
    );
    onDiagnostics?.(createEmptyRejectionStats(evalError));
    return [];
  }

  let diagnostics: FeedRejectionStats = createEmptyRejectionStats();
  let properties: Map<string, Awaited<ReturnType<typeof evalHandle.getProperty>>> | null =
    null;

  try {
    const acceptedProp = await evalHandle.getProperty("accepted");
    const diagProp = await evalHandle.getProperty("diagnostics");

    try {
      const rawDiag = (await diagProp.jsonValue()) as FeedRejectionStats | null;
      if (rawDiag) {
        diagnostics = {
          ...rawDiag,
          evalError: rawDiag.evalError ?? null,
        };
      }
    } catch (err) {
      const evalError = formatEvaluateError(err);
      console.error(
        `[fb-worker] extractVisibleFeedPosts diagnostics jsonValue error: ${evalError}`
      );
      diagnostics.evalError = evalError;
    } finally {
      await diagProp.dispose().catch(() => undefined);
    }

    try {
      properties = await acceptedProp.getProperties();
    } catch (err) {
      const evalError = formatEvaluateError(err);
      console.error(
        `[fb-worker] extractVisibleFeedPosts accepted getProperties error: ${evalError}`
      );
      diagnostics.evalError = diagnostics.evalError ?? evalError;
    } finally {
      await acceptedProp.dispose().catch(() => undefined);
    }
  } catch (err) {
    const evalError = formatEvaluateError(err);
    console.error(
      `[fb-worker] extractVisibleFeedPosts handle property error: ${evalError}`
    );
    diagnostics.evalError = diagnostics.evalError ?? evalError;
  } finally {
    await evalHandle.dispose().catch(() => undefined);
  }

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
    try {
      await handle.evaluate(EXPAND_SEE_MORE_EVAL_FN);
    } catch (err) {
      const evalError = formatEvaluateError(err);
      console.error(
        `[fb-worker] extractVisibleFeedPosts expandSeeMore evaluate error: ${evalError}`
      );
      diagnostics.evalError = diagnostics.evalError ?? evalError;
    }

    let metadata: ExtractedPostMetadata | null = null;
    try {
      metadata = await handle.evaluate(EXTRACT_POST_METADATA_EVAL_FN, [
        ...ALREADY_LIKED_EXACT_LABELS,
      ]);
    } catch (err) {
      const evalError = formatEvaluateError(err);
      console.error(
        `[fb-worker] extractVisibleFeedPosts metadata evaluate error: ${evalError}`
      );
      diagnostics.evalError = diagnostics.evalError ?? evalError;
    }

    if (!metadata) {
      diagnostics.rejectedNoUrl += 1;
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

    feedPostUidCounter += 1;
    const postUid = `fp-${Date.now().toString(36)}-${feedPostUidCounter}`;
    try {
      await handle.evaluate(TAG_FEED_POST_UID_EVAL_FN, postUid);
    } catch (err) {
      const evalError = formatEvaluateError(err);
      console.error(
        `[fb-worker] extractVisibleFeedPosts tagPostUid evaluate error: ${evalError}`
      );
      diagnostics.evalError = diagnostics.evalError ?? evalError;
    }

    const postLocator = page
      .locator(`[data-fesnuk-post-uid="${postUid}"]`)
      .first();

    seenResolvedUrls.add(resolvedUrl);
    diagnostics.accepted += 1;
    results.push({
      handle,
      locator: postLocator,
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
): Promise<{ liked: boolean; alreadyLiked: boolean; evalError?: string }> {
  await article.scrollIntoViewIfNeeded().catch(() => undefined);
  await sleep(randomInt(450, 950));

  const preferredLabels =
    language === "id" ? ["suka", "like"] : ["like", "suka"];

  // Check if already liked via accessible state (supporting ID & EN + compact icon bar, ignoring nested comments)
  let alreadyLiked = false;
  try {
    alreadyLiked = await article.evaluate(CHECK_ALREADY_LIKED_EVAL_FN, [
      ...ALREADY_LIKED_EXACT_LABELS,
    ]);
  } catch (err) {
    const evalError = formatEvaluateError(err);
    console.error(
      `[fb-worker] performLikeOnArticle alreadyLiked evaluate error: ${evalError}`
    );
    return { liked: false, alreadyLiked: false, evalError };
  }

  if (alreadyLiked) {
    return { liked: false, alreadyLiked: true };
  }

  let btnJsHandle = null;
  try {
    btnJsHandle = await article.evaluateHandle(FIND_LIKE_BUTTON_EVAL_FN, {
      labels: preferredLabels,
      alreadyLikedLabels: [...ALREADY_LIKED_EXACT_LABELS],
    });
  } catch (err) {
    const evalError = formatEvaluateError(err);
    console.error(
      `[fb-worker] performLikeOnArticle findLikeButton evaluateHandle error: ${evalError}`
    );
    return { liked: false, alreadyLiked: false, evalError };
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

const PRIORITY_COMMENT_TEXTBOX_SELECTOR = [
  'div[role="textbox"][contenteditable="true"][aria-label*="Tulis komentar" i]',
  'div[role="textbox"][contenteditable="true"][aria-label*="Komentari" i]',
  'div[role="textbox"][contenteditable="true"][aria-label*="Write a comment" i]',
  'div[role="textbox"][contenteditable="true"][aria-label*="Comment as" i]',
].join(", ");

const GENERIC_COMMENT_TEXTBOX_SELECTOR =
  'div[role="textbox"][contenteditable="true"]';

const NON_COMMENT_TRIGGER_RE =
  /\b(balas|reply|sembunyikan|hide|hapus|delete|edit|sunting|laporkan|report|lihat\s+komentar|view\s+comments?|semua\s+komentar|all\s+comments?|paling\s+relevan|most\s+relevant|terbaru|newest)\b/i;

const COMMENT_COUNT_ONLY_RE = /^\d[\d.,\s]*\s*(komentar|comments?)$/i;

async function findFirstVisibleLocator(
  locator: Locator,
  maxScan = 10
): Promise<Locator | null> {
  try {
    const count = Math.min(await locator.count(), maxScan);
    for (let i = 0; i < count; i++) {
      try {
        const cand = locator.nth(i);
        if (await cand.isVisible()) {
          return cand;
        }
      } catch {
        // per-item safe guard
      }
    }
  } catch {
    // ignore
  }
  return null;
}

async function findVisibleCommentTextbox(
  root: Locator,
  options?: { priorityOnly?: boolean }
): Promise<Locator | null> {
  const priority = await findFirstVisibleLocator(
    root.locator(PRIORITY_COMMENT_TEXTBOX_SELECTOR),
    10
  );
  if (priority) return priority;
  if (options?.priorityOnly) return null;

  return findFirstVisibleLocator(
    root.locator(GENERIC_COMMENT_TEXTBOX_SELECTOR),
    10
  );
}

async function findCommentTriggerButton(
  postLocator: Locator,
  language: AccountLanguage
): Promise<Locator | null> {
  // 1. Modern Facebook action bar data attribute
  try {
    const roleAttrLoc = postLocator.locator(
      '[data-ad-rendering-role="comment_button"]'
    );
    const count = Math.min(await roleAttrLoc.count(), 6);
    for (let i = 0; i < count; i++) {
      try {
        const cand = roleAttrLoc.nth(i);
        if (await isLocatorInCommentArea(cand)) continue;
        if (await cand.isVisible()) return cand;
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }

  // 2. Aria-label match ordered by account language
  const commentTriggerLabels =
    language === "id"
      ? [
          "Beri komentar",
          "Komentari",
          "Komentar",
          "Tulis komentar",
          "Leave a comment",
          "Comment",
          "Write a comment",
        ]
      : [
          "Leave a comment",
          "Comment",
          "Write a comment",
          "Beri komentar",
          "Komentari",
          "Komentar",
          "Tulis komentar",
        ];

  for (const label of commentTriggerLabels) {
    try {
      const triggerLoc = postLocator.locator(
        `[role="button"][aria-label*="${label}" i], button[aria-label*="${label}" i]`
      );
      const count = Math.min(await triggerLoc.count(), 8);
      for (let i = 0; i < count; i++) {
        try {
          const cand = triggerLoc.nth(i);
          if (await isLocatorInCommentArea(cand)) continue;
          if (!(await cand.isVisible())) continue;
          const aria = normalizeSpaces(
            (await cand.getAttribute("aria-label", { timeout: 400 })) || ""
          );
          if (
            NON_COMMENT_TRIGGER_RE.test(aria) ||
            COMMENT_COUNT_ONLY_RE.test(aria)
          ) {
            continue;
          }
          return cand;
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
  }

  // 3. Fallback: exact visible text "Komentar" / "Comment" on action bar button
  try {
    const textBtnLoc = postLocator
      .locator('[role="button"], button')
      .filter({ hasText: /^\s*(komentar|comment)\s*$/i });
    const count = Math.min(await textBtnLoc.count(), 6);
    for (let i = 0; i < count; i++) {
      try {
        const cand = textBtnLoc.nth(i);
        if (await isLocatorInCommentArea(cand)) continue;
        if (await cand.isVisible()) return cand;
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }

  return null;
}

/**
 * Focuses comment box (`div[role="textbox"][contenteditable="true"]`), types
 * character-by-character at 60-180ms per char, and presses Enter.
 * Searches inside `postLocator` first; if not visible yet, clicks the Comment
 * button, waits ~1-2s, and searches both `postLocator` and the active modal
 * `page.locator('div[role="dialog"]').last()`.
 */
export async function performHumanCommentOnArticle(
  page: Page,
  postLocator: Locator,
  commentText: string,
  language: AccountLanguage
): Promise<CommentActionResult> {
  let editor = await findVisibleCommentTextbox(postLocator);
  let usedDialog = false;
  let openedNewDialog = false;

  if (!editor) {
    const trigger = await findCommentTriggerButton(postLocator, language);
    if (!trigger) {
      return {
        commented: false,
        usedDialog: false,
        failureReason: "comment_button_not_found",
        detail: "Tombol Komentar / Comment tidak ditemukan pada postingan ini.",
      };
    }

    const dialogCountBefore = await page
      .locator('div[role="dialog"]')
      .count()
      .catch(() => 0);

    try {
      await trigger.scrollIntoViewIfNeeded({ timeout: 2500 }).catch(() => undefined);
      await sleep(randomInt(250, 550));
      await trigger.click({ delay: randomInt(50, 120), timeout: 4000 });
    } catch (err) {
      return {
        commented: false,
        usedDialog: false,
        failureReason: "interaction_error",
        detail: `Gagal klik tombol Komentar: ${formatEvaluateError(err)}`,
      };
    }

    // Wait ~1-2 seconds for inline composer or modal dialog to render
    await sleep(randomInt(1100, 1900));

    const dialogCountAfter = await page
      .locator('div[role="dialog"]')
      .count()
      .catch(() => 0);
    openedNewDialog = dialogCountAfter > dialogCountBefore;

    const activeDialog = page.locator('div[role="dialog"]').last();
    const hasVisibleDialog =
      dialogCountAfter > 0 &&
      (await activeDialog.isVisible().catch(() => false));

    // Re-check in BOTH places: active modal dialog AND inside postLocator,
    // prioritizing explicit comment aria-labels before generic visible textbox.
    if (hasVisibleDialog) {
      const dialogPriorityEditor = await findVisibleCommentTextbox(activeDialog, {
        priorityOnly: true,
      });
      if (dialogPriorityEditor) {
        editor = dialogPriorityEditor;
        usedDialog = true;
      }
    }

    if (!editor) {
      const postPriorityEditor = await findVisibleCommentTextbox(postLocator, {
        priorityOnly: true,
      });
      if (postPriorityEditor) {
        editor = postPriorityEditor;
        usedDialog = false;
      }
    }

    if (!editor) {
      const postFallbackEditor = await findVisibleCommentTextbox(postLocator);
      if (postFallbackEditor) {
        editor = postFallbackEditor;
        usedDialog = false;
      }
    }

    if (!editor && hasVisibleDialog) {
      const dialogFallbackEditor = await findVisibleCommentTextbox(activeDialog);
      if (dialogFallbackEditor) {
        editor = dialogFallbackEditor;
        usedDialog = true;
      }
    }

    if (!editor) {
      if (openedNewDialog) {
        await page.keyboard.press("Escape").catch(() => undefined);
        await sleep(randomInt(500, 900));
      }
      return {
        commented: false,
        usedDialog: false,
        failureReason: "textbox_not_found_after_click",
        detail:
          "Tombol Komentar berhasil diklik, tetapi kotak komentar (textbox) tidak muncul di postingan maupun modal dialog.",
      };
    }
  }

  try {
    await editor.scrollIntoViewIfNeeded({ timeout: 2500 }).catch(() => undefined);
    await sleep(randomInt(300, 650));
    await editor.click({ delay: randomInt(60, 130), timeout: 4000 });
    await sleep(randomInt(400, 800));

    // Type character-by-character with 60–180ms random human cadence
    for (const char of commentText) {
      await page.keyboard.type(char);
      await sleep(randomInt(60, 180));
    }

    await sleep(randomInt(500, 1100));
    await page.keyboard.press("Enter");
    await sleep(randomInt(1800, 3000));
  } catch (err) {
    if (usedDialog || openedNewDialog) {
      await page.keyboard.press("Escape").catch(() => undefined);
      await sleep(randomInt(500, 900));
    }
    return {
      commented: false,
      usedDialog,
      failureReason: "interaction_error",
      detail: `Gagal mengetik/mengirim komentar: ${formatEvaluateError(err)}`,
    };
  }

  // If comment was submitted via modal dialog, close it cleanly before continuing
  if (usedDialog || openedNewDialog) {
    await page.keyboard.press("Escape").catch(() => undefined);
    await sleep(randomInt(650, 1150));
  }

  return { commented: true, usedDialog };
}

export interface ScrapedFacebookCandidate {
  source: string;
  text: string;
  engagementHint: string | null;
}

export interface ScrapeFacebookPageResult {
  candidates: ScrapedFacebookCandidate[];
  checkpointDetected: boolean;
  checkpointReason?: string;
}

function buildScrapeTextCandidatesScript(maxItems: number): string {
  return (
    "(function(maxItems) {" +
    String.raw`
      var results = [];
      var seen = {};
      var main = document.querySelector('[role="main"]') || document.body;
      if (!main) return results;

      var blocks = Array.prototype.slice.call(
        main.querySelectorAll('div[role="article"], div[role="feed"] > div')
      );

      var sponsorRe = /\b(bersponsor|sponsored|iklan|paid partnership)\b/i;
      var engagementRe = /(\d+[.,]?\d*\s*(?:rb|k|m|jt)?\s*(?:komentar|comments?|dibagikan|shares?|suka|likes?|reaksi|reactions?))/gi;

      for (var i = 0; i < blocks.length && results.length < maxItems; i++) {
        var el = blocks[i];
        if (!el || !el.innerText) continue;

        // Skip nested comment articles
        var label = (el.getAttribute("aria-label") || "").toLowerCase();
        if (label.indexOf("komentar") !== -1 || label.indexOf("comment") !== -1 || label.indexOf("balasan") !== -1 || label.indexOf("reply") !== -1) {
          continue;
        }

        var raw = (el.innerText || "").replace(/\u00a0/g, " ").trim();
        if (!raw || raw.length < 30) continue;
        if (sponsorRe.test(raw.slice(0, 180))) continue;

        var lines = raw
          .split(/\r?\n/)
          .map(function(s) { return s.replace(/\s+/g, " ").trim(); })
          .filter(function(s) {
            if (s.length < 4) return false;
            var low = s.toLowerCase();
            if (low === "suka" || low === "like" || low === "komentari" || low === "comment" || low === "bagikan" || low === "share" || low === "lihat selengkapnya" || low === "see more" || low === "kirim" || low === "send" || low === "semua tanggapan:" || low === "all reactions:") {
              return false;
            }
            return true;
          });

        if (lines.length === 0) continue;

        var bodyLines = [];
        for (var j = 0; j < lines.length; j++) {
          var ln = lines[j];
          if (/^\d+\s*(menit|jam|hari|mnt|j|h|m|d|hr|hrs|min|mins|w|mg)$/i.test(ln)) continue;
          bodyLines.push(ln);
          if (bodyLines.join(" ").length >= 420) break;
        }

        var cleanedText = bodyLines.join(" ").replace(/\s+/g, " ").trim().slice(0, 460);
        if (cleanedText.length < 28) continue;

        var dedupeKey = cleanedText.toLowerCase().slice(0, 90);
        if (seen[dedupeKey]) continue;
        seen[dedupeKey] = true;

        var matches = raw.match(engagementRe);
        var engagementHint = null;
        if (matches && matches.length > 0) {
          var uniq = [];
          for (var m = 0; m < matches.length && uniq.length < 3; m++) {
            var token = matches[m].replace(/\s+/g, " ").trim();
            if (uniq.indexOf(token) === -1) uniq.push(token);
          }
          engagementHint = uniq.join(", ");
        }

        results.push({
          text: cleanedText,
          engagementHint: engagementHint
        });
      }

      return results;
    ` +
    "})(" +
    JSON.stringify(maxItems) +
    ")"
  );
}

/**
 * Navigates to a Facebook Search Posts page or local Facebook Group URL
 * using an authenticated Playwright page, scrolls gently, and extracts
 * recent post texts plus optional engagement signals.
 */
export async function scrapeFacebookSearchOrGroupPosts(
  page: Page,
  targetUrl: string,
  sourceLabel: string,
  maxItems = 10
): Promise<ScrapeFacebookPageResult> {
  await page.goto(targetUrl, {
    waitUntil: "domcontentloaded",
    timeout: 45_000,
  });

  try {
    await page
      .locator('[role="main"]')
      .first()
      .waitFor({ state: "attached", timeout: 10_000 });
  } catch {
    // Continue to checkpoint check even if [role="main"] did not attach
  }

  await sleep(randomInt(2500, 4200));

  const cpCheck = await detectCheckpointOrRestriction(page);
  if (cpCheck.detected) {
    return {
      candidates: [],
      checkpointDetected: true,
      checkpointReason:
        cpCheck.reason || "Checkpoint/login terdeteksi saat scraping konten lokal.",
    };
  }

  // Gentle scroll to load 10–15 fresh posts
  for (let i = 0; i < 3; i++) {
    await scrollFeedNaturally(page);
  }

  const rawItems = (await page.evaluate(
    buildScrapeTextCandidatesScript(maxItems)
  )) as Array<{ text: string; engagementHint: string | null }>;

  const candidates: ScrapedFacebookCandidate[] = Array.isArray(rawItems)
    ? rawItems
        .filter((item) => item && typeof item.text === "string" && item.text.trim().length > 0)
        .map((item) => ({
          source: sourceLabel,
          text: item.text.trim(),
          engagementHint: item.engagementHint ?? null,
        }))
    : [];

  return {
    candidates,
    checkpointDetected: false,
  };
}

export interface PublishPhotoPostResult {
  ok: boolean;
  checkpointDetected?: boolean;
  reason?: string;
}

function buildFindComposerTriggerScript(): string {
  return (
    "(function() {" +
    String.raw`
      var main = document.querySelector('[role="main"]') || document.body;
      if (!main) return false;
      var phrases = [
        "apa yang anda pikirkan",
        "apa yang sedang anda pikirkan",
        "what's on your mind",
        "what’s on your mind",
        "buat postingan",
        "create a post"
      ];
      var nodes = main.querySelectorAll('[role="button"], button, span');
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        var txt = ((el.textContent || "") + " " + (el.getAttribute("aria-label") || ""))
          .replace(/\s+/g, " ")
          .trim()
          .toLowerCase();
        if (!txt || txt.length > 140) continue;
        for (var j = 0; j < phrases.length; j++) {
          if (txt.indexOf(phrases[j]) !== -1) {
            var clickable = el.closest('[role="button"], button') || el;
            var rect = clickable.getBoundingClientRect();
            if (rect.width >= 40 && rect.height >= 20) {
              clickable.setAttribute("data-fesnuk-composer-trigger", "1");
              return true;
            }
          }
        }
      }
      return false;
    ` +
    "})()"
  );
}

function buildFindPhotoTabButtonScript(): string {
  return (
    "(function() {" +
    String.raw`
      var dialogs = document.querySelectorAll('div[role="dialog"]');
      if (!dialogs.length) return false;
      var dialog = dialogs[dialogs.length - 1];
      var phrases = ["foto/video", "photo/video", "foto", "photo"];
      var buttons = dialog.querySelectorAll('[role="button"], button');
      for (var i = 0; i < buttons.length; i++) {
        var btn = buttons[i];
        var label = ((btn.getAttribute("aria-label") || "") + " " + (btn.textContent || ""))
          .replace(/\s+/g, " ")
          .trim()
          .toLowerCase();
        if (!label) continue;
        for (var j = 0; j < phrases.length; j++) {
          if (label === phrases[j] || label.indexOf(phrases[j]) !== -1) {
            btn.setAttribute("data-fesnuk-photo-btn", "1");
            return true;
          }
        }
      }
      return false;
    ` +
    "})()"
  );
}

function buildCheckPreviewReadyScript(): string {
  return (
    "(function() {" +
    String.raw`
      var dialogs = document.querySelectorAll('div[role="dialog"]');
      if (!dialogs.length) return false;
      var dialog = dialogs[dialogs.length - 1];
      var imgs = dialog.querySelectorAll('img');
      for (var i = 0; i < imgs.length; i++) {
        var img = imgs[i];
        var src = img.getAttribute("src") || "";
        var rect = img.getBoundingClientRect();
        if (
          rect.width >= 80 &&
          rect.height >= 80 &&
          (src.indexOf("blob:") === 0 || src.indexOf("data:image") === 0 || src.indexOf("scontent") !== -1)
        ) {
          return true;
        }
      }
      var controls = dialog.querySelectorAll('[aria-label]');
      for (var k = 0; k < controls.length; k++) {
        var lbl = (controls[k].getAttribute("aria-label") || "").toLowerCase();
        if (
          lbl.indexOf("hapus foto") !== -1 ||
          lbl.indexOf("remove photo") !== -1 ||
          lbl.indexOf("edit semua") !== -1 ||
          lbl.indexOf("edit all") !== -1 ||
          lbl.indexOf("tambahkan foto") !== -1 ||
          lbl.indexOf("add photos") !== -1
        ) {
          return true;
        }
      }
      return false;
    ` +
    "})()"
  );
}

function buildFindSubmitPostButtonScript(): string {
  return (
    "(function() {" +
    String.raw`
      var dialogs = document.querySelectorAll('div[role="dialog"]');
      if (!dialogs.length) return { found: false, disabled: false };
      var dialog = dialogs[dialogs.length - 1];
      var buttons = dialog.querySelectorAll('[role="button"], button');
      for (var i = buttons.length - 1; i >= 0; i--) {
        var btn = buttons[i];
        var aria = (btn.getAttribute("aria-label") || "").trim().toLowerCase();
        var text = (btn.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
        var isMatch =
          aria === "posting" ||
          aria === "post" ||
          aria === "kirim" ||
          text === "posting" ||
          text === "post";
        if (!isMatch) continue;
        var rect = btn.getBoundingClientRect();
        if (rect.width < 30 || rect.height < 20) continue;
        var disabled =
          btn.getAttribute("aria-disabled") === "true" ||
          Boolean(btn.disabled);
        if (!disabled) {
          btn.setAttribute("data-fesnuk-submit-post", "1");
        }
        return { found: true, disabled: disabled };
      }
      return { found: false, disabled: false };
    ` +
    "})()"
  );
}

/**
 * Publishes a single photo + caption post directly on Facebook Home.
 * Supports both Indonesian ("Apa yang Anda pikirkan" / "Posting")
 * and English ("What's on your mind" / "Post") Facebook UIs.
 */
export async function publishFacebookPhotoPost(
  page: Page,
  params: {
    imagePath: string;
    caption: string;
    language: AccountLanguage;
  }
): Promise<PublishPhotoPostResult> {
  await page.goto("https://www.facebook.com/", {
    waitUntil: "domcontentloaded",
    timeout: 45_000,
  });

  try {
    await page
      .locator('[role="main"]')
      .first()
      .waitFor({ state: "attached", timeout: 12_000 });
  } catch {
    // Continue to checkpoint detector
  }

  await sleep(randomInt(2500, 4000));

  const cpInitial = await detectCheckpointOrRestriction(page);
  if (cpInitial.detected) {
    return {
      ok: false,
      checkpointDetected: true,
      reason:
        cpInitial.reason ||
        "Checkpoint/login terdeteksi saat membuka beranda sebelum posting.",
    };
  }

  // 1. Click status composer box
  const triggerFound = (await page.evaluate(
    buildFindComposerTriggerScript()
  )) as boolean;
  if (!triggerFound) {
    return {
      ok: false,
      reason:
        'Kotak pembuat status ("Apa yang Anda pikirkan" / "What\'s on your mind") tidak ditemukan di beranda.',
    };
  }

  const triggerEl = page.locator('[data-fesnuk-composer-trigger="1"]').first();
  await triggerEl.scrollIntoViewIfNeeded().catch(() => undefined);
  await sleep(randomInt(300, 650));
  await triggerEl.click({ delay: randomInt(60, 140) });

  try {
    await page
      .locator('div[role="dialog"]')
      .last()
      .waitFor({ state: "visible", timeout: 12_000 });
  } catch {
    return {
      ok: false,
      reason: "Modal pembuat postingan Facebook tidak terbuka setelah diklik.",
    };
  }

  await sleep(randomInt(1000, 1800));

  // 2. Upload 1 image file via input[type="file"]
  const dialogLocator = page.locator('div[role="dialog"]').last();
  let fileInput = dialogLocator.locator('input[type="file"][accept*="image"]').first();
  if ((await fileInput.count()) === 0) {
    fileInput = dialogLocator.locator('input[type="file"]').first();
  }

  if ((await fileInput.count()) === 0) {
    const clickedPhotoTab = (await page.evaluate(
      buildFindPhotoTabButtonScript()
    )) as boolean;
    if (clickedPhotoTab) {
      await page
        .locator('[data-fesnuk-photo-btn="1"]')
        .first()
        .click({ delay: randomInt(50, 120) })
        .catch(() => undefined);
      await sleep(randomInt(1000, 1800));
    }

    fileInput = dialogLocator.locator('input[type="file"][accept*="image"]').first();
    if ((await fileInput.count()) === 0) {
      fileInput = dialogLocator.locator('input[type="file"]').first();
    }
    if ((await fileInput.count()) === 0) {
      fileInput = page.locator('input[type="file"][accept*="image"]').last();
    }
  }

  if ((await fileInput.count()) === 0) {
    return {
      ok: false,
      reason: 'Elemen unggah foto (input[type="file"]) tidak ditemukan di modal posting.',
    };
  }

  await fileInput.setInputFiles(params.imagePath);

  // Wait for image preview to appear inside the composer dialog
  const previewDeadline = Date.now() + 25_000;
  let previewReady = false;
  while (Date.now() < previewDeadline) {
    previewReady = Boolean(
      await page.evaluate(buildCheckPreviewReadyScript()).catch(() => false)
    );
    if (previewReady) break;
    await sleep(600);
  }

  if (!previewReady) {
    return {
      ok: false,
      reason: "Pratinjau foto tidak kunjung muncul di modal pembuat postingan (timeout 25 detik).",
    };
  }

  await sleep(randomInt(1400, 2400));

  // 3. Type caption naturally into div[role="textbox"][contenteditable="true"]
  let textbox = dialogLocator
    .locator('div[role="textbox"][contenteditable="true"]')
    .first();
  if ((await textbox.count()) === 0) {
    textbox = dialogLocator.locator('div[contenteditable="true"]').first();
  }

  if ((await textbox.count()) === 0) {
    return {
      ok: false,
      reason: 'Kolom caption (div[role="textbox"][contenteditable="true"]) tidak ditemukan di modal posting.',
    };
  }

  await textbox.click({ delay: randomInt(50, 120) });
  await sleep(randomInt(450, 850));

  const lines = params.caption.split(/\r?\n/);
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    for (const char of line) {
      await page.keyboard.type(char);
      await sleep(randomInt(45, 125));
    }
    if (lineIdx < lines.length - 1) {
      await page.keyboard.press("Shift+Enter");
      await sleep(randomInt(150, 350));
    }
  }

  await sleep(randomInt(1200, 2200));

  const cpPreSubmit = await detectCheckpointOrRestriction(page);
  if (cpPreSubmit.detected) {
    return {
      ok: false,
      checkpointDetected: true,
      reason:
        cpPreSubmit.reason ||
        "Checkpoint terdeteksi sebelum menekan tombol Posting.",
    };
  }

  // 4. Click Posting / Post button
  const submitWaitDeadline = Date.now() + 10_000;
  let submitReady = false;
  while (Date.now() < submitWaitDeadline) {
    const btnState = (await page.evaluate(
      buildFindSubmitPostButtonScript()
    )) as { found: boolean; disabled: boolean };
    if (btnState.found && !btnState.disabled) {
      submitReady = true;
      break;
    }
    await sleep(500);
  }

  if (!submitReady) {
    return {
      ok: false,
      reason: 'Tombol "Posting" / "Post" tidak ditemukan atau masih nonaktif.',
    };
  }

  await page
    .locator('[data-fesnuk-submit-post="1"]')
    .first()
    .click({ delay: randomInt(60, 140) });

  // 5. Wait for modal dialog to close
  const closeDeadline = Date.now() + 35_000;
  while (Date.now() < closeDeadline) {
    await sleep(700);
    const dialogVisible = await page
      .locator('div[role="dialog"]')
      .first()
      .isVisible()
      .catch(() => false);
    if (!dialogVisible) {
      await sleep(randomInt(1200, 2200));
      return { ok: true };
    }

    const cpDuringPost = await detectCheckpointOrRestriction(page);
    if (cpDuringPost.detected) {
      return {
        ok: false,
        checkpointDetected: true,
        reason:
          cpDuringPost.reason ||
          "Checkpoint/pembatasan terdeteksi saat proses mengunggah postingan.",
      };
    }
  }

  return {
    ok: false,
    reason: "Modal pembuat postingan tidak menutup setelah menekan tombol Posting (timeout 35 detik).",
  };
}

export interface ScrapedProfilePost {
  postUrl: string;
  caption: string;
  ageLabel: string | null;
}

export interface ScrapeOwnProfilePostsResult {
  posts: ScrapedProfilePost[];
  profileName: string | null;
  checkpointDetected: boolean;
  checkpointReason?: string;
}

function normalizeMatchText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function doesCaptionMatchPostText(caption: string, postText: string): boolean {
  const normCaption = normalizeMatchText(caption);
  const normPost = normalizeMatchText(postText);
  if (!normCaption || !normPost) return false;

  const probe = normCaption.slice(0, 36).trim();
  if (probe.length >= 12 && normPost.includes(probe)) {
    return true;
  }

  const captionWords = normCaption
    .split(" ")
    .filter((w) => w.length >= 3);
  if (captionWords.length === 0) return false;

  const postWordSet = new Set(normPost.split(" "));
  let matched = 0;
  for (const w of captionWords) {
    if (postWordSet.has(w)) matched += 1;
  }

  const ratio = matched / captionWords.length;
  return matched >= 3 && ratio >= 0.45;
}

function isFreshTimestampLabel(label: string | null | undefined): boolean {
  if (!label) return false;
  const clean = label.trim().toLowerCase();
  if (!clean) return false;
  return /^(?:just\s+now|baru\s+saja|[1-5]\s*(?:s|sec|secs|dtk|detik|m|min|mins|mnt|menit)(?:\s+(?:ago|yang\s+lalu))?)$/.test(
    clean
  );
}

/**
 * Scrapes recent posts from the logged-in user's own Facebook profile (/me)
 * using Playwright Locators (no elementHandle) with resilient DOM error handling.
 */
export async function scrapeRecentOwnProfilePosts(
  page: Page,
  options?: {
    maxPosts?: number;
    navigateToProfile?: boolean;
  }
): Promise<ScrapeOwnProfilePostsResult> {
  const maxPosts = Math.max(1, Math.min(10, options?.maxPosts ?? 5));
  const shouldNavigate = options?.navigateToProfile !== false;

  if (shouldNavigate) {
    await page.goto("https://www.facebook.com/me", {
      waitUntil: "domcontentloaded",
      timeout: 45_000,
    });
    try {
      await page
        .locator('[role="main"]')
        .first()
        .waitFor({ state: "attached", timeout: 12_000 });
    } catch {
      // Proceed to checkpoint detector
    }
    await sleep(randomInt(2200, 3400));
  }

  const cpCheck = await detectCheckpointOrRestriction(page);
  if (cpCheck.detected) {
    return {
      posts: [],
      profileName: null,
      checkpointDetected: true,
      checkpointReason:
        cpCheck.reason || "Checkpoint terdeteksi saat membuka profil akun sendiri.",
    };
  }

  let profileName: string | null = null;
  try {
    const headings = await page
      .locator('[role="main"] h1')
      .allInnerTexts()
      .catch(() => [] as string[]);
    for (const rawHeading of headings) {
      const clean = rawHeading.replace(/\s+/g, " ").trim();
      if (
        clean.length >= 2 &&
        clean.length <= 90 &&
        !/^(notifications?|notifikasi|beranda|home|feed|kabar beranda)$/i.test(
          clean
        )
      ) {
        profileName = clean;
        break;
      }
    }
  } catch {
    profileName = null;
  }

  const posts: ScrapedProfilePost[] = [];
  const seenUrls = new Set<string>();

  const collectVisiblePosts = async (): Promise<void> => {
    const articleLocator = page.locator(
      '[role="main"] div[role="article"], [role="main"] [aria-posinset]'
    );
    const totalCount = await articleLocator.count().catch(() => 0);
    const inspectLimit = Math.min(totalCount, 24);

    for (let i = 0; i < inspectLimit && posts.length < maxPosts; i++) {
      const candidate = articleLocator.nth(i);
      try {
        const ariaLabel =
          (await candidate.getAttribute("aria-label").catch(() => null)) || "";
        if (
          /^(?:comment|komentar|reply|balasan)\b/i.test(ariaLabel.trim())
        ) {
          continue;
        }

        const isNestedComment = await candidate
          .evaluate((el) => {
            const parentArticle = el.parentElement?.closest(
              'div[role="article"], [aria-posinset]'
            );
            return Boolean(parentArticle);
          })
          .catch(() => false);
        if (isNestedComment) continue;

        const linksData = await candidate
          .locator("a[href]")
          .evaluateAll((anchors) =>
            anchors.map((a) => ({
              href: a.getAttribute("href") || "",
              text: (a.textContent || "").replace(/\s+/g, " ").trim(),
              aria: (a.getAttribute("aria-label") || "")
                .replace(/\s+/g, " ")
                .trim(),
            }))
          )
          .catch(() => [] as Array<{ href: string; text: string; aria: string }>);

        const hrefs = linksData.map((l) => l.href).filter(Boolean);
        const postUrl = pickBestFacebookPostUrl(hrefs);
        if (!postUrl || seenUrls.has(postUrl)) continue;

        let ageLabel: string | null = null;
        for (const item of linksData) {
          const cleanedHref = cleanFacebookPostUrl(item.href);
          if (!cleanedHref) continue;
          const labelCandidate = item.text || item.aria;
          if (labelCandidate && labelCandidate.length <= 40) {
            ageLabel = labelCandidate;
            break;
          }
        }

        let caption = "";
        const messageTexts = await candidate
          .locator(
            '[data-ad-rendering-role="story_message"], [data-ad-preview="message"]'
          )
          .allInnerTexts()
          .catch(() => [] as string[]);
        if (messageTexts.length > 0) {
          caption = messageTexts.join("\n").replace(/\s+/g, " ").trim();
        }
        if (!caption) {
          const fallbackText = await candidate
            .innerText({ timeout: 2500 })
            .catch(() => "");
          caption = fallbackText.replace(/\s+/g, " ").trim().slice(0, 600);
        }

        seenUrls.add(postUrl);
        posts.push({
          postUrl,
          caption: caption.slice(0, 800),
          ageLabel,
        });
      } catch {
        // Ignore transient detached/stale DOM nodes
      }
    }
  };

  await collectVisiblePosts();

  for (let round = 0; round < 2 && posts.length < maxPosts; round++) {
    await scrollFeedNaturally(page);
    await sleep(randomInt(900, 1500));
    await collectVisiblePosts();
  }

  return {
    posts,
    profileName,
    checkpointDetected: false,
  };
}

/**
 * Best-effort permalink extractor right after publishing a post.
 * Never throws; returns null if permalink cannot be reliably located.
 */
export async function resolveLatestPublishedPostUrl(
  page: Page,
  caption: string
): Promise<string | null> {
  try {
    const directUrl = cleanFacebookPostUrl(page.url());
    if (directUrl) {
      return directUrl;
    }

    // 1. Quick scan on the current page (Home feed top post) without navigating away
    const currentPageScan = await scrapeRecentOwnProfilePosts(page, {
      maxPosts: 3,
      navigateToProfile: false,
    }).catch(() => null);

    if (currentPageScan && !currentPageScan.checkpointDetected) {
      for (const post of currentPageScan.posts) {
        if (doesCaptionMatchPostText(caption, post.caption)) {
          return post.postUrl;
        }
      }
    }

    // 2. Navigate to own profile (/me) and inspect the top 5 latest posts
    const profileScan = await scrapeRecentOwnProfilePosts(page, {
      maxPosts: 5,
      navigateToProfile: true,
    });
    if (profileScan.checkpointDetected || profileScan.posts.length === 0) {
      return null;
    }

    for (const post of profileScan.posts) {
      if (doesCaptionMatchPostText(caption, post.caption)) {
        return post.postUrl;
      }
    }

    // 3. Fallback: if the very newest post on /me was posted moments ago, use its permalink
    const newest = profileScan.posts[0];
    if (newest && isFreshTimestampLabel(newest.ageLabel)) {
      return newest.postUrl;
    }

    return null;
  } catch {
    return null;
  }
}
