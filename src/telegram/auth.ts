import { createHash, timingSafeEqual } from 'node:crypto';
import type { TelegramUpdate } from './types.js';

/**
 * setWebhook 때 등록한 secret_token과 X-Telegram-Bot-Api-Secret-Token 헤더를 비교한다.
 * 길이 차이로 정보가 새지 않도록 해시끼리 상수 시간 비교한다.
 */
export function isValidSecretToken(header: string | undefined, secret: string): boolean {
  if (!header || !secret) return false;
  const a = createHash('sha256').update(header).digest();
  const b = createHash('sha256').update(secret).digest();
  return timingSafeEqual(a, b);
}

/** 업데이트가 일어난 채팅 ID. 메시지와 버튼 클릭 모두 원본 메시지의 채팅을 본다. */
export function getChatId(update: TelegramUpdate): number | undefined {
  return update.message?.chat.id ?? update.callback_query?.message?.chat.id;
}

/** 화이트리스트(TELEGRAM_CHAT_ID)의 채팅에서 온 업데이트인지 확인한다. */
export function isAllowedChat(update: TelegramUpdate, allowedChatId: string): boolean {
  const chatId = getChatId(update);
  return chatId !== undefined && String(chatId) === allowedChatId;
}
