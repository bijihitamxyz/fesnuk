import crypto from "node:crypto";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type CDPSession,
  type Page,
} from "playwright";
import { eq } from "drizzle-orm";
import { appendActivityLog, getDb, getPrimaryAccount } from "@/db";
import { accounts, type AccountLanguage } from "@/db/schema";
import { parseAndNormalizeFacebookCookies } from "@/lib/cookies";
import { encryptSecret } from "@/lib/crypto";
import type { LoginSessionActionInput } from "@/lib/validators";

export const LOGIN_VIEWPORT = {
  width: 800,
  height: 650,
} as const;

const INACTIVITY_TIMEOUT_MS = 5 * 60 * 1000; // 5 menit auto-timeout
const COOKIE_POLL_INTERVAL_MS = 2_000; // Cek cookie setiap 2 detik
const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36";

export type LoginSessionStateCode =
  | "IDLE"
  | "STARTING"
  | "READY"
  | "CONNECTED"
  | "ERROR";

export interface PublicLoginSessionState {
  active: boolean;
  status: LoginSessionStateCode;
  label: string;
  url: string;
  proxyUrl: string | null;
  fbLanguage: AccountLanguage;
  error: string | null;
  expiresAt: number | null;
}

export interface LoginSessionSseMessage {
  event: "frame" | "status" | "connected" | "closed";
  data: Record<string, unknown>;
}

type SseSubscriber = (msg: LoginSessionSseMessage) => void;

interface ActiveLoginSession {
  id: string;
  browser: Browser;
  context: BrowserContext;
  page: Page;
  cdpSession: CDPSession;
  proxyUrl: string | null;
  fbLanguage: AccountLanguage;
  status: LoginSessionStateCode;
  label: string;
  error: string | null;
  currentUrl: string;
  lastFrameBase64: string | null;
  lastScreencastFrameAt: number;
  lastMouseX: number;
  lastMouseY: number;
  lastActivityAt: number;
  inactivityTimer: NodeJS.Timeout | null;
  cookieTimer: NodeJS.Timeout | null;
  isCheckingCookies: boolean;
  isClosing: boolean;
  actionChain: Promise<void>;
}

function parseProxyOption(proxyUrl?: string | null):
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

function sanitizeDisplayUrl(rawUrl: string): string {
  if (!rawUrl || rawUrl === "about:blank") return "";
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return "";
  }
}

function resolveBrowserHeadless(): boolean {
  const raw = (process.env.BROWSER_HEADLESS ?? "true").trim().toLowerCase();
  return raw === "true";
}

function resolveChromiumExecutablePath(): string | undefined {
  const customPath = process.env.CHROMIUM_EXECUTABLE_PATH?.trim();
  return customPath ? customPath : undefined;
}

class LoginSessionManager {
  private activeSession: ActiveLoginSession | null = null;
  private isStarting = false;
  private subscribers = new Set<SseSubscriber>();
  private lastTerminalStatus: {
    status: LoginSessionStateCode;
    label: string;
    error: string | null;
    at: number;
  } | null = null;

  public getPublicState(): PublicLoginSessionState {
    const session = this.activeSession;
    if (session && !session.isClosing) {
      return {
        active: true,
        status: session.status,
        label: session.label,
        url: session.currentUrl,
        proxyUrl: session.proxyUrl,
        fbLanguage: session.fbLanguage,
        error: session.error,
        expiresAt: session.lastActivityAt + INACTIVITY_TIMEOUT_MS,
      };
    }

    if (this.isStarting) {
      const primary = getPrimaryAccount();
      return {
        active: true,
        status: "STARTING",
        label: "Menyiapkan Browser",
        url: "",
        proxyUrl: primary.proxyUrl ?? null,
        fbLanguage: primary.fbLanguage,
        error: null,
        expiresAt: Date.now() + INACTIVITY_TIMEOUT_MS,
      };
    }

    const primary = getPrimaryAccount();
    if (
      this.lastTerminalStatus &&
      Date.now() - this.lastTerminalStatus.at < 15_000
    ) {
      return {
        active: false,
        status: this.lastTerminalStatus.status,
        label: this.lastTerminalStatus.label,
        url: "",
        proxyUrl: primary.proxyUrl ?? null,
        fbLanguage: primary.fbLanguage,
        error: this.lastTerminalStatus.error,
        expiresAt: null,
      };
    }

    return {
      active: false,
      status: "IDLE",
      label: "Belum Aktif",
      url: "",
      proxyUrl: primary.proxyUrl ?? null,
      fbLanguage: primary.fbLanguage,
      error: null,
      expiresAt: null,
    };
  }

  public subscribe(listener: SseSubscriber): () => void {
    this.subscribers.add(listener);
    const session = this.activeSession;

    if (session && !session.isClosing) {
      this.touchActivity(session);
      listener({
        event: "status",
        data: {
          status: session.status,
          label: session.label,
          url: session.currentUrl,
          error: session.error,
          expiresAt: session.lastActivityAt + INACTIVITY_TIMEOUT_MS,
        },
      });
      if (session.lastFrameBase64) {
        listener({
          event: "frame",
          data: {
            image: session.lastFrameBase64,
            ts: Date.now(),
          },
        });
      }
    } else if (this.isStarting) {
      listener({
        event: "status",
        data: {
          status: "STARTING",
          label: "Menyiapkan Browser",
          url: "",
          error: null,
          expiresAt: Date.now() + INACTIVITY_TIMEOUT_MS,
        },
      });
    } else {
      listener({
        event: "closed",
        data: {
          status: "CLOSED",
          reason: "Tidak ada sesi login yang sedang aktif.",
        },
      });
    }

    return () => {
      this.subscribers.delete(listener);
    };
  }

  private broadcast(msg: LoginSessionSseMessage): void {
    for (const listener of this.subscribers) {
      try {
        listener(msg);
      } catch {
        // Ignore broken subscriber stream
      }
    }
  }

  private touchActivity(session: ActiveLoginSession): void {
    if (session.isClosing) return;
    session.lastActivityAt = Date.now();

    if (session.inactivityTimer) {
      clearTimeout(session.inactivityTimer);
    }

    session.inactivityTimer = setTimeout(() => {
      if (this.activeSession?.id === session.id && !session.isClosing) {
        void this.stopSession(
          "Sesi login ditutup otomatis karena tidak ada aktivitas selama 5 menit."
        );
      }
    }, INACTIVITY_TIMEOUT_MS);
  }

  public async startSession(options?: {
    proxyUrl?: string | null;
    fbLanguage?: AccountLanguage;
  }): Promise<{ reused: boolean; state: PublicLoginSessionState }> {
    if (this.isStarting) {
      throw new Error(
        "Browser login sedang disiapkan. Mohon tunggu beberapa detik."
      );
    }

    if (this.activeSession && !this.activeSession.isClosing) {
      throw Object.assign(
        new Error(
          "Masih ada 1 sesi login aktif di server. Gunakan layar aktif atau tutup sesi terlebih dahulu."
        ),
        { code: "SESSION_ALREADY_ACTIVE" }
      );
    }

    this.isStarting = true;
    this.lastTerminalStatus = null;

    const primary = getPrimaryAccount();
    const proxyUrl =
      options?.proxyUrl !== undefined
        ? options.proxyUrl
          ? options.proxyUrl.trim()
          : null
        : (primary.proxyUrl ?? null);
    const fbLanguage: AccountLanguage =
      options?.fbLanguage ?? primary.fbLanguage ?? "id";

    this.broadcast({
      event: "status",
      data: {
        status: "STARTING",
        label: "Menyiapkan Browser",
        url: "",
        error: null,
        expiresAt: Date.now() + INACTIVITY_TIMEOUT_MS,
      },
    });

    let browser: Browser | null = null;
    let context: BrowserContext | null = null;

    try {
      const proxyConfig = parseProxyOption(proxyUrl);
      const executablePath = resolveChromiumExecutablePath();
      const configuredHeadless = resolveBrowserHeadless();

      const launchArgs = [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-blink-features=AutomationControlled",
        "--disable-gpu",
      ];

      try {
        browser = await chromium.launch({
          headless: configuredHeadless,
          ...(executablePath ? { executablePath } : {}),
          args: launchArgs,
        });
      } catch (launchErr) {
        const msg =
          launchErr instanceof Error ? launchErr.message : String(launchErr);
        const lowerMsg = msg.toLowerCase();
        // Fallback ke headless=true jika BROWSER_HEADLESS=false tapi tanpa XServer/DISPLAY (misal di Termux/SSH non-xvfb)
        if (
          !configuredHeadless &&
          (lowerMsg.includes("xserver") ||
            lowerMsg.includes("x server") ||
            lowerMsg.includes("display") ||
            lowerMsg.includes("headed browser"))
        ) {
          browser = await chromium.launch({
            headless: true,
            ...(executablePath ? { executablePath } : {}),
            args: launchArgs,
          });
        } else {
          throw launchErr;
        }
      }

      context = await browser.newContext({
        ...(proxyConfig ? { proxy: proxyConfig } : {}),
        locale: fbLanguage === "en" ? "en-US" : "id-ID",
        viewport: LOGIN_VIEWPORT,
        userAgent: DESKTOP_USER_AGENT,
      });

      const page = await context.newPage();

      // Hindari tab popup liar memakan memori
      context.on("page", (extraPage) => {
        if (extraPage !== page) {
          void extraPage.close().catch(() => {});
        }
      });

      const cdpSession = await context.newCDPSession(page);
      const sessionId = crypto.randomUUID();

      const session: ActiveLoginSession = {
        id: sessionId,
        browser,
        context,
        page,
        cdpSession,
        proxyUrl,
        fbLanguage,
        status: "STARTING",
        label: "Menyiapkan Browser",
        error: null,
        currentUrl: "https://www.facebook.com/login",
        lastFrameBase64: null,
        lastScreencastFrameAt: 0,
        lastMouseX: Math.round(LOGIN_VIEWPORT.width / 2),
        lastMouseY: Math.round(LOGIN_VIEWPORT.height / 2),
        lastActivityAt: Date.now(),
        inactivityTimer: null,
        cookieTimer: null,
        isCheckingCookies: false,
        isClosing: false,
        actionChain: Promise.resolve(),
      };

      cdpSession.on("Page.screencastFrame", (payload) => {
        // Wajib kirim ack di setiap frame agar screencast CDP tidak macet
        void cdpSession
          .send("Page.screencastFrameAck", { sessionId: payload.sessionId })
          .catch(() => {});

        if (session.isClosing || this.activeSession?.id !== session.id) {
          return;
        }

        session.lastFrameBase64 = payload.data;
        session.lastScreencastFrameAt = Date.now();
        this.broadcast({
          event: "frame",
          data: {
            image: payload.data,
            ts: session.lastScreencastFrameAt,
          },
        });
      });

      await cdpSession.send("Page.startScreencast", {
        format: "jpeg",
        quality: 60,
        maxWidth: LOGIN_VIEWPORT.width,
        maxHeight: LOGIN_VIEWPORT.height,
      });

      browser.on("disconnected", () => {
        if (this.activeSession?.id === session.id && !session.isClosing) {
          void this.stopSession("Browser sesi login tertutup secara tak terduga.");
        }
      });

      page.on("framenavigated", (frame) => {
        if (frame === page.mainFrame() && !session.isClosing) {
          const cleanUrl = sanitizeDisplayUrl(frame.url());
          if (cleanUrl && cleanUrl !== session.currentUrl) {
            session.currentUrl = cleanUrl;
            this.broadcast({
              event: "status",
              data: {
                status: session.status,
                label: session.label,
                url: session.currentUrl,
                error: session.error,
                expiresAt: session.lastActivityAt + INACTIVITY_TIMEOUT_MS,
              },
            });
          }
        }
      });

      this.activeSession = session;
      this.touchActivity(session);

      session.cookieTimer = setInterval(() => {
        void this.pollAutoCaptureCookies(session);
      }, COOKIE_POLL_INTERVAL_MS);

      // Navigasi ke halaman login Facebook di latar belakang agar stream langsung aktif
      void this.navigateInitialLoginPage(session);

      return {
        reused: false,
        state: this.getPublicState(),
      };
    } catch (err) {
      if (context) {
        await context.close().catch(() => {});
      }
      if (browser) {
        await browser.close().catch(() => {});
      }

      const rawMessage =
        err instanceof Error
          ? err.message
          : "Gagal meluncurkan browser Playwright.";
      const friendlyError = rawMessage.includes("Executable doesn't exist")
        ? "Binary Chromium tidak ditemukan. Pastikan Playwright Chromium sudah terpasang atau atur CHROMIUM_EXECUTABLE_PATH di .env."
        : rawMessage;

      this.lastTerminalStatus = {
        status: "ERROR",
        label: "Error",
        error: friendlyError,
        at: Date.now(),
      };

      this.broadcast({
        event: "status",
        data: {
          status: "ERROR",
          label: "Error",
          url: "",
          error: friendlyError,
          expiresAt: null,
        },
      });
      this.broadcast({
        event: "closed",
        data: {
          status: "ERROR",
          reason: friendlyError,
        },
      });

      throw new Error(friendlyError);
    } finally {
      this.isStarting = false;
    }
  }

  private async navigateInitialLoginPage(
    session: ActiveLoginSession
  ): Promise<void> {
    try {
      await session.page.goto("https://www.facebook.com/login", {
        waitUntil: "domcontentloaded",
        timeout: 45_000,
      });

      if (session.isClosing || this.activeSession?.id !== session.id) return;

      session.status = "READY";
      session.label = "Silakan Login / Selesaikan 2FA";
      session.currentUrl =
        sanitizeDisplayUrl(session.page.url()) ||
        "https://www.facebook.com/login";

      this.broadcast({
        event: "status",
        data: {
          status: session.status,
          label: session.label,
          url: session.currentUrl,
          error: null,
          expiresAt: session.lastActivityAt + INACTIVITY_TIMEOUT_MS,
        },
      });

      await this.captureFallbackFrameIfNeeded(session, 250);
    } catch (err) {
      if (session.isClosing || this.activeSession?.id !== session.id) return;

      const msg =
        err instanceof Error
          ? err.message
          : "Gagal memuat halaman login Facebook.";
      const friendly = msg.includes("ERR_PROXY")
        ? "Gagal terhubung melalui Proxy URL yang diberikan. Periksa kembali alamat/kredensial proxy."
        : `Gagal membuka halaman login Facebook: ${msg.split("\n")[0]}`;

      session.status = "ERROR";
      session.label = "Error";
      session.error = friendly;

      this.lastTerminalStatus = {
        status: "ERROR",
        label: "Error",
        error: friendly,
        at: Date.now(),
      };

      this.broadcast({
        event: "status",
        data: {
          status: "ERROR",
          label: "Error",
          url: session.currentUrl,
          error: friendly,
          expiresAt: null,
        },
      });

      await this.stopSession(friendly, true);
    }
  }

  private async captureFallbackFrameIfNeeded(
    session: ActiveLoginSession,
    delayMs = 180
  ): Promise<void> {
    const beforeWait = Date.now();
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    if (session.isClosing || this.activeSession?.id !== session.id) return;

    if (
      session.lastFrameBase64 &&
      session.lastScreencastFrameAt >= beforeWait
    ) {
      return;
    }

    try {
      const buffer = await session.page.screenshot({
        type: "jpeg",
        quality: 60,
        fullPage: false,
      });
      if (session.isClosing || this.activeSession?.id !== session.id) return;
      const b64 = buffer.toString("base64");
      session.lastFrameBase64 = b64;
      session.lastScreencastFrameAt = Date.now();
      this.broadcast({
        event: "frame",
        data: {
          image: b64,
          ts: session.lastScreencastFrameAt,
        },
      });
    } catch {
      // Abaikan jika halaman sedang transisi navigasi
    }
  }

  public async performAction(
    input: LoginSessionActionInput
  ): Promise<{ ok: true; message?: string }> {
    const session = this.activeSession;
    if (!session || session.isClosing) {
      throw new Error(
        "Tidak ada sesi login yang aktif. Klik 'Buka Layar Login Facebook' terlebih dahulu."
      );
    }

    this.touchActivity(session);

    if (input.type === "force_save") {
      const count = await this.captureAndSaveCookies(session, true);
      return {
        ok: true,
        message: `Berhasil menyimpan ${count} cookie sesi Facebook secara terenkripsi.`,
      };
    }

    const run = session.actionChain.then(async () => {
      if (session.isClosing || this.activeSession?.id !== session.id) {
        return;
      }

      switch (input.type) {
        case "click": {
          const x = Math.round(
            Math.max(0, Math.min(1, input.xRatio)) * LOGIN_VIEWPORT.width
          );
          const y = Math.round(
            Math.max(0, Math.min(1, input.yRatio)) * LOGIN_VIEWPORT.height
          );
          session.lastMouseX = x;
          session.lastMouseY = y;
          await session.page.mouse.click(x, y);
          break;
        }
        case "type": {
          // PENTING: Jangan pernah mencatat isi input.text ke log maupun pesan error
          try {
            await session.page.keyboard.type(input.text, { delay: 18 });
          } catch {
            throw new Error(
              "Gagal mengetik teks ke elemen aktif di layar browser."
            );
          }
          break;
        }
        case "key": {
          await session.page.keyboard.press(input.key);
          break;
        }
        case "scroll": {
          await session.page.mouse.move(
            session.lastMouseX,
            session.lastMouseY
          );
          await session.page.mouse.wheel(0, input.deltaY);
          break;
        }
        case "reload": {
          await session.page.reload({
            waitUntil: "domcontentloaded",
            timeout: 35_000,
          });
          break;
        }
      }

      void this.captureFallbackFrameIfNeeded(session, 200);
    });

    session.actionChain = run.catch(() => {});
    await run;

    return { ok: true };
  }

  private isEligibleAutoCaptureUrl(rawUrl: string): boolean {
    if (!rawUrl) return false;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        return false;
      }
      const host = parsed.hostname.toLowerCase();
      if (host !== "facebook.com" && !host.endsWith(".facebook.com")) {
        return false;
      }

      const lowerPath = `${parsed.pathname}${parsed.search}`.toLowerCase();
      if (
        lowerPath.includes("/login") ||
        lowerPath.includes("login.php") ||
        lowerPath.includes("/checkpoint") ||
        lowerPath.includes("/two_step_verification")
      ) {
        return false;
      }

      return true;
    } catch {
      return false;
    }
  }

  private async pollAutoCaptureCookies(
    session: ActiveLoginSession
  ): Promise<void> {
    if (
      session.isClosing ||
      session.isCheckingCookies ||
      this.activeSession?.id !== session.id
    ) {
      return;
    }

    session.isCheckingCookies = true;
    try {
      const rawUrl = session.page.url();
      const cleanUrl = sanitizeDisplayUrl(rawUrl);
      if (cleanUrl && cleanUrl !== session.currentUrl) {
        session.currentUrl = cleanUrl;
        this.broadcast({
          event: "status",
          data: {
            status: session.status,
            label: session.label,
            url: session.currentUrl,
            error: session.error,
            expiresAt: session.lastActivityAt + INACTIVITY_TIMEOUT_MS,
          },
        });
      }

      if (!this.isEligibleAutoCaptureUrl(rawUrl)) {
        return;
      }

      await this.captureAndSaveCookies(session, false);
    } catch {
      // Abaikan error transien saat halaman sedang redirect
    } finally {
      session.isCheckingCookies = false;
    }
  }

  private async captureAndSaveCookies(
    session: ActiveLoginSession,
    isForced: boolean
  ): Promise<number> {
    if (session.isClosing || this.activeSession?.id !== session.id) {
      if (isForced) {
        throw new Error("Sesi login sudah ditutup.");
      }
      return 0;
    }

    const fbCookies = await session.context.cookies("https://www.facebook.com");
    const hasCUser = fbCookies.some(
      (c) => c.name === "c_user" && Boolean(c.value?.trim())
    );
    const hasXs = fbCookies.some(
      (c) => c.name === "xs" && Boolean(c.value?.trim())
    );

    if (!hasCUser || !hasXs) {
      if (isForced) {
        throw new Error(
          "Cookie sesi login (c_user & xs) belum terdeteksi. Pastikan Anda sudah berhasil masuk ke Facebook."
        );
      }
      return 0;
    }

    session.isClosing = true;
    this.clearSessionTimers(session);

    try {
      const allContextCookies = await session.context.cookies();
      const sourceCookies =
        allContextCookies.length > 0 ? allContextCookies : fbCookies;
      const normalizedCookies = parseAndNormalizeFacebookCookies(
        JSON.stringify(sourceCookies)
      );
      const encryptedCookies = encryptSecret(JSON.stringify(normalizedCookies));

      const db = getDb();
      const primary = getPrimaryAccount();
      const now = new Date().toISOString();

      db.update(accounts)
        .set({
          cookiesEncrypted: encryptedCookies,
          proxyUrl: session.proxyUrl,
          fbLanguage: session.fbLanguage,
          status: "IDLE",
          lastError: null,
          updatedAt: now,
        })
        .where(eq(accounts.id, primary.id))
        .run();

      appendActivityLog({
        level: "INFO",
        message: `Login langsung Facebook berhasil (${normalizedCookies.length} cookie dienkripsi AES-256-GCM, bahasa: ${session.fbLanguage.toUpperCase()}).`,
      });

      this.lastTerminalStatus = {
        status: "CONNECTED",
        label: "Tersambung & Cookie Tersimpan",
        error: null,
        at: Date.now(),
      };

      this.broadcast({
        event: "status",
        data: {
          status: "CONNECTED",
          label: "Tersambung & Cookie Tersimpan",
          url: session.currentUrl,
          error: null,
          cookieCount: normalizedCookies.length,
          expiresAt: null,
        },
      });

      this.broadcast({
        event: "connected",
        data: {
          type: "CONNECTED",
          status: "CONNECTED",
          label: "Tersambung & Cookie Tersimpan",
          cookieCount: normalizedCookies.length,
        },
      });

      if (this.activeSession?.id === session.id) {
        this.activeSession = null;
      }

      await this.disposeBrowserResources(session);
      return normalizedCookies.length;
    } catch (err) {
      session.isClosing = false;
      this.touchActivity(session);
      session.cookieTimer = setInterval(() => {
        void this.pollAutoCaptureCookies(session);
      }, COOKIE_POLL_INTERVAL_MS);
      throw err;
    }
  }

  private clearSessionTimers(session: ActiveLoginSession): void {
    if (session.inactivityTimer) {
      clearTimeout(session.inactivityTimer);
      session.inactivityTimer = null;
    }
    if (session.cookieTimer) {
      clearInterval(session.cookieTimer);
      session.cookieTimer = null;
    }
  }

  private async disposeBrowserResources(
    session: ActiveLoginSession
  ): Promise<void> {
    try {
      await session.cdpSession.send("Page.stopScreencast").catch(() => {});
    } catch {
      // Ignore
    }
    try {
      await session.cdpSession.detach().catch(() => {});
    } catch {
      // Ignore
    }
    try {
      await session.context.close().catch(() => {});
    } catch {
      // Ignore
    }
    try {
      await session.browser.close().catch(() => {});
    } catch {
      // Ignore
    }
  }

  public async stopSession(
    reason = "Sesi login ditutup.",
    preserveErrorState = false
  ): Promise<void> {
    const session = this.activeSession;
    if (!session) {
      if (!preserveErrorState) {
        this.broadcast({
          event: "closed",
          data: {
            status: "CLOSED",
            reason,
          },
        });
      }
      return;
    }

    session.isClosing = true;
    this.clearSessionTimers(session);

    if (this.activeSession?.id === session.id) {
      this.activeSession = null;
    }

    if (!preserveErrorState) {
      this.lastTerminalStatus = null;
    }

    this.broadcast({
      event: "closed",
      data: {
        status: preserveErrorState ? "ERROR" : "CLOSED",
        reason,
      },
    });

    await this.disposeBrowserResources(session);
  }
}

declare global {
  // eslint-disable-next-line no-var
  var __fesnukLoginSessionManager: LoginSessionManager | undefined;
}

export function getLoginSessionManager(): LoginSessionManager {
  if (!globalThis.__fesnukLoginSessionManager) {
    globalThis.__fesnukLoginSessionManager = new LoginSessionManager();
  }
  return globalThis.__fesnukLoginSessionManager;
}
