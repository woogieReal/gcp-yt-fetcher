import { beforeEach, describe, expect, it, vi, type Mocked } from 'vitest';
import type { TelegramClient } from '../telegram/client.js';
import type { Channel, ChannelService } from './channel.service.js';
import { createPollService } from './poll.service.js';
import { FeedError, type FeedService, type FeedVideo } from './feed.service.js';
import type { VideoService } from './video.service.js';

const ADDED_AT = new Date('2026-12-10T00:00:00Z');

function channel(channelId: string, title = `title-${channelId}`): Channel {
  return { channelId, title, addedAt: ADDED_AT };
}

function video(videoId: string, channelId: string, publishedAt: string): FeedVideo {
  return { videoId, channelId, title: `video-${videoId}`, publishedAt: new Date(publishedAt) };
}

function setup(channelList: Channel[], feeds: Record<string, FeedVideo[] | Error>, existing: string[] = []) {
  const claimed = new Set(existing);
  const channels: Mocked<Pick<ChannelService, 'list' | 'updateTitle'>> = {
    list: vi.fn<ChannelService['list']>().mockResolvedValue(channelList),
    updateTitle: vi.fn<ChannelService['updateTitle']>().mockResolvedValue(),
  };
  const videos: Mocked<Pick<VideoService, 'claim' | 'release'>> = {
    claim: vi.fn<VideoService['claim']>(async (v) => {
      if (claimed.has(v.videoId)) return false;
      claimed.add(v.videoId);
      return true;
    }),
    release: vi.fn<VideoService['release']>(async (id) => {
      claimed.delete(id);
    }),
  };
  const feed: Mocked<Pick<FeedService, 'fetchFeed'>> = {
    fetchFeed: vi.fn<FeedService['fetchFeed']>(async (id) => {
      const feed = feeds[id];
      if (feed instanceof Error) throw feed;
      return { title: `title-${id}`, videos: feed ?? [] };
    }),
  };
  const telegram: Mocked<Pick<TelegramClient, 'sendVideoApproval'>> = {
    sendVideoApproval: vi.fn<TelegramClient['sendVideoApproval']>().mockResolvedValue(),
  };
  const service = createPollService({ channels, videos, feed, telegram });
  return { service, channels, videos, feed, telegram };
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('createPollService', () => {
  it('신규 영상만 발송하고 이미 기록된 영상은 제외한다', async () => {
    const { service, telegram } = setup(
      [channel('UC1')],
      { UC1: [video('new1', 'UC1', '2026-12-15T00:00:00Z'), video('old1', 'UC1', '2026-12-14T00:00:00Z')] },
      ['old1'],
    );
    const result = await service.poll();
    expect(result).toEqual({ channels: 1, newVideos: 1, failedChannels: 0, failedNotifications: 0 });
    expect(telegram.sendVideoApproval).toHaveBeenCalledTimes(1);
    expect(telegram.sendVideoApproval).toHaveBeenCalledWith(expect.objectContaining({ videoId: 'new1' }), 'title-UC1');
  });

  it('채널 addedAt 이전에 게시된 영상은 기록 조회조차 하지 않는다', async () => {
    const { service, videos, telegram } = setup([channel('UC1')], {
      UC1: [video('before', 'UC1', '2026-12-09T23:59:59Z'), video('after', 'UC1', '2026-12-10T00:00:00Z')],
    });
    await service.poll();
    expect(videos.claim).toHaveBeenCalledTimes(1);
    expect(videos.claim).toHaveBeenCalledWith(expect.objectContaining({ videoId: 'after' }));
    expect(telegram.sendVideoApproval).toHaveBeenCalledTimes(1);
  });

  it('신규 영상은 게시 시각이 빠른 순서로 발송한다', async () => {
    const { service, telegram } = setup([channel('UC1')], {
      UC1: [video('later', 'UC1', '2026-12-15T00:00:00Z'), video('earlier', 'UC1', '2026-12-12T00:00:00Z')],
    });
    await service.poll();
    expect(telegram.sendVideoApproval.mock.calls.map(([v]) => v.videoId)).toEqual(['earlier', 'later']);
  });

  it('피드 조회에 실패한 채널만 건너뛰고 나머지 채널은 계속 처리한다', async () => {
    const { service, telegram } = setup([channel('UC1'), channel('UC2'), channel('UC3')], {
      UC1: [video('a', 'UC1', '2026-12-15T00:00:00Z')],
      UC2: new FeedError('YouTube API playlistItems 실패 (status 404, playlistNotFound)', 404),
      UC3: [video('c', 'UC3', '2026-12-15T00:00:00Z')],
    });
    const result = await service.poll();
    expect(result).toEqual({ channels: 3, newVideos: 2, failedChannels: 1, failedNotifications: 0 });
    expect(telegram.sendVideoApproval.mock.calls.map(([v]) => v.videoId)).toEqual(['a', 'c']);
  });

  it('발송에 실패하면 기록을 되돌려 다음 폴링에서 다시 발송한다', async () => {
    const { service, videos, telegram } = setup([channel('UC1')], {
      UC1: [video('a', 'UC1', '2026-12-15T00:00:00Z')],
    });
    telegram.sendVideoApproval.mockRejectedValueOnce(new Error('sendMessage 실패 (status 502)'));

    expect(await service.poll()).toEqual({ channels: 1, newVideos: 0, failedChannels: 0, failedNotifications: 1 });
    expect(videos.release).toHaveBeenCalledWith('a');

    expect(await service.poll()).toMatchObject({ newVideos: 1, failedNotifications: 0 });
    expect(telegram.sendVideoApproval).toHaveBeenCalledTimes(2);
  });

  it('같은 영상으로 다시 폴링하면 중복 발송하지 않는다', async () => {
    const { service, telegram } = setup([channel('UC1')], { UC1: [video('a', 'UC1', '2026-12-15T00:00:00Z')] });
    await service.poll();
    expect(await service.poll()).toMatchObject({ newVideos: 0 });
    expect(telegram.sendVideoApproval).toHaveBeenCalledTimes(1);
  });

  it('채널 목록 조회 실패는 그대로 던진다 (→ 500, Scheduler 재시도)', async () => {
    const { service, channels, feed } = setup([], {});
    channels.list.mockRejectedValue(new Error('firestore unavailable'));
    await expect(service.poll()).rejects.toThrow('firestore unavailable');
    expect(feed.fetchFeed).not.toHaveBeenCalled();
  });

  it('임시 제목(채널 ID)으로 등록된 채널은 피드의 채널 제목으로 갱신하고 알림에도 쓴다', async () => {
    const { service, channels, telegram } = setup([channel('UC1', 'UC1')], {
      UC1: [video('a', 'UC1', '2026-12-15T00:00:00Z')],
    });
    await service.poll();
    expect(channels.updateTitle).toHaveBeenCalledWith('UC1', 'title-UC1');
    expect(telegram.sendVideoApproval).toHaveBeenCalledWith(expect.objectContaining({ videoId: 'a' }), 'title-UC1');
  });

  it('제목이 이미 있으면 갱신하지 않고, 갱신 실패는 폴링을 막지 않는다', async () => {
    const ok = setup([channel('UC1')], {});
    await ok.service.poll();
    expect(ok.channels.updateTitle).not.toHaveBeenCalled();

    const failing = setup([channel('UC2', '')], { UC2: [video('b', 'UC2', '2026-12-15T00:00:00Z')] });
    failing.channels.updateTitle.mockRejectedValue(new Error('firestore down'));
    expect(await failing.service.poll()).toMatchObject({ newVideos: 1 });
  });

  it('채널이 없으면 아무것도 하지 않는다', async () => {
    const { service, feed } = setup([], {});
    expect(await service.poll()).toEqual({ channels: 0, newVideos: 0, failedChannels: 0, failedNotifications: 0 });
    expect(feed.fetchFeed).not.toHaveBeenCalled();
  });
});
