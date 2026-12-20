import { Firestore } from '@google-cloud/firestore';
import { PubSub } from '@google-cloud/pubsub';
import { createApp } from './app.js';
import { createGoogleIdTokenVerifier } from './auth/oidc.js';
import { ConfigError, loadConfig, type Config } from './config.js';
import { createChannelResolver } from './services/channel-resolver.service.js';
import { createFirestoreChannelService } from './services/channel.service.js';
import { createPollService } from './services/poll.service.js';
import { createPubSubPublishService } from './services/pubsub.service.js';
import { createRssService } from './services/rss.service.js';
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
const rss = createRssService();
const telegram = createTelegramClient({ botToken: config.telegramBotToken, chatId: config.telegramChatId });
const publisher = createPubSubPublishService(pubsub, config.pubsubTopic);

const app = createApp({
  config,
  poll: createPollService({ channels, videos, rss, telegram }),
  verifier: createGoogleIdTokenVerifier(),
  commands: createCommandHandler({ channels, resolver: createChannelResolver(), rss, publisher, telegram }),
  callbacks: createCallbackHandler({ videos, publisher, telegram }),
  telegram,
});

const server = app.listen(config.port, () => {
  console.log(`yt-fetcher-api listening on port ${config.port} (${config.nodeEnv})`);
});

// Cloud Run은 인스턴스를 내릴 때 SIGTERM을 보낸다.
process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});
