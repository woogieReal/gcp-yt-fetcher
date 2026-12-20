import type { TelegramClient } from '../telegram/client.js';
import type { ChannelService } from './channel.service.js';
import type { FeedService } from './feed.service.js';
import type { VideoService } from './video.service.js';

export interface PollResult {
  /** 순회한 채널 수 */
  channels: number;
  /** 이번 폴링에서 승인 요청을 보낸 영상 수 */
  newVideos: number;
  /** 피드 조회에 실패해 건너뛴 채널 수 */
  failedChannels: number;
  /** 선점은 했으나 텔레그램 발송에 실패한 영상 수 (기록을 되돌려 다음 폴링에서 재시도) */
  failedNotifications: number;
}

export interface PollService {
  poll(): Promise<PollResult>;
}

export interface PollServiceDeps {
  channels: Pick<ChannelService, 'list' | 'updateTitle'>;
  videos: Pick<VideoService, 'claim' | 'release'>;
  feed: Pick<FeedService, 'fetchFeed'>;
  telegram: Pick<TelegramClient, 'sendVideoApproval'>;
}

/**
 * 등록된 채널의 최근 업로드(YouTube Data API)를 순차 조회해 신규 영상에 승인 요청을 보낸다.
 * 채널 목록 조회나 Firestore 기록 실패는 그대로 던져(→ 500) Scheduler가 재시도하게 한다.
 */
export function createPollService({ channels, videos, feed: feedService, telegram }: PollServiceDeps): PollService {
  return {
    async poll() {
      const result: PollResult = { channels: 0, newVideos: 0, failedChannels: 0, failedNotifications: 0 };
      const list = await channels.list();
      result.channels = list.length;

      // 개인 규모(수십 채널 이하)·30분 주기라 순차 조회만으로 요청 간격이 충분히 완만하다.
      for (const channel of list) {
        let feed;
        try {
          feed = await feedService.fetchFeed(channel.channelId);
        } catch (err) {
          result.failedChannels += 1;
          console.error(`poll: 채널 ${channel.channelId} 피드 조회 실패, 건너뜀: ${(err as Error).message}`);
          continue;
        }

        // /add 때 채널 조회가 일시 장애여서 채널 ID를 임시 제목으로 등록했다면 피드의 채널 제목으로 바꾼다.
        let channelTitle = channel.title;
        if ((!channelTitle || channelTitle === channel.channelId) && feed.title) {
          channelTitle = feed.title;
          try {
            await channels.updateTitle(channel.channelId, feed.title);
          } catch (err) {
            console.error(`poll: 채널 ${channel.channelId} 제목 갱신 실패: ${(err as Error).message}`);
          }
        }

        // 감시 시작 전 영상은 알리지 않는다. 채널 추가 직후 최근 15개가 한꺼번에 오는 것을 막고, Firestore 읽기도 아낀다.
        const candidates = feed.videos
          .filter((video) => video.publishedAt.getTime() >= channel.addedAt.getTime())
          .sort((a, b) => a.publishedAt.getTime() - b.publishedAt.getTime());

        for (const video of candidates) {
          if (!(await videos.claim(video))) continue;
          try {
            await telegram.sendVideoApproval(video, channelTitle);
            result.newVideos += 1;
          } catch (err) {
            result.failedNotifications += 1;
            console.error(`poll: 영상 ${video.videoId} 알림 실패, 다음 폴링에서 재시도: ${(err as Error).message}`);
            try {
              await videos.release(video.videoId);
            } catch (releaseErr) {
              console.error(`poll: 영상 ${video.videoId} 기록 되돌리기 실패 (수동 확인 필요): ${(releaseErr as Error).message}`);
            }
          }
        }
      }
      return result;
    },
  };
}
