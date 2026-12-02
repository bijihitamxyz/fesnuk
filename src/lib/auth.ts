import { cookies } from "next/headers";
import type { NextRequest } from "next/server";

export const SESSION_COOKIE_NAME = "fb_dashboard_session";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

const encoder = new TextEncoder();

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function timingSafeEqualString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function getDashboardPassword(): string {
  const pwd = process.env.DASHBOARD_PASSWORD?.trim();
  if (!pwd) {
    throw new Error(
      "DASHBOARD_PASSWORD belum diatur di file .env. Silakan isi terlebih dahulu."
    );
  }
  return pwd;
}

async function getSigningSecretKey(): Promise<CryptoKey> {
  const pwd = getDashboardPassword();
  const encKey = process.env.ENCRYPTION_KEY?.trim() || "fallback-signing-salt";
  const keyMaterial = encoder.encode(`fesnuk-session-v1:${pwd}:${encKey}`);
  return globalThis.crypto.subtle.importKey(
    "raw",
    keyMaterial,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
}

async function signPayload(payload: string): Promise<string> {
  const key = await getSigningSecretKey();
  const sig = await globalThis.crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(payload)
  );
  return toHex(sig);
}

export async function verifyPasswordInput(input: string): Promise<boolean> {
  const expected = getDashboardPassword();
  const [inputDigest, expectedDigest] = await Promise.all([
    globalThis.crypto.subtle.digest("SHA-256", encoder.encode(input)),
    globalThis.crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  return timingSafeEqualString(toHex(inputDigest), toHex(expectedDigest));
}

export async function createSessionToken(): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const nonce = toHex(
    globalThis.crypto.getRandomValues(new Uint8Array(12)).buffer
  );
  const payload = `${exp}.${nonce}`;
  const signature = await signPayload(payload);
  return `${payload}.${signature}`;
}

export async function verifySessionToken(
  token: string | undefined | null
): Promise<boolean> {
  if (!token) return false;
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return false;

    const [expStr, nonce, providedSig] = parts;
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) {
      return false;
    }
    if (!nonce || !/^[0-9a-f]{64}$/.test(providedSig)) {
      return false;
    }

    const expectedSig = await signPayload(`${expStr}.${nonce}`);
    return timingSafeEqualString(providedSig, expectedSig);
  } catch {
    return false;
  }
}

export async function isServerAuthenticated(): Promise<boolean> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  return verifySessionToken(token);
}

export async function isRequestAuthenticated(
  req: NextRequest
): Promise<boolean> {
  const token = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  return verifySessionToken(token);
}

export function shouldUseSecureCookie(req: NextRequest): boolean {
  if (process.env.COOKIE_SECURE === "true") return true;
  if (process.env.COOKIE_SECURE === "false") return false;
  const forwardedProto = req.headers.get("x-forwarded-proto");
  if (forwardedProto) {
    return forwardedProto.split(",")[0].trim() === "https";
  }
  return req.nextUrl.protocol === "https:";
}
