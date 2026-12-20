import axios, { type AxiosInstance } from 'axios';

/**
 * 신규 영상 감지 소스: YouTube Data API v3.
 * 공개 RSS(videos.xml)는 2026-12-20 기준 요청의 70~80%가 503이어서 공식 API로 교체했다 (task 7).
 * - 영상 목록: 채널의 일반 영상 재생목록(UULF…)을 playlistItems.list로 조회 (1유닛). 쇼츠는 알리지 않는다 (task 9).
 *   UULF·UUSH는 비공식 재생목록이라, UULF가 404면(쇼츠 전용 채널이거나 동작 변경) 업로드 목록(UU…)에서
 *   쇼츠 목록(UUSH…)에 든 영상을 뺀다 (3유닛). UUSH도 404면(쇼츠가 없는 채널) UU를 그대로 쓴다.
 * - 채널 확인: channels.list (1유닛)
 * - 영상 확인: videos.list (1유닛) — 영상 링크 단독 전송·`/add <영상 URL>`. Cloud Run(GCP IP)이 받는 영상 페이지는
 *   로컬과 구조가 달라 제목을 신뢰할 수 없었다 (task 8 운영 검증)
 */

/** 피드의 영상 항목 하나. */
export interface FeedVideo {
  videoId: string;
  channelId: string;
  title: string;
  publishedAt: Date;
}

/** 채널 제목과 최근 영상. */
export interface Feed {
  title: string;
  videos: FeedVideo[];
}

export interface FeedService {
  /** 채널의 최근 업로드 영상(최대 15개, 쇼츠 제외)을 가져온다. 실패하면 FeedError. */
  fetchFeed(channelId: string): Promise<Feed>;
  /** 채널이 있으면 제목을, 없으면 undefined를 반환한다. 조회 자체가 실패하면 FeedError. */
  getChannel(channelId: string): Promise<{ title: string } | undefined>;
  /** 영상이 있으면 제목과 업로드 채널 ID를, 없으면(삭제·비공개) undefined를 반환한다. 조회 자체가 실패하면 FeedError. */
  getVideo(videoId: string): Promise<{ title: string; channelId: string } | undefined>;
}

export class FeedError extends Error {
  override name = 'FeedError';
  /** HTTP 상태 코드. 응답이 없었으면(네트워크 오류) undefined. */
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }

  /** 채널(업로드 재생목록)이 없는 경우 — 재시도해도 같은 결과. */
  get isNotFound(): boolean {
    return this.status === 404;
  }
}

const API_BASE = 'https://www.googleapis.com/youtube/v3';
const MAX_RESULTS = 15;
const DEFAULT_RETRY_DELAYS_MS = [500, 1500, 3000];

/** 채널 ID(UC…)에서 파생되는 재생목록 접두어. UU: 전체 업로드, UULF: 일반 영상(쇼츠·라이브 제외), UUSH: 쇼츠. */
export type PlaylistKind = 'UU' | 'UULF' | 'UUSH';

/** 채널 ID(UC…)의 재생목록 ID. 기본은 전체 업로드 재생목록(UU…). */
export function uploadsPlaylistId(channelId: string, kind: PlaylistKind = 'UU'): string {
  return `${kind}${channelId.slice(2)}`;
}

interface PlaylistItem {
  snippet?: { title?: unknown; channelTitle?: unknown; channelId?: unknown };
  contentDetails?: { videoId?: unknown; videoPublishedAt?: unknown };
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** playlistItems.list 응답을 Feed로 바꾼다. 비공개·삭제 영상(videoPublishedAt 없음)은 건너뛴다. */
export function parsePlaylistItems(channelId: string, data: unknown): Feed {
  const items = ((data as { items?: unknown })?.items ?? []) as PlaylistItem[];
  let title = '';
  const videos: FeedVideo[] = [];
  for (const item of Array.isArray(items) ? items : []) {
    title ||= text(item.snippet?.channelTitle) ?? '';
    const videoId = text(item.contentDetails?.videoId);
    const videoTitle = text(item.snippet?.title);
    const published = text(item.contentDetails?.videoPublishedAt);
    const publishedAt = published ? new Date(published) : undefined;
    if (!videoId || !videoTitle || !publishedAt || Number.isNaN(publishedAt.getTime())) continue;
    videos.push({ videoId, channelId, title: videoTitle, publishedAt });
  }
  return { title, videos };
}

function isRetryable(status: number | undefined): boolean {
  return status === undefined || status === 429 || status >= 500;
}

export interface FeedServiceOptions {
  apiKey: string;
  http?: Pick<AxiosInstance, 'get'>;
  /** 재시도 사이 대기 (ms). 테스트에서 줄인다. */
  retryDelaysMs?: number[];
  sleep?: (ms: number) => Promise<void>;
}

export function createYoutubeFeedService({
  apiKey,
  http = axios.create({ timeout: 10_000 }),
  retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}: FeedServiceOptions): FeedService {
  async function call(path: string, params: Record<string, string | number>): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      try {
        // 키는 쿼리 파라미터 대신 헤더로 보내 URL·에러 객체·로그에 남지 않게 한다.
        const res = await http.get(`${API_BASE}/${path}`, { params, headers: { 'X-Goog-Api-Key': apiKey } });
        return res.data;
      } catch (err) {
        const status = axios.isAxiosError(err) ? err.response?.status : undefined;
        const delay = retryDelaysMs[attempt];
        if (isRetryable(status) && delay !== undefined) {
          await sleep(delay);
          continue;
        }
        const reason = axios.isAxiosError(err)
          ? ((err.response?.data as { error?: { errors?: { reason?: string }[] } } | undefined)?.error?.errors?.[0]?.reason ??
            err.code)
          : undefined;
        const label = status ?? 'none';
        const tries = attempt + 1;
        throw new FeedError(
          `YouTube API ${path} 실패 (status ${label}${reason ? `, ${reason}` : ''}${tries > 1 ? `, ${tries}회 시도` : ''})`,
          status,
        );
      }
    }
  }

  function playlist(channelId: string, kind: PlaylistKind): Promise<unknown> {
    return call('playlistItems', {
      part: 'snippet,contentDetails',
      playlistId: uploadsPlaylistId(channelId, kind),
      maxResults: MAX_RESULTS,
    });
  }

  return {
    async fetchFeed(channelId) {
      try {
        return parsePlaylistItems(channelId, await playlist(channelId, 'UULF'));
      } catch (err) {
        if (!(err instanceof FeedError && err.isNotFound)) throw err;
      }
      // UU가 404면 채널 자체가 없는 것이므로 isNotFound FeedError를 그대로 던진다.
      const feed = parsePlaylistItems(channelId, await playlist(channelId, 'UU'));
      let shorts: Set<string>;
      try {
        shorts = new Set(parsePlaylistItems(channelId, await playlist(channelId, 'UUSH')).videos.map((v) => v.videoId));
      } catch (err) {
        if (!(err instanceof FeedError && err.isNotFound)) throw err;
        shorts = new Set();
      }
      console.warn(`feed: 채널 ${channelId}의 UULF 재생목록이 없어 UU에서 쇼츠 ${shorts.size}개를 제외해 대체`);
      return { title: feed.title, videos: feed.videos.filter((v) => !shorts.has(v.videoId)) };
    },
    async getChannel(channelId) {
      const data = (await call('channels', { part: 'snippet', id: channelId })) as {
        items?: { snippet?: { title?: unknown } }[];
      };
      const item = data?.items?.[0];
      if (!item) return undefined;
      return { title: text(item.snippet?.title) ?? '' };
    },
    async getVideo(videoId) {
      const data = (await call('videos', { part: 'snippet', id: videoId })) as {
        items?: { snippet?: { title?: unknown; channelId?: unknown } }[];
      };
      const item = data?.items?.[0];
      if (!item) return undefined;
      return { title: text(item.snippet?.title) ?? '', channelId: text(item.snippet?.channelId) ?? '' };
    },
  };
}
