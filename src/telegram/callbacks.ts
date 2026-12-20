import type { PublishService } from '../services/pubsub.service.js';
import type { VideoService, VideoStatus } from '../services/video.service.js';
import { CALLBACK_APPROVE, CALLBACK_IGNORE, type TelegramClient } from './client.js';
import type { TelegramCallbackQuery } from './types.js';

export const STATUS_LABEL: Record<Exclude<VideoStatus, 'pending_approval'>, string> = {
  queued: '⏳ 다운로드 대기열 등록 완료',
  ignored: '🗑️ 무시 처리됨',
};

export interface CallbackHandler {
  handle(query: TelegramCallbackQuery): Promise<void>;
}

export interface CallbackDeps {
  videos: Pick<VideoService, 'transition' | 'revertToPending'>;
  publisher: PublishService;
  telegram: Pick<TelegramClient, 'answerCallbackQuery' | 'editMessageText'>;
}

const CALLBACK_DATA = new RegExp(`^(${CALLBACK_APPROVE}|${CALLBACK_IGNORE}):([\\w-]{11})$`);

export function createCallbackHandler({ videos, publisher, telegram }: CallbackDeps): CallbackHandler {
  /** 상태가 확정된 뒤의 메시지 갱신은 실패해도 처리 결과에 영향이 없으므로 로그만 남긴다. */
  async function bestEffort(label: string, action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (err) {
      console.error(`webhook: ${label} 실패: ${(err as Error).message}`);
    }
  }

  async function markMessage(query: TelegramCallbackQuery, status: keyof typeof STATUS_LABEL, fallbackTitle: string) {
    const messageId = query.message?.message_id;
    if (messageId === undefined) return;
    const original = query.message?.text ?? fallbackTitle;
    await bestEffort('editMessageText', () => telegram.editMessageText(messageId, `${original}\n\n${STATUS_LABEL[status]}`));
  }

  return {
    async handle(query) {
      const match = CALLBACK_DATA.exec(query.data ?? '');
      if (!match) {
        await bestEffort('answerCallbackQuery', () => telegram.answerCallbackQuery(query.id, '알 수 없는 요청입니다'));
        return;
      }
      const action = match[1];
      const videoId = match[2]!;
      const to = action === CALLBACK_APPROVE ? 'queued' : 'ignored';

      // 트랜잭션으로 pending_approval일 때만 바꾸므로 버튼을 여러 번 눌러도 발행은 한 번뿐이다.
      const transition = await videos.transition(videoId, to);
      if (transition.result === 'not_found') {
        await bestEffort('answerCallbackQuery', () => telegram.answerCallbackQuery(query.id, '기록이 없는 영상입니다'));
        return;
      }
      if (transition.result === 'already') {
        const status = transition.video.status;
        if (status === 'queued' || status === 'ignored') {
          await bestEffort('answerCallbackQuery', () =>
            telegram.answerCallbackQuery(query.id, `이미 처리된 영상입니다: ${STATUS_LABEL[status]}`),
          );
          await markMessage(query, status, transition.video.title);
        }
        return;
      }

      const { video } = transition;
      if (to === 'queued') {
        try {
          await publisher.publishDownload({ videoId, channelId: video.channelId, title: video.title });
        } catch (err) {
          // 다시 누를 수 있도록 상태를 되돌리고 버튼은 그대로 둔다.
          console.error(`webhook: 영상 ${videoId} 발행 실패: ${(err as Error).message}`);
          await videos.revertToPending(videoId);
          await bestEffort('answerCallbackQuery', () =>
            telegram.answerCallbackQuery(query.id, '⚠️ 대기열 등록에 실패했습니다. 다시 눌러주세요.'),
          );
          return;
        }
      }
      await bestEffort('answerCallbackQuery', () => telegram.answerCallbackQuery(query.id, STATUS_LABEL[to]));
      await markMessage(query, to, video.title);
    },
  };
}
