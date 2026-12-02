import crypto from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const PAYLOAD_PREFIX = "v1";

/**
 * Parses ENCRYPTION_KEY from environment into an exact 32-byte Buffer.
 * Accepts:
 * - 64-character hex string (32 bytes)
 * - 32-byte base64 string (44 chars ending with =)
 * - 32-byte raw UTF-8 string
 */
export function getEncryptionKeyBuffer(): Buffer {
  const raw = process.env.ENCRYPTION_KEY?.trim();
  if (!raw) {
    throw new Error(
      "ENCRYPTION_KEY belum diatur di file .env. Gunakan kunci 32-byte (contoh: hasil `openssl rand -hex 32`)."
    );
  }

  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, "hex");
  }

  const utf8Buf = Buffer.from(raw, "utf8");
  if (utf8Buf.length === 32) {
    return utf8Buf;
  }

  try {
    const b64Buf = Buffer.from(raw, "base64");
    if (b64Buf.length === 32) {
      return b64Buf;
    }
  } catch {
    // Fall through to descriptive error below
  }

  throw new Error(
    `ENCRYPTION_KEY tidak valid (terbaca ${utf8Buf.length} byte UTF-8). Wajib tepat 32 byte (32 karakter ASCII atau 64 karakter hex).`
  );
}

/**
 * Encrypts sensitive plaintext with AES-256-GCM.
 * Output format: v1:<iv_base64>:<authTag_base64>:<ciphertext_base64>
 */
export function encryptSecret(plainText: string): string {
  if (!plainText) {
    throw new Error("Data rahasia yang akan dienkripsi tidak boleh kosong.");
  }

  const key = getEncryptionKeyBuffer();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });

  const encrypted = Buffer.concat([
    cipher.update(plainText, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return [
    PAYLOAD_PREFIX,
    iv.toString("base64"),
    authTag.toString("base64"),
    encrypted.toString("base64"),
  ].join(":");
}

/**
 * Decrypts AES-256-GCM payload in memory only when needed.
 */
export function decryptSecret(encryptedPayload: string): string {
  if (!encryptedPayload) {
    throw new Error("Payload terenkripsi kosong.");
  }

  const parts = encryptedPayload.split(":");
  if (parts.length !== 4 || parts[0] !== PAYLOAD_PREFIX) {
    throw new Error("Format data terenkripsi tidak dikenali atau rusak.");
  }

  const [, ivB64, authTagB64, cipherB64] = parts;
  const key = getEncryptionKeyBuffer();
  const iv = Buffer.from(ivB64, "base64");
  const authTag = Buffer.from(authTagB64, "base64");
  const ciphertext = Buffer.from(cipherB64, "base64");

  if (iv.length !== IV_LENGTH || authTag.length !== AUTH_TAG_LENGTH) {
    throw new Error("Metadata IV atau AuthTag AES-256-GCM tidak valid.");
  }

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);

  return decrypted.toString("utf8");
}

/**
 * Returns safe boolean/masked metadata without ever exposing or returning
 * raw cookies or raw API keys to the client.
 */
export function getEncryptedFieldStatus(
  encryptedPayload: string | null | undefined
): {
  hasValue: boolean;
  maskedValue: string;
} {
  const hasValue = Boolean(
    encryptedPayload && encryptedPayload.startsWith(`${PAYLOAD_PREFIX}:`)
  );
  return {
    hasValue,
    maskedValue: hasValue ? "••••••••••••••••" : "",
  };
}
