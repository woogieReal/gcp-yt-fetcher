import express, { type ErrorRequestHandler } from 'express';
import type { Config } from './config.js';

export interface AppDeps {
  config: Config;
}

/**
 * Express 앱을 만든다. 서버 기동(listen)은 index.ts가 담당해 테스트에서 supertest로 직접 호출할 수 있게 한다.
 */
export function createApp(_deps: AppDeps) {
  const app = express();
  app.disable('x-powered-by');

  // Cloud Run은 'z'로 끝나는 일부 경로(/healthz 등)를 예약해 앱까지 전달하지 않으므로 /health를 쓴다.
  app.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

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
