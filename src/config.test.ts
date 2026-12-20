import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

const validEnv = {
  GCP_PROJECT_ID: 'test-project',
  GCP_LOCATION: 'asia-northeast3',
  PUBSUB_TOPIC: 'yt-video-approved',
  SERVICE_URL: 'https://example.run.app',
  SCHEDULER_INVOKER_SA_EMAIL: 'scheduler-invoker@test-project.iam.gserviceaccount.com',
  TELEGRAM_CHAT_ID: '1234',
  TELEGRAM_BOT_TOKEN: '123456:secret-token-value',
  TELEGRAM_WEBHOOK_SECRET: 'webhook-secret-value',
  YOUTUBE_API_KEY: 'AIza-youtube-key-value',
};

describe('loadConfig', () => {
  it('필수 값이 모두 있으면 설정을 반환한다', () => {
    const config = loadConfig(validEnv);
    expect(config).toEqual({
      port: 8080,
      nodeEnv: 'production',
      gcpProjectId: 'test-project',
      gcpLocation: 'asia-northeast3',
      pubsubTopic: 'yt-video-approved',
      serviceUrl: 'https://example.run.app',
      schedulerInvokerSaEmail: 'scheduler-invoker@test-project.iam.gserviceaccount.com',
      telegramChatId: '1234',
      telegramBotToken: '123456:secret-token-value',
      telegramWebhookSecret: 'webhook-secret-value',
      youtubeApiKey: 'AIza-youtube-key-value',
      skipPollAuth: false,
    });
  });

  it('필수 값이 없거나 비어 있으면 누락된 이름을 모두 알려준다', () => {
    const env = { ...validEnv, TELEGRAM_BOT_TOKEN: undefined, TELEGRAM_WEBHOOK_SECRET: '   ' };
    expect(() => loadConfig(env)).toThrow(ConfigError);
    expect(() => loadConfig(env)).toThrow(/TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET/);
  });

  it('환경 변수가 하나도 없으면 필수 9개를 모두 알려준다', () => {
    expect(() => loadConfig({})).toThrow(
      'GCP_PROJECT_ID, GCP_LOCATION, PUBSUB_TOPIC, SERVICE_URL, SCHEDULER_INVOKER_SA_EMAIL, TELEGRAM_CHAT_ID, TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, YOUTUBE_API_KEY',
    );
  });

  it('에러 메시지에 환경 변수 값을 담지 않는다', () => {
    const env = { ...validEnv, GCP_PROJECT_ID: undefined, PORT: 'not-a-port' };
    for (const input of [env, { ...validEnv, PORT: 'not-a-port' }]) {
      try {
        loadConfig(input);
        expect.unreachable();
      } catch (err) {
        const message = (err as Error).message;
        for (const value of [...Object.values(validEnv), 'not-a-port']) {
          expect(message).not.toContain(value);
        }
      }
    }
  });

  it('값 앞뒤 공백을 제거한다', () => {
    expect(loadConfig({ ...validEnv, TELEGRAM_CHAT_ID: ' 1234 ' }).telegramChatId).toBe('1234');
  });

  it('PORT가 정수가 아니거나 범위를 벗어나면 실패한다', () => {
    expect(() => loadConfig({ ...validEnv, PORT: 'abc' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...validEnv, PORT: '0' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...validEnv, PORT: '70000' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...validEnv, PORT: '80.5' })).toThrow(ConfigError);
    expect(loadConfig({ ...validEnv, PORT: '3000' }).port).toBe(3000);
  });

  it('SERVICE_URL 끝의 슬래시를 제거한다', () => {
    expect(loadConfig({ ...validEnv, SERVICE_URL: 'https://example.run.app/' }).serviceUrl).toBe(
      'https://example.run.app',
    );
  });

  it('SKIP_POLL_AUTH는 development에서만 활성화된다', () => {
    expect(loadConfig({ ...validEnv, NODE_ENV: 'development', SKIP_POLL_AUTH: 'true' }).skipPollAuth).toBe(true);
    expect(loadConfig({ ...validEnv, NODE_ENV: 'production', SKIP_POLL_AUTH: 'true' }).skipPollAuth).toBe(false);
    expect(loadConfig({ ...validEnv, SKIP_POLL_AUTH: 'true' }).skipPollAuth).toBe(false);
    expect(loadConfig({ ...validEnv, NODE_ENV: 'development', SKIP_POLL_AUTH: 'false' }).skipPollAuth).toBe(false);
  });
});
