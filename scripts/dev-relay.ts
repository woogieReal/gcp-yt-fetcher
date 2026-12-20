/**
 * 로컬 개발용 릴레이: getUpdates로 받은 실제 봇 업데이트를 localhost /webhook에 Secret Token과 함께 전달한다.
 * 터널 도구 없이 실제 텔레그램 앱으로 명령어·버튼을 검증할 수 있다. (Webhook이 등록돼 있으면 getUpdates를 쓸 수 없다.)
 *
 *   docker compose up        # 다른 터미널
 *   npm run dev:relay
 */
import { requireEnv, telegramApi, type WebhookInfo } from './telegram-api.js';

const botToken = requireEnv('TELEGRAM_BOT_TOKEN');
const secret = requireEnv('TELEGRAM_WEBHOOK_SECRET');
const target = `http://localhost:${process.env.PORT?.trim() || '8080'}/webhook`;

interface Update {
  update_id: number;
  message?: unknown;
  callback_query?: unknown;
}

const info = await telegramApi<WebhookInfo>(botToken, 'getWebhookInfo');
if (info.url) {
  console.error(`Webhook이 등록돼 있어 getUpdates를 쓸 수 없습니다 (${info.url}).`);
  console.error('운영 Webhook을 잠시 해제해도 된다면 npm run webhook:delete 후 다시 실행하고, 끝나면 npm run webhook:set 으로 복구하세요.');
  process.exit(1);
}

let stopped = false;
process.on('SIGINT', () => {
  stopped = true;
  console.log('\n릴레이 종료');
  process.exit(0);
});

console.log(`릴레이 시작: getUpdates → ${target}`);
let offset = 0;
while (!stopped) {
  let updates: Update[];
  try {
    updates = await telegramApi<Update[]>(botToken, 'getUpdates', {
      offset,
      timeout: 30,
      allowed_updates: ['message', 'callback_query'],
    });
  } catch (err) {
    console.error(`getUpdates 실패: ${(err as Error).message}. 5초 후 재시도`);
    await new Promise((r) => setTimeout(r, 5000));
    continue;
  }
  for (const update of updates) {
    offset = update.update_id + 1;
    const kind = update.callback_query ? 'callback_query' : update.message ? 'message' : 'other';
    try {
      const res = await fetch(target, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': secret },
        body: JSON.stringify(update),
      });
      console.log(`update ${update.update_id} (${kind}) → ${res.status}`);
    } catch (err) {
      console.error(`update ${update.update_id} 전달 실패 (서버가 켜져 있는지 확인): ${(err as Error).message}`);
    }
  }
}
