/**
 * 운영 Webhook 등록: Telegram이 ${SERVICE_URL}/webhook으로 업데이트를 보내도록 하고 명령어 메뉴를 설정한다.
 * 배포(task 6) 이후에 실행한다. 그 전에 등록하면 placeholder 이미지로 요청이 가서 실패한다.
 *
 *   npm run webhook:set      # 등록
 *   npm run webhook:delete   # 해제 (로컬 dev-relay로 되돌릴 때)
 */
import { requireEnv, telegramApi, type WebhookInfo } from './telegram-api.js';

const botToken = requireEnv('TELEGRAM_BOT_TOKEN');

if (process.argv.includes('--delete')) {
  await telegramApi(botToken, 'deleteWebhook', { drop_pending_updates: false });
  console.log('Webhook 해제 완료');
} else {
  const serviceUrl = requireEnv('SERVICE_URL').replace(/\/+$/, '');
  if (!serviceUrl.startsWith('https://')) {
    console.error('SERVICE_URL은 https:// 로 시작하는 Cloud Run URL이어야 합니다.');
    process.exit(1);
  }
  await telegramApi(botToken, 'setWebhook', {
    url: `${serviceUrl}/webhook`,
    secret_token: requireEnv('TELEGRAM_WEBHOOK_SECRET'),
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: true,
  });
  await telegramApi(botToken, 'setMyCommands', {
    commands: [
      { command: 'add', description: '감시 채널 추가 (채널 URL, @핸들, 영상 URL)' },
      { command: 'list', description: '감시 중인 채널 목록' },
      { command: 'remove', description: '감시 채널 제외 (번호 또는 채널명)' },
      { command: 'help', description: '사용법' },
    ],
  });
  console.log('Webhook 등록 완료');
}

const info = await telegramApi<WebhookInfo>(botToken, 'getWebhookInfo');
console.log(`url=${info.url || '(없음)'} pending=${info.pending_update_count}${info.last_error_message ? ` last_error=${info.last_error_message}` : ''}`);
