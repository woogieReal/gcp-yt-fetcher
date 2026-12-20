import express, { type ErrorRequestHandler } from 'express';
import { requirePollAuth, type IdTokenVerifier } from './auth/oidc.js';
import type { Config } from './config.js';
import { pollRouter } from './routes/poll.routes.js';
import { webhookRouter } from './routes/webhook.routes.js';
import type { PollService } from './services/poll.service.js';
import type { CallbackHandler } from './telegram/callbacks.js';
import type { TelegramClient } from './telegram/client.js';
import type { CommandHandler } from './telegram/commands.js';

export interface AppDeps {
  config: Config;
  poll: PollService;
  verifier: IdTokenVerifier;
  commands: CommandHandler;
  callbacks: CallbackHandler;
  telegram: Pick<TelegramClient, 'sendMessage'>;
}

/**
 * Express 앱을 만든다. 서버 기동(listen)은 index.ts가 담당해 테스트에서 supertest로 직접 호출할 수 있게 한다.
 * 외부 연동(Firestore, Telegram, YouTube, 토큰 검증)은 모두 주입받아 테스트에서 mock으로 바꾼다.
 */
export function createApp({ config, poll, verifier, commands, callbacks, telegram }: AppDeps) {
  const app = express();
  app.disable('x-powered-by');

  // Cloud Run은 'z'로 끝나는 일부 경로(/healthz 등)를 예약해 앱까지 전달하지 않으므로 /health를 쓴다.
  app.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  app.use(
    '/poll',
    requirePollAuth({
      verifier,
      audience: config.serviceUrl,
      invokerEmail: config.schedulerInvokerSaEmail,
      skip: config.skipPollAuth,
    }),
    pollRouter(poll),
  );

  app.use(
    '/webhook',
    webhookRouter({
      secretToken: config.telegramWebhookSecret,
      allowedChatId: config.telegramChatId,
      commands,
      callbacks,
      telegram,
    }),
  );

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not Found' });
  });

  // 내부 에러 메시지나 스택은 응답에 노출하지 않는다.
  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    console.error('Unhandled error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'Internal Server Error' });
  };
  app.use(errorHandler);

  return app;
}
