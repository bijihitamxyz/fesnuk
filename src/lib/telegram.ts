import { getAppSettings } from "@/db";

export interface TelegramSendResult {
  sent: boolean;
  error?: string;
}

/**
 * Sends a notification message via Telegram Bot API if credentials are configured.
 */
export async function sendTelegramAlert(
  message: string,
  overrideCredentials?: { botToken?: string | null; chatId?: string | null }
): Promise<TelegramSendResult> {
  const appSettings = getAppSettings();
  const botToken = (
    overrideCredentials?.botToken ?? appSettings.telegramBotToken
  )?.trim();
  const chatId = (
    overrideCredentials?.chatId ?? appSettings.telegramChatId
  )?.trim();

  if (!botToken || !chatId) {
    return { sent: false, error: "Kredensial Telegram tidak diaktifkan." };
  }

  try {
    const endpoint = `https://api.telegram.org/bot${botToken}/sendMessage`;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: message,
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => "");
      return {
        sent: false,
        error: `Telegram HTTP ${response.status}: ${errBody.slice(0, 160)}`,
      };
    }

    return { sent: true };
  } catch (err) {
    return {
      sent: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
