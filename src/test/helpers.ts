import { vi, type Mock, type Mocked } from 'vitest';
import { createApp } from '../app.js';
import type { IdTokenPayload, IdTokenVerifier } from '../auth/oidc.js';
import type { Config } from '../config.js';
import type { PollService } from '../services/poll.service.js';
import type { CallbackHandler } from '../telegram/callbacks.js';
import type { TelegramClient } from '../telegram/client.js';
import type { CommandHandler } from '../telegram/commands.js';

export const SERVICE_URL = 'https://yt-fetcher-api.example.run.app';
export const INVOKER_EMAIL = 'scheduler-invoker@p.iam.gserviceaccount.com';
export const WEBHOOK_SECRET = 'webhook-secret';
export const CHAT_ID = '42';

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    port: 8080,
    nodeEnv: 'production',
    gcpProjectId: 'p',
    gcpLocation: 'asia-northeast3',
    pubsubTopic: 'yt-video-approved',
    serviceUrl: SERVICE_URL,
    schedulerInvokerSaEmail: INVOKER_EMAIL,
    telegramChatId: CHAT_ID,
    telegramBotToken: '123456:token',
    telegramWebhookSecret: WEBHOOK_SECRET,
    youtubeApiKey: 'youtube-api-key',
    skipPollAuth: false,
    ...overrides,
  };
}

/** 토큰 문자열을 payload로 매핑하는 가짜 검증기. 매핑에 없거나 audience가 다르면 검증 실패. */
export function fakeVerifier(tokens: Record<string, { audience: string; payload: IdTokenPayload }> = {}) {
  const verify: Mock<IdTokenVerifier['verify']> = vi.fn(async (token, audience) => {
    const entry = tokens[token];
    if (!entry || entry.audience !== audience) throw new Error('invalid token');
    return entry.payload;
  });
  return { verify };
}

export function makeTestApp(options: { config?: Partial<Config>; verifier?: IdTokenVerifier } = {}) {
  const poll: Mocked<PollService> = {
    poll: vi.fn<PollService['poll']>().mockResolvedValue({
      channels: 0,
      newVideos: 0,
      failedChannels: 0,
      failedNotifications: 0,
    }),
  };
  const commands: Mocked<CommandHandler> = { handle: vi.fn<CommandHandler['handle']>().mockResolvedValue() };
  const callbacks: Mocked<CallbackHandler> = { handle: vi.fn<CallbackHandler['handle']>().mockResolvedValue() };
  const telegram: Mocked<Pick<TelegramClient, 'sendMessage'>> = {
    sendMessage: vi.fn<TelegramClient['sendMessage']>().mockResolvedValue(),
  };
  const app = createApp({
    config: testConfig(options.config),
    poll,
    verifier: options.verifier ?? fakeVerifier(),
    commands,
    callbacks,
    telegram,
  });
  return { app, poll, commands, callbacks, telegram };
}
