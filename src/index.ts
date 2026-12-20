import { Firestore } from '@google-cloud/firestore';
import { PubSub } from '@google-cloud/pubsub';
import { createApp } from './app.js';
import { createGoogleIdTokenVerifier } from './auth/oidc.js';
import { ConfigError, loadConfig, type Config } from './config.js';
import { createChannelResolver } from './services/channel-resolver.service.js';
import { createFirestoreChannelService } from './services/channel.service.js';
import { createYoutubeFeedService } from './services/feed.service.js';
import { createPollService } from './services/poll.service.js';
import { createPubSubPublishService } from './services/pubsub.service.js';
import { createFirestoreVideoService } from './services/video.service.js';
import { createCallbackHandler } from './telegram/callbacks.js';
import { createTelegramClient } from './telegram/client.js';
import { createCommandHandler } from './telegram/commands.js';

let config: Config;
try {
  config = loadConfig();
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(err.message);
    process.exit(1);
  }
  throw err;
}

// Cloud Run은 런타임 SA, 로컬은 compose가 마운트한 ADC로 인증한다.
const db = new Firestore({ projectId: config.gcpProjectId });
const pubsub = new PubSub({ projectId: config.gcpProjectId });

const channels = createFirestoreChannelService(db);
const videos = createFirestoreVideoService(db);
const feed = createYoutubeFeedService({ apiKey: config.youtubeApiKey });
const telegram = createTelegramClient({ botToken: config.telegramBotToken, chatId: config.telegramChatId });
const publisher = createPubSubPublishService(pubsub, config.pubsubTopic);

const app = createApp({
  config,
  poll: createPollService({ channels, videos, feed, telegram }),
  verifier: createGoogleIdTokenVerifier(),
  commands: createCommandHandler({ channels, resolver: createChannelResolver(), feed, publisher, telegram }),
  callbacks: createCallbackHandler({ videos, publisher, telegram }),
  telegram,
});

const server = app.listen(config.port, () => {
  console.log(`yt-fetcher-api listening on port ${config.port} (${config.nodeEnv})`);
});

// Google 클라이언트 라이브러리(google-gax)는 인증 정보 로드에 실패하면 요청 Promise와 별개로
// 내부 Promise도 거부해 unhandled rejection이 생긴다. Node 기본 동작은 프로세스 종료라서
// 처리 중인 다른 요청(Telegram Webhook 등)까지 끊기므로, 요청 쪽 오류 처리(500)에 맡기고 로그만 남긴다.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection:', reason instanceof Error ? reason.message : reason);
});

// Cloud Run은 인스턴스를 내릴 때 SIGTERM을 보낸다.
process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});
