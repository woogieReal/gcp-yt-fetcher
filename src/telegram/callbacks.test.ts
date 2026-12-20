import { beforeEach, describe, expect, it, vi, type Mocked } from 'vitest';
import type { PublishService } from '../services/pubsub.service.js';
import type { StoredVideo, VideoService, VideoStatus } from '../services/video.service.js';
import { createCallbackHandler } from './callbacks.js';
import type { TelegramClient } from './client.js';
import type { TelegramCallbackQuery } from './types.js';

const VIDEO_ID = 'Qk0JZ5ca6oU';
const ORIGINAL = '🎬 Google for Developers\nHow to make apps\nhttps://www.youtube.com/watch?v=Qk0JZ5ca6oU';

/** initial이 null이면 기록이 없는 영상 */
function setup(initial: VideoStatus | null = 'pending_approval') {
  let status = initial;
  const stored = (): StoredVideo => ({ videoId: VIDEO_ID, channelId: 'UC1', title: 'How to make apps', status: status! });
  const videos: Mocked<Pick<VideoService, 'transition' | 'revertToPending'>> = {
    // Firestore 트랜잭션과 같은 규칙: pending_approval일 때만 바뀐다.
    transition: vi.fn(async (_id, to) => {
      if (status === null) return { result: 'not_found' as const };
      if (status !== 'pending_approval') return { result: 'already' as const, video: stored() };
      status = to;
      return { result: 'changed' as const, video: stored() };
    }),
    revertToPending: vi.fn(async () => {
      status = 'pending_approval';
    }),
  };
  const publisher: Mocked<PublishService> = {
    publishDownload: vi.fn<PublishService['publishDownload']>().mockResolvedValue('msg-1'),
  };
  const telegram: Mocked<Pick<TelegramClient, 'answerCallbackQuery' | 'editMessageText'>> = {
    answerCallbackQuery: vi.fn<TelegramClient['answerCallbackQuery']>().mockResolvedValue(),
    editMessageText: vi.fn<TelegramClient['editMessageText']>().mockResolvedValue(),
  };
  const handler = createCallbackHandler({ videos, publisher, telegram });
  return { handler, videos, publisher, telegram, status: () => status };
}

function query(data: string, id = 'cb-1'): TelegramCallbackQuery {
  return { id, data, message: { message_id: 77, chat: { id: 42 }, text: ORIGINAL } };
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('createCallbackHandler', () => {
  it('[📥 드라이브 저장] → 발행 후 메시지를 "⏳ 다운로드 대기열 등록 완료"로 바꾸고 버튼을 없앤다', async () => {
    const { handler, publisher, telegram, status } = setup();
    await handler.handle(query(`approve:${VIDEO_ID}`));
    expect(publisher.publishDownload).toHaveBeenCalledWith({ videoId: VIDEO_ID, channelId: 'UC1', title: 'How to make apps' });
    expect(status()).toBe('queued');
    expect(telegram.answerCallbackQuery).toHaveBeenCalledWith('cb-1', '⏳ 다운로드 대기열 등록 완료');
    expect(telegram.editMessageText).toHaveBeenCalledWith(77, `${ORIGINAL}\n\n⏳ 다운로드 대기열 등록 완료`);
  });

  it('[❌ 무시] → 발행하지 않고 "🗑️ 무시 처리됨"으로 바꾼다', async () => {
    const { handler, publisher, telegram, status } = setup();
    await handler.handle(query(`ignore:${VIDEO_ID}`));
    expect(publisher.publishDownload).not.toHaveBeenCalled();
    expect(status()).toBe('ignored');
    expect(telegram.editMessageText).toHaveBeenCalledWith(77, `${ORIGINAL}\n\n🗑️ 무시 처리됨`);
  });

  it('버튼을 여러 번 눌러도 발행은 한 번뿐이고, 이후에는 현재 상태를 안내한다', async () => {
    const { handler, publisher, telegram } = setup();
    await handler.handle(query(`approve:${VIDEO_ID}`, 'cb-1'));
    await handler.handle(query(`approve:${VIDEO_ID}`, 'cb-2'));
    await handler.handle(query(`ignore:${VIDEO_ID}`, 'cb-3'));
    expect(publisher.publishDownload).toHaveBeenCalledTimes(1);
    expect(telegram.answerCallbackQuery).toHaveBeenCalledWith('cb-2', '이미 처리된 영상입니다: ⏳ 다운로드 대기열 등록 완료');
    expect(telegram.answerCallbackQuery).toHaveBeenCalledWith('cb-3', '이미 처리된 영상입니다: ⏳ 다운로드 대기열 등록 완료');
  });

  it('발행에 실패하면 pending_approval로 되돌리고 버튼을 유지해 다시 누를 수 있게 한다', async () => {
    const { handler, publisher, telegram, videos, status } = setup();
    publisher.publishDownload.mockRejectedValueOnce(new Error('pubsub down'));
    await handler.handle(query(`approve:${VIDEO_ID}`, 'cb-1'));
    expect(videos.revertToPending).toHaveBeenCalledWith(VIDEO_ID);
    expect(status()).toBe('pending_approval');
    expect(telegram.answerCallbackQuery).toHaveBeenCalledWith('cb-1', '⚠️ 대기열 등록에 실패했습니다. 다시 눌러주세요.');
    expect(telegram.editMessageText).not.toHaveBeenCalled();

    await handler.handle(query(`approve:${VIDEO_ID}`, 'cb-2'));
    expect(publisher.publishDownload).toHaveBeenCalledTimes(2);
    expect(status()).toBe('queued');
  });

  it('기록이 없는 영상은 안내만 한다', async () => {
    const { handler, publisher, telegram } = setup(null);
    await handler.handle(query(`approve:${VIDEO_ID}`));
    expect(publisher.publishDownload).not.toHaveBeenCalled();
    expect(telegram.answerCallbackQuery).toHaveBeenCalledWith('cb-1', '기록이 없는 영상입니다');
  });

  it.each(['', 'delete:Qk0JZ5ca6oU', 'approve:short', 'approve:Qk0JZ5ca6oU:extra'])(
    '형식이 맞지 않는 callback_data(%s)는 상태를 바꾸지 않는다',
    async (data) => {
      const { handler, videos, telegram } = setup();
      await handler.handle(query(data));
      expect(videos.transition).not.toHaveBeenCalled();
      expect(telegram.answerCallbackQuery).toHaveBeenCalledWith('cb-1', '알 수 없는 요청입니다');
    },
  );

  it('메시지 갱신이 실패해도 발행 결과에는 영향이 없다', async () => {
    const { handler, publisher, telegram, status } = setup();
    telegram.editMessageText.mockRejectedValue(new Error('message is not modified'));
    telegram.answerCallbackQuery.mockRejectedValue(new Error('query is too old'));
    await expect(handler.handle(query(`approve:${VIDEO_ID}`))).resolves.toBeUndefined();
    expect(publisher.publishDownload).toHaveBeenCalledTimes(1);
    expect(status()).toBe('queued');
  });
});
