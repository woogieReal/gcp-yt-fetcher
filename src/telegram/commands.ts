import {
  parseYoutubeInput,
  ResolveError,
  type ChannelResolver,
  type VideoInfo,
} from '../services/channel-resolver.service.js';
import type { ChannelService } from '../services/channel.service.js';
import type { PublishService } from '../services/pubsub.service.js';
import { FeedError, type FeedService } from '../services/feed.service.js';
import { videoUrl, type TelegramClient } from './client.js';

export const HELP_TEXT = [
  '사용법',
  '/add <채널 URL, @핸들 또는 영상 URL> - 감시 채널 추가',
  '/list - 감시 중인 채널 목록',
  '/remove <번호 또는 채널명> - 감시 채널 제외',
  '',
  '영상 링크만 보내면 승인 절차 없이 바로 다운로드 대기열에 추가합니다.',
].join('\n');

export interface CommandHandler {
  /** 허용된 채팅에서 온 텍스트 메시지를 처리하고 결과를 답장한다. */
  handle(text: string): Promise<void>;
}

export interface CommandDeps {
  channels: ChannelService;
  resolver: ChannelResolver;
  feed: Pick<FeedService, 'getChannel' | 'getVideo'>;
  publisher: PublishService;
  telegram: Pick<TelegramClient, 'sendMessage'>;
}

export function createCommandHandler({ channels, resolver, feed, publisher, telegram }: CommandDeps): CommandHandler {
  const reply = (text: string) => telegram.sendMessage(text);

  async function add(arg: string): Promise<void> {
    if (!arg) {
      await reply('사용법: /add <채널 URL, @핸들 또는 영상 URL>');
      return;
    }
    const target = parseYoutubeInput(arg);
    if (!target) {
      await reply('⚠️ 인식할 수 없는 주소입니다. 채널 URL, @핸들 또는 영상 URL을 보내주세요.');
      return;
    }

    let channelId: string;
    try {
      channelId = target.kind === 'video' ? await channelIdOfVideo(target.videoId) : await resolver.resolveChannelId(target);
    } catch (err) {
      if (!(err instanceof ResolveError)) throw err;
      await reply(
        `⚠️ 채널을 찾지 못했습니다: ${err.message}\nhttps://www.youtube.com/channel/UC... 형태의 주소로 다시 시도해 보세요.`,
      );
      return;
    }

    // 채널 존재와 제목은 YouTube Data API(channels.list)로 확인한다. 없는 채널은 감시할 수 없으므로 등록하지 않는다.
    // API 일시 장애는 재시도 후에도 실패하면 채널 ID를 임시 제목으로 등록하고, 다음 폴링에서 갱신한다.
    let title = channelId;
    let titlePending = false;
    try {
      const channel = await feed.getChannel(channelId);
      if (!channel) {
        await reply(`⚠️ 존재하지 않는 채널이라 등록하지 않았습니다 (${channelId}).`);
        return;
      }
      title = channel.title || channelId;
    } catch (err) {
      if (!(err instanceof FeedError)) throw err;
      console.error(`webhook: 채널 ${channelId} 조회 실패, 임시 제목으로 등록: ${err.message}`);
      titlePending = true;
    }

    if (await channels.add({ channelId, title })) {
      const note = titlePending ? '\n(YouTube 조회 일시 오류로 채널명은 다음 폴링 때 갱신됩니다)' : '';
      await reply(`✅ 감시 채널 추가: ${title}\n지금 이후 올라오는 영상부터 알려드립니다.${note}`);
    } else {
      await reply(`ℹ️ 이미 감시 중인 채널입니다: ${title}`);
    }
  }

  async function list(): Promise<void> {
    const all = await channels.list();
    if (all.length === 0) {
      await reply('등록된 채널이 없습니다. /add 로 추가하세요.');
      return;
    }
    const lines = all.map((c, i) => `${i + 1}. ${c.title || c.channelId}`);
    await reply([`📋 감시 중인 채널 (${all.length})`, ...lines].join('\n'));
  }

  async function remove(arg: string): Promise<void> {
    if (!arg) {
      await reply('사용법: /remove <번호 또는 채널명> (/list 로 번호 확인)');
      return;
    }
    const all = await channels.list();
    const index = /^\d+$/.test(arg) ? Number(arg) - 1 : -1;
    const lower = arg.toLowerCase();
    const target =
      index >= 0 ? all[index] : all.find((c) => c.title.toLowerCase() === lower || c.channelId === arg);
    if (!target || !(await channels.remove(target.channelId))) {
      await reply('⚠️ 해당 채널을 찾지 못했습니다. /list 로 번호를 확인하세요.');
      return;
    }
    await reply(`🗑️ 감시 채널 제외: ${target.title || target.channelId}`);
  }

  /**
   * 영상의 업로드 채널 ID. YouTube Data API(videos.list)를 우선하고, API 장애일 때만 영상 페이지 파싱으로 대체한다.
   * API에 없는 영상(삭제·비공개)은 ResolveError.
   */
  async function channelIdOfVideo(videoId: string): Promise<string> {
    try {
      const video = await feed.getVideo(videoId);
      if (!video?.channelId) throw new ResolveError('존재하지 않거나 비공개인 영상입니다');
      return video.channelId;
    } catch (err) {
      if (!(err instanceof FeedError)) throw err;
      console.error(`webhook: 영상 ${videoId} API 조회 실패, 페이지 파싱으로 대체: ${err.message}`);
      return resolver.resolveChannelId({ kind: 'video', videoId });
    }
  }

  async function enqueueVideo(videoId: string): Promise<void> {
    // 제목·채널은 YouTube Data API(videos.list)로 가져온다. API 장애면 videoId만으로 발행한다
    // (워커의 yt-dlp가 메타데이터를 직접 가져오므로 다운로드에는 지장이 없다).
    let info: VideoInfo = { videoId };
    try {
      const video = await feed.getVideo(videoId);
      if (!video) {
        await reply(`⚠️ 존재하지 않거나 비공개인 영상이라 대기열에 넣지 않았습니다.\n${videoUrl(videoId)}`);
        return;
      }
      info = { videoId, title: video.title, channelId: video.channelId };
    } catch (err) {
      if (!(err instanceof FeedError)) throw err;
      console.error(`webhook: 영상 ${videoId} 정보 조회 실패, videoId만으로 발행: ${err.message}`);
    }
    const title = info.title || videoId;
    await publisher.publishDownload({ videoId, channelId: info.channelId ?? '', title });
    await reply(`⏳ 다운로드 대기열 등록 완료\n${title}\n${videoUrl(videoId)}`);
  }

  return {
    async handle(rawText) {
      const text = rawText.trim();
      const command = /^\/([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text);
      if (command) {
        const name = command[1]!.toLowerCase();
        const arg = (command[2] ?? '').trim();
        if (name === 'add') return add(arg);
        if (name === 'list') return list();
        if (name === 'remove') return remove(arg);
        return reply(HELP_TEXT);
      }

      // 명령어 없이 링크 하나만 보낸 경우
      const target = /\s/.test(text) ? undefined : parseYoutubeInput(text);
      if (target?.kind === 'video') return enqueueVideo(target.videoId);
      if (target) return reply(`채널을 감시 목록에 추가하려면 /add ${text} 로 보내주세요.`);
      return reply(HELP_TEXT);
    },
  };
}
