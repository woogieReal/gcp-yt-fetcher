import { Firestore } from '@google-cloud/firestore';
import { createApp } from './app.js';
import { createGoogleIdTokenVerifier } from './auth/oidc.js';
import { ConfigError, loadConfig, type Config } from './config.js';
import { createFirestoreChannelService } from './services/channel.service.js';
import { createPollService } from './services/poll.service.js';
import { createRssService } from './services/rss.service.js';
import { createFirestoreVideoService } from './services/video.service.js';
import { createTelegramClient } from './telegram/client.js';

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

const app = createApp({
  config,
  poll: createPollService({
    channels: createFirestoreChannelService(db),
    videos: createFirestoreVideoService(db),
    rss: createRssService(),
    telegram: createTelegramClient({ botToken: config.telegramBotToken, chatId: config.telegramChatId }),
  }),
  verifier: createGoogleIdTokenVerifier(),
});

const server = app.listen(config.port, () => {
  console.log(`yt-fetcher-api listening on port ${config.port} (${config.nodeEnv})`);
});

// Cloud Run은 인스턴스를 내릴 때 SIGTERM을 보낸다.
process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});
