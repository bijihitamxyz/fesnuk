export interface PlaywrightCookieInput {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: "Strict" | "Lax" | "None";
}

interface RawCookieEditorItem {
  name?: unknown;
  value?: unknown;
  domain?: unknown;
  path?: unknown;
  expirationDate?: unknown;
  expires?: unknown;
  httpOnly?: unknown;
  secure?: unknown;
  sameSite?: unknown;
}

function mapSameSite(raw: unknown): "Strict" | "Lax" | "None" | undefined {
  if (typeof raw !== "string") return undefined;
  const lower = raw.toLowerCase().trim();
  if (lower === "strict") return "Strict";
  if (lower === "lax") return "Lax";
  if (lower === "no_restriction" || lower === "none") return "None";
  // "unspecified" in Chrome/Cookie-Editor should be omitted so Chromium uses its default
  return undefined;
}

/**
 * Parses and normalizes Cookie-Editor JSON array export into Playwright-compatible cookies.
 * Validates presence of critical Facebook session cookies (`c_user` and `xs`).
 */
export function parseAndNormalizeFacebookCookies(
  rawJson: string
): PlaywrightCookieInput[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error(
      "Format JSON cookies tidak valid. Pastikan Anda menempelkan hasil ekspor JSON dari ekstensi Cookie-Editor."
    );
  }

  const list: unknown[] = Array.isArray(parsed)
    ? parsed
    : typeof parsed === "object" &&
        parsed !== null &&
        Array.isArray((parsed as { cookies?: unknown }).cookies)
      ? ((parsed as { cookies: unknown[] }).cookies)
      : [];

  if (list.length === 0) {
    throw new Error(
      "JSON cookies kosong atau bukan berupa Array objek cookie."
    );
  }

  const normalized: PlaywrightCookieInput[] = [];

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const raw = item as RawCookieEditorItem;
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    const value = typeof raw.value === "string" ? raw.value : "";
    if (!name) continue;

    const domain =
      typeof raw.domain === "string" && raw.domain.trim()
        ? raw.domain.trim()
        : ".facebook.com";
    const cookiePath =
      typeof raw.path === "string" && raw.path.trim() ? raw.path.trim() : "/";

    const sameSite = mapSameSite(raw.sameSite);
    const secure =
      sameSite === "None"
        ? true
        : typeof raw.secure === "boolean"
          ? raw.secure
          : true;

    const rawExp =
      typeof raw.expirationDate === "number"
        ? raw.expirationDate
        : typeof raw.expires === "number"
          ? raw.expires
          : undefined;

    const cookie: PlaywrightCookieInput = {
      name,
      value,
      domain,
      path: cookiePath,
      httpOnly: typeof raw.httpOnly === "boolean" ? raw.httpOnly : false,
      secure,
    };

    if (sameSite) {
      cookie.sameSite = sameSite;
    }
    if (rawExp && Number.isFinite(rawExp) && rawExp > 0) {
      cookie.expires = Math.floor(rawExp);
    }

    normalized.push(cookie);
  }

  if (normalized.length === 0) {
    throw new Error("Tidak ditemukan entri cookie valid di dalam JSON.");
  }

  const cookieNames = new Set(normalized.map((c) => c.name));
  if (!cookieNames.has("c_user") || !cookieNames.has("xs")) {
    throw new Error(
      "Cookies Facebook wajib memiliki cookie sesi `c_user` dan `xs`. Pastikan Anda sudah login ke Facebook saat mengekspor dari Cookie-Editor."
    );
  }

  return normalized;
}
