import { createApp } from '../app.js';
import type { Config } from '../config.js';

export const SERVICE_URL = 'https://yt-fetcher-api.example.run.app';

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    port: 8080,
    nodeEnv: 'production',
    gcpProjectId: 'p',
    gcpLocation: 'asia-northeast3',
    pubsubTopic: 'yt-video-approved',
    serviceUrl: SERVICE_URL,
    schedulerInvokerSaEmail: 'scheduler-invoker@p.iam.gserviceaccount.com',
    telegramChatId: '42',
    telegramBotToken: '123456:token',
    telegramWebhookSecret: 'webhook-secret',
    skipPollAuth: false,
    ...overrides,
  };
}

/** 이후 task에서 Firestore·Pub/Sub·Telegram mock을 주입하는 지점으로 확장한다. */
export function makeTestApp(options: { config?: Partial<Config> } = {}) {
  const app = createApp({ config: testConfig(options.config) });
  return { app };
}
