import { beforeEach, describe, expect, it, vi, type Mocked } from 'vitest';
import { ResolveError, type ChannelResolver } from '../services/channel-resolver.service.js';
import type { Channel, ChannelService } from '../services/channel.service.js';
import type { PublishService } from '../services/pubsub.service.js';
import { FeedError, type FeedService } from '../services/feed.service.js';
import type { TelegramClient } from './client.js';
import { createCommandHandler, HELP_TEXT } from './commands.js';

const CH = 'UC_x5XG1OV2P6uZZ5FSM9Ttw';

function setup(existing: Channel[] = []) {
  const store = new Map(existing.map((c) => [c.channelId, c]));
  const channels: Mocked<ChannelService> = {
    list: vi.fn(async () => [...store.values()].sort((a, b) => a.addedAt.getTime() - b.addedAt.getTime())),
    add: vi.fn(async ({ channelId, title }) => {
      if (store.has(channelId)) return false;
      store.set(channelId, { channelId, title, addedAt: new Date() });
      return true;
    }),
    remove: vi.fn(async (id) => store.delete(id)),
    updateTitle: vi.fn<ChannelService['updateTitle']>().mockResolvedValue(),
  };
  const resolver: Mocked<ChannelResolver> = {
    resolveChannelId: vi.fn<ChannelResolver['resolveChannelId']>().mockResolvedValue(CH),
    resolveVideo: vi
      .fn<ChannelResolver['resolveVideo']>()
      .mockImplementation(async (videoId) => ({ videoId, channelId: CH, title: 'Video title' })),
  };
  const feed: Mocked<Pick<FeedService, 'getChannel' | 'getVideo'>> = {
    getChannel: vi.fn<FeedService['getChannel']>().mockResolvedValue({ title: 'Google for Developers' }),
    getVideo: vi.fn<FeedService['getVideo']>().mockResolvedValue({ title: 'Video title', channelId: CH }),
  };
  const publisher: Mocked<PublishService> = {
    publishDownload: vi.fn<PublishService['publishDownload']>().mockResolvedValue('msg-1'),
  };
  const telegram: Mocked<Pick<TelegramClient, 'sendMessage'>> = {
    sendMessage: vi.fn<TelegramClient['sendMessage']>().mockResolvedValue(),
  };
  const handler = createCommandHandler({ channels, resolver, feed, publisher, telegram });
  const lastReply = () => telegram.sendMessage.mock.calls.at(-1)?.[0];
  return { handler, channels, resolver, feed, publisher, telegram, lastReply, store };
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('/add', () => {
  it.each([
    ['@handle', '@GoogleDevelopers', { kind: 'channelPage', path: '/@GoogleDevelopers' }],
    ['채널 URL', `https://www.youtube.com/channel/${CH}`, { kind: 'channel', channelId: CH }],
    ['/c/ URL', 'https://www.youtube.com/c/GoogleDevelopers', { kind: 'channelPage', path: '/c/GoogleDevelopers' }],
    ['/user/ URL', 'https://www.youtube.com/user/GoogleDevelopers', { kind: 'channelPage', path: '/user/GoogleDevelopers' }],
  ])('%s에서 채널 ID를 찾아 YouTube API 채널 제목으로 등록한다', async (_name, input, target) => {
    const { handler, channels, resolver, feed, lastReply } = setup();
    await handler.handle(`/add ${input}`);
    expect(resolver.resolveChannelId).toHaveBeenCalledWith(target);
    expect(feed.getChannel).toHaveBeenCalledWith(CH);
    expect(channels.add).toHaveBeenCalledWith({ channelId: CH, title: 'Google for Developers' });
    expect(lastReply()).toContain('✅ 감시 채널 추가: Google for Developers');
  });

  it('/add@봇이름 형태도 처리한다', async () => {
    const { handler, channels } = setup();
    await handler.handle('/add@woogie_watchmelater_bot @GoogleDevelopers');
    expect(channels.add).toHaveBeenCalled();
  });

  it('이미 등록된 채널은 안내만 한다', async () => {
    const { handler, lastReply } = setup([{ channelId: CH, title: 'Google for Developers', addedAt: new Date() }]);
    await handler.handle(`/add ${CH}`);
    expect(lastReply()).toBe('ℹ️ 이미 감시 중인 채널입니다: Google for Developers');
  });

  it('인자가 없거나 인식할 수 없는 주소면 안내하고 조회하지 않는다', async () => {
    const { handler, resolver, lastReply } = setup();
    await handler.handle('/add');
    expect(lastReply()).toContain('사용법: /add');
    await handler.handle('/add https://example.com/foo');
    expect(lastReply()).toContain('⚠️ 인식할 수 없는 주소');
    expect(resolver.resolveChannelId).not.toHaveBeenCalled();
  });

  it('채널 ID를 찾지 못하면 /channel/UC 형태로 우회하라고 안내한다', async () => {
    const { handler, resolver, channels, lastReply } = setup();
    resolver.resolveChannelId.mockRejectedValue(new ResolveError('존재하지 않는 채널 또는 영상입니다'));
    await handler.handle('/add @nope');
    expect(lastReply()).toContain('⚠️ 채널을 찾지 못했습니다');
    expect(lastReply()).toContain('https://www.youtube.com/channel/UC');
    expect(channels.add).not.toHaveBeenCalled();
  });

  it('YouTube API에 없는 채널은 등록하지 않는다', async () => {
    const { handler, feed, channels, lastReply } = setup();
    feed.getChannel.mockResolvedValue(undefined);
    await handler.handle(`/add ${CH}`);
    expect(lastReply()).toBe(`⚠️ 존재하지 않는 채널이라 등록하지 않았습니다 (${CH}).`);
    expect(channels.add).not.toHaveBeenCalled();
  });

  it('YouTube API 일시 장애(503 등)면 채널 ID를 임시 제목으로 등록하고 안내한다', async () => {
    const { handler, feed, channels, lastReply } = setup();
    feed.getChannel.mockRejectedValue(new FeedError('YouTube API channels 실패 (status 503, 4회 시도)', 503));
    await handler.handle('/add https://youtu.be/dQw4w9WgXcQ');
    expect(channels.add).toHaveBeenCalledWith({ channelId: CH, title: CH });
    expect(lastReply()).toContain(`✅ 감시 채널 추가: ${CH}`);
    expect(lastReply()).toContain('채널명은 다음 폴링 때 갱신됩니다');
  });

  it('예상하지 못한 오류(Firestore 등)는 그대로 던진다 (webhook이 오류 안내)', async () => {
    const { handler, channels } = setup();
    channels.add.mockRejectedValue(new Error('firestore down'));
    await expect(handler.handle(`/add ${CH}`)).rejects.toThrow('firestore down');
  });
});

describe('/list', () => {
  it('채널이 없으면 안내한다', async () => {
    const { handler, lastReply } = setup();
    await handler.handle('/list');
    expect(lastReply()).toBe('등록된 채널이 없습니다. /add 로 추가하세요.');
  });

  it('등록 순서대로 번호를 붙여 보여준다', async () => {
    const { handler, lastReply } = setup([
      { channelId: 'UC2', title: 'Second', addedAt: new Date('2026-12-02') },
      { channelId: 'UC1', title: 'First', addedAt: new Date('2026-12-01') },
    ]);
    await handler.handle('/list');
    expect(lastReply()).toBe('📋 감시 중인 채널 (2)\n1. First\n2. Second');
  });
});

describe('/remove', () => {
  const existing = [
    { channelId: 'UC1', title: 'First', addedAt: new Date('2026-12-01') },
    { channelId: 'UC2', title: 'Second Channel', addedAt: new Date('2026-12-02') },
  ];

  it('/list 번호로 제외한다', async () => {
    const { handler, channels, lastReply } = setup(existing);
    await handler.handle('/remove 2');
    expect(channels.remove).toHaveBeenCalledWith('UC2');
    expect(lastReply()).toBe('🗑️ 감시 채널 제외: Second Channel');
  });

  it('채널명(대소문자 무시)이나 채널 ID로 제외한다', async () => {
    const { handler, channels } = setup(existing);
    await handler.handle('/remove second channel');
    expect(channels.remove).toHaveBeenCalledWith('UC2');
    await handler.handle('/remove UC1');
    expect(channels.remove).toHaveBeenCalledWith('UC1');
  });

  it('없는 번호·이름이면 안내한다', async () => {
    const { handler, channels, lastReply } = setup(existing);
    for (const arg of ['3', '0', 'Nope']) {
      await handler.handle(`/remove ${arg}`);
      expect(lastReply()).toBe('⚠️ 해당 채널을 찾지 못했습니다. /list 로 번호를 확인하세요.');
    }
    expect(channels.remove).not.toHaveBeenCalled();
  });

  it('인자가 없으면 사용법을 안내한다', async () => {
    const { handler, lastReply } = setup(existing);
    await handler.handle('/remove');
    expect(lastReply()).toContain('사용법: /remove');
  });
});

describe('/add <영상 URL>', () => {
  it('YouTube API(videos.list)로 업로드 채널을 찾아 등록하고 페이지는 조회하지 않는다', async () => {
    const { handler, channels, resolver, feed } = setup();
    await handler.handle('/add https://youtu.be/Qk0JZ5ca6oU');
    expect(feed.getVideo).toHaveBeenCalledWith('Qk0JZ5ca6oU');
    expect(resolver.resolveChannelId).not.toHaveBeenCalled();
    expect(channels.add).toHaveBeenCalledWith({ channelId: CH, title: 'Google for Developers' });
  });

  it('API에 없는 영상(삭제·비공개)이면 채널을 찾지 못했다고 안내한다', async () => {
    const { handler, channels, feed, lastReply } = setup();
    feed.getVideo.mockResolvedValue(undefined);
    await handler.handle('/add https://youtu.be/Qk0JZ5ca6oU');
    expect(lastReply()).toContain('⚠️ 채널을 찾지 못했습니다: 존재하지 않거나 비공개인 영상입니다');
    expect(channels.add).not.toHaveBeenCalled();
  });

  it('API 장애면 영상 페이지 파싱으로 대체한다', async () => {
    const { handler, channels, resolver, feed } = setup();
    feed.getVideo.mockRejectedValue(new FeedError('YouTube API videos 실패 (status 503, 4회 시도)', 503));
    await handler.handle('/add https://youtu.be/Qk0JZ5ca6oU');
    expect(resolver.resolveChannelId).toHaveBeenCalledWith({ kind: 'video', videoId: 'Qk0JZ5ca6oU' });
    expect(channels.add).toHaveBeenCalled();
  });
});

describe('영상 링크 단독 전송', () => {
  it('승인 절차 없이 YouTube API 제목·채널로 바로 발행하고 대기열 등록을 알린다', async () => {
    const { handler, publisher, channels, resolver, feed, lastReply } = setup();
    await handler.handle('https://www.youtube.com/watch?v=Qk0JZ5ca6oU');
    expect(feed.getVideo).toHaveBeenCalledWith('Qk0JZ5ca6oU');
    expect(resolver.resolveVideo).not.toHaveBeenCalled();
    expect(publisher.publishDownload).toHaveBeenCalledWith({ videoId: 'Qk0JZ5ca6oU', channelId: CH, title: 'Video title' });
    expect(channels.add).not.toHaveBeenCalled();
    expect(lastReply()).toBe('⏳ 다운로드 대기열 등록 완료\nVideo title\nhttps://www.youtube.com/watch?v=Qk0JZ5ca6oU');
  });

  it('API 장애면 videoId만으로 발행한다 (다운로드는 워커의 yt-dlp가 메타데이터를 가져옴)', async () => {
    const { handler, feed, publisher } = setup();
    feed.getVideo.mockRejectedValue(new FeedError('YouTube API videos 실패 (status 503, 4회 시도)', 503));
    await handler.handle('https://youtu.be/Qk0JZ5ca6oU');
    expect(publisher.publishDownload).toHaveBeenCalledWith({ videoId: 'Qk0JZ5ca6oU', channelId: '', title: 'Qk0JZ5ca6oU' });
  });

  it('API에 없는 영상(삭제·비공개)은 발행하지 않고 안내한다', async () => {
    const { handler, feed, publisher, lastReply } = setup();
    feed.getVideo.mockResolvedValue(undefined);
    await handler.handle('https://youtu.be/Qk0JZ5ca6oU');
    expect(publisher.publishDownload).not.toHaveBeenCalled();
    expect(lastReply()).toBe('⚠️ 존재하지 않거나 비공개인 영상이라 대기열에 넣지 않았습니다.\nhttps://www.youtube.com/watch?v=Qk0JZ5ca6oU');
  });

  it('발행 실패는 그대로 던진다 (webhook이 오류 안내)', async () => {
    const { handler, publisher } = setup();
    publisher.publishDownload.mockRejectedValue(new Error('pubsub down'));
    await expect(handler.handle('https://youtu.be/Qk0JZ5ca6oU')).rejects.toThrow('pubsub down');
  });

  it('채널 링크만 보내면 /add 사용을 안내하고 등록하지 않는다', async () => {
    const { handler, channels, publisher, lastReply } = setup();
    await handler.handle('@GoogleDevelopers');
    expect(lastReply()).toBe('채널을 감시 목록에 추가하려면 /add @GoogleDevelopers 로 보내주세요.');
    expect(channels.add).not.toHaveBeenCalled();
    expect(publisher.publishDownload).not.toHaveBeenCalled();
  });

  it('링크와 다른 글이 섞여 있으면 발행하지 않고 도움말을 보낸다', async () => {
    const { handler, publisher, lastReply } = setup();
    await handler.handle('이거 봐 https://youtu.be/Qk0JZ5ca6oU');
    expect(publisher.publishDownload).not.toHaveBeenCalled();
    expect(lastReply()).toBe(HELP_TEXT);
  });
});

describe('그 밖의 입력', () => {
  it.each(['/start', '/help', '/unknown', '안녕'])('%s → 도움말', async (text) => {
    const { handler, lastReply } = setup();
    await handler.handle(text);
    expect(lastReply()).toBe(HELP_TEXT);
  });
});
