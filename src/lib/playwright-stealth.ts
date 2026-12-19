import type {
  BrowserContext,
  BrowserContextOptions,
  LaunchOptions,
} from "playwright";

export const PLAYWRIGHT_VIEWPORT = {
  width: 1280,
  height: 820,
} as const;

export const PLAYWRIGHT_LOCALE = "id-ID" as const;
export const PLAYWRIGHT_TIMEZONE_ID = "Asia/Jakarta" as const;
export const PLAYWRIGHT_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36";

export const PLAYWRIGHT_IGNORE_DEFAULT_ARGS = ["--enable-automation"];

export const PLAYWRIGHT_STEALTH_ARGS = [
  "--disable-blink-features=AutomationControlled",
  "--no-sandbox",
  "--disable-setuid-sandbox",
  "--disable-dev-shm-usage",
  "--disable-infobars",
  "--window-size=1280,820",
];

export interface HeadlessResolution {
  headless: boolean;
  configuredHeadless: boolean;
  fallbackToHeadless: boolean;
  fallbackReason: string | null;
}

/**
 * Resolves Playwright headless mode from BROWSER_HEADLESS and safely falls back
 * to headless=true when DISPLAY is unset/empty so Chromium does not crash on
 * servers without an active X11/Xvfb display.
 */
export function resolvePlaywrightHeadless(options: {
  defaultHeadless: boolean;
  env?: NodeJS.ProcessEnv;
}): HeadlessResolution {
  const env = options.env ?? process.env;
  const raw = (
    env.BROWSER_HEADLESS ?? (options.defaultHeadless ? "true" : "false")
  )
    .trim()
    .toLowerCase();
  const configuredHeadless = raw === "true";

  if (!configuredHeadless && !env.DISPLAY?.trim()) {
    return {
      headless: true,
      configuredHeadless: false,
      fallbackToHeadless: true,
      fallbackReason:
        'BROWSER_HEADLESS="false" tetapi environment DISPLAY kosong; otomatis fallback ke headless=true.',
    };
  }

  return {
    headless: configuredHeadless,
    configuredHeadless,
    fallbackToHeadless: false,
    fallbackReason: null,
  };
}

export function buildChromiumLaunchOptions(options: {
  headless: boolean;
  executablePath?: string;
  extraArgs?: string[];
}): LaunchOptions {
  const args = Array.from(
    new Set([...PLAYWRIGHT_STEALTH_ARGS, ...(options.extraArgs ?? [])])
  );

  return {
    headless: options.headless,
    ...(options.executablePath ? { executablePath: options.executablePath } : {}),
    ignoreDefaultArgs: [...PLAYWRIGHT_IGNORE_DEFAULT_ARGS],
    args,
  };
}

export function buildStealthContextOptions(options?: {
  proxy?: BrowserContextOptions["proxy"];
}): BrowserContextOptions {
  return {
    ...(options?.proxy ? { proxy: options.proxy } : {}),
    locale: PLAYWRIGHT_LOCALE,
    timezoneId: PLAYWRIGHT_TIMEZONE_ID,
    viewport: { ...PLAYWRIGHT_VIEWPORT },
    userAgent: PLAYWRIGHT_USER_AGENT,
  };
}

export const PLAYWRIGHT_STEALTH_INIT_SCRIPT = `(() => {
  Object.defineProperty(navigator, "webdriver", {
    get: () => undefined,
    configurable: true,
  });

  Object.defineProperty(navigator, "languages", {
    get: () => ["id-ID", "id", "en-US", "en"],
    configurable: true,
  });

  if (!window.chrome || typeof window.chrome !== "object") {
    window.chrome = { runtime: {} };
  } else if (!window.chrome.runtime) {
    window.chrome.runtime = {};
  }
})();`;

export async function applyPlaywrightStealth(
  context: BrowserContext
): Promise<void> {
  await context.addInitScript(PLAYWRIGHT_STEALTH_INIT_SCRIPT);
}
