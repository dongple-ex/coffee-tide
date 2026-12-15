import "server-only";
import { telegramConfig } from "./config";

export class TelegramSendError extends Error {
  constructor(public readonly blocked: boolean, public readonly retryAfter?: number) { super("Telegram message delivery failed"); }
}

async function send(chatId: string, text: string) {
  const config = telegramConfig();
  if (!config) { throw new Error("Telegram is not configured"); }
  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/bot${config.token}/sendMessage`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 4000), link_preview_options: { is_disabled: true } }),
      signal: AbortSignal.timeout(10_000), redirect: "error",
    });
  } catch {
    throw new TelegramSendError(false);
  }
  const body = await response.json().catch(() => null);
  if (!response.ok || body?.ok !== true) {
    const seconds = body?.parameters?.retry_after;
    const rejected = response.status === 429 && body?.ok === false && body.error_code === 429 &&
      Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 600;
    throw new TelegramSendError(response.status === 403, rejected ? seconds : undefined);
  }
  return body.result;
}

export async function sendTelegram(chatId: string, text: string): Promise<void> {
  await send(chatId, text);
}

export async function sendChannelMessage(chatId: string, text: string): Promise<number> {
  const message = await send(chatId, text);
  if (!Number.isSafeInteger(message?.message_id) || message.message_id <= 0 || String(message?.chat?.id) !== chatId) {
    throw new TelegramSendError(false);
  }
  return message.message_id;
}
