import express, { Router, type ErrorRequestHandler } from 'express';
import { isAllowedChat, isValidSecretToken } from '../telegram/auth.js';
import type { CallbackHandler } from '../telegram/callbacks.js';
import type { TelegramClient } from '../telegram/client.js';
import type { CommandHandler } from '../telegram/commands.js';
import type { TelegramUpdate } from '../telegram/types.js';

export interface WebhookOptions {
  secretToken: string;
  allowedChatId: string;
  commands: CommandHandler;
  callbacks: CallbackHandler;
  telegram: Pick<TelegramClient, 'sendMessage'>;
}

/**
 * Telegram Webhook. 인증 실패·처리 실패와 무관하게 항상 200을 반환해 Telegram의 재전송 폭주를 막는다.
 * Cloud Run은 응답 후 CPU를 회수하므로 처리를 끝낸 뒤에 응답한다.
 */
export function webhookRouter({ secretToken, allowedChatId, commands, callbacks, telegram }: WebhookOptions): Router {
  const router = Router();

  router.post(
    '/',
    // 본문을 파싱하기 전에 Secret Token부터 확인한다.
    (req, res, next) => {
      if (!isValidSecretToken(req.get('X-Telegram-Bot-Api-Secret-Token'), secretToken)) {
        console.warn('webhook: Secret Token 불일치, 무시');
        res.sendStatus(200);
        return;
      }
      next();
    },
    express.json({ limit: '64kb' }),
    async (req, res) => {
      const update = req.body as TelegramUpdate;
      if (!isAllowedChat(update, allowedChatId)) {
        console.warn(`webhook: 허용되지 않은 채팅의 업데이트 무시 (update_id=${update?.update_id ?? '-'})`);
        res.sendStatus(200);
        return;
      }

      try {
        if (update.callback_query) {
          await callbacks.handle(update.callback_query);
        } else if (typeof update.message?.text === 'string') {
          await commands.handle(update.message.text);
        }
      } catch (err) {
        console.error(`webhook: 처리 실패 (update_id=${update.update_id}): ${(err as Error).message}`);
        try {
          await telegram.sendMessage('⚠️ 처리 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.');
        } catch {
          // 안내 발송까지 실패하면 로그만 남긴다.
        }
      }
      res.sendStatus(200);
    },
  );

  // 잘못된 JSON 등 본문 오류도 200으로 응답한다 (Secret Token은 이미 통과한 요청).
  const parseErrorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    console.error(`webhook: 본문 처리 실패: ${(err as Error).message}`);
    res.sendStatus(200);
  };
  router.use(parseErrorHandler);

  return router;
}
