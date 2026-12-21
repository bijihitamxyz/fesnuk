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
  prefix: "checkpoint" | "error" | "debug-empty-feed" | "autopost-error"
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
        if (isSponsoredCard(card)) {
          diagnostics.rejectedSponsored += 1;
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
          if (isSponsoredCard(el)) {
            diagnostics.rejectedSponsored += 1;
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
