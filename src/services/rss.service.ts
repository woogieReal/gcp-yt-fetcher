import axios, { type AxiosInstance } from 'axios';
import { XMLParser, XMLValidator } from 'fast-xml-parser';

/** RSS 피드의 영상 항목 하나. */
export interface FeedVideo {
  videoId: string;
  channelId: string;
  title: string;
  publishedAt: Date;
}

/** RSS 피드 한 개: 채널 제목과 최근 영상(최대 15개). */
export interface Feed {
  title: string;
  videos: FeedVideo[];
}

export interface RssService {
  /** 채널의 공개 RSS 피드를 가져온다. 실패하면 RssError를 던진다. */
  fetchFeed(channelId: string): Promise<Feed>;
}

export class RssError extends Error {
  override name = 'RssError';
  /** HTTP 상태 코드. 응답이 없었거나(네트워크 오류) 파싱 실패면 undefined. */
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }

  /** 채널이 없어 RSS가 존재하지 않는 경우(재시도해도 같은 결과). */
  get isNotFound(): boolean {
    return this.status === 404;
  }
}

const FEED_URL = 'https://www.youtube.com/feeds/videos.xml';

const parser = new XMLParser({
  ignoreAttributes: true,
  // 제목이 "2024"처럼 숫자로만 되어 있어도 문자열로 유지한다.
  parseTagValue: false,
  processEntities: true,
  htmlEntities: true,
  isArray: (_name, jpath) => jpath === 'feed.entry',
});

type RawEntry = Record<string, unknown>;

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** Atom 피드 XML을 채널 제목과 영상 목록으로 바꾼다. 필수 필드가 빠졌거나 날짜가 잘못된 항목은 건너뛴다. */
export function parseFeed(xml: string): Feed {
  if (XMLValidator.validate(xml) !== true) {
    throw new RssError('RSS 피드가 올바른 XML이 아닙니다');
  }
  const doc = parser.parse(xml) as { feed?: { title?: unknown; entry?: RawEntry[] } | string };
  if (doc.feed === undefined) {
    throw new RssError('RSS 피드에 feed 요소가 없습니다');
  }
  // 영상이 하나도 없는 채널은 <feed>에 entry가 없다.
  const entries = typeof doc.feed === 'object' ? (doc.feed.entry ?? []) : [];
  const title = typeof doc.feed === 'object' ? (text(doc.feed.title) ?? '') : '';

  const videos: FeedVideo[] = [];
  for (const entry of entries) {
    const videoId = text(entry['yt:videoId']);
    const channelId = text(entry['yt:channelId']);
    const title = text(entry.title);
    const published = text(entry.published);
    const publishedAt = published ? new Date(published) : undefined;
    if (!videoId || !channelId || !title || !publishedAt || Number.isNaN(publishedAt.getTime())) {
      continue;
    }
    videos.push({ videoId, channelId, title, publishedAt });
  }
  return { title, videos };
}

export interface RssServiceOptions {
  http?: Pick<AxiosInstance, 'get'>;
  /** 재시도 사이 대기 (ms). 테스트에서 0으로 바꾼다. */
  retryDelaysMs?: number[];
  sleep?: (ms: number) => Promise<void>;
}

/**
 * YouTube RSS는 같은 채널에도 503을 간헐적으로 돌려준다 (2026-12-20 확인: 연속 6회 중 4회 503).
 * 5xx·429·네트워크 오류는 간격을 늘려가며 재시도하고, 404(채널 없음) 등 4xx는 바로 실패한다.
 */
const DEFAULT_RETRY_DELAYS_MS = [500, 1500, 3000];

function isRetryable(status: number | undefined): boolean {
  return status === undefined || status === 429 || status >= 500;
}

export function createRssService({
  http = axios.create({ timeout: 10_000 }),
  retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}: RssServiceOptions = {}): RssService {
  async function fetchXml(channelId: string): Promise<string> {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await http.get<string>(FEED_URL, {
          params: { channel_id: channelId },
          responseType: 'text',
          // axios가 JSON 파싱을 시도하지 않도록 문자열 그대로 받는다.
          transformResponse: (data: unknown) => data,
        });
        return String(res.data);
      } catch (err) {
        const status = axios.isAxiosError(err) ? err.response?.status : undefined;
        const delay = retryDelaysMs[attempt];
        if (isRetryable(status) && delay !== undefined) {
          await sleep(delay);
          continue;
        }
        const label = status ?? (axios.isAxiosError(err) ? err.code : undefined) ?? 'none';
        const tries = attempt + 1;
        throw new RssError(`RSS 조회 실패 (status ${label}${tries > 1 ? `, ${tries}회 시도` : ''})`, status);
      }
    }
  }

  return {
    async fetchFeed(channelId) {
      return parseFeed(await fetchXml(channelId));
    },
  };
}
