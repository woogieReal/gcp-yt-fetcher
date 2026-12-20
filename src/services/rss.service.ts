import axios, { type AxiosInstance } from 'axios';
import { XMLParser, XMLValidator } from 'fast-xml-parser';

/** RSS 피드의 영상 항목 하나. */
export interface FeedVideo {
  videoId: string;
  channelId: string;
  title: string;
  publishedAt: Date;
}

export interface RssService {
  /** 채널의 공개 RSS 피드에서 최근 영상(최대 15개)을 가져온다. 실패하면 RssError를 던진다. */
  fetchFeed(channelId: string): Promise<FeedVideo[]>;
}

export class RssError extends Error {
  override name = 'RssError';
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

/** Atom 피드 XML을 영상 목록으로 바꾼다. 필수 필드가 빠졌거나 날짜가 잘못된 항목은 건너뛴다. */
export function parseFeed(xml: string): FeedVideo[] {
  if (XMLValidator.validate(xml) !== true) {
    throw new RssError('RSS 피드가 올바른 XML이 아닙니다');
  }
  const doc = parser.parse(xml) as { feed?: { entry?: RawEntry[] } | string };
  if (doc.feed === undefined) {
    throw new RssError('RSS 피드에 feed 요소가 없습니다');
  }
  // 영상이 하나도 없는 채널은 <feed>에 entry가 없다.
  const entries = typeof doc.feed === 'object' ? (doc.feed.entry ?? []) : [];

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
  return videos;
}

export interface RssServiceOptions {
  http?: Pick<AxiosInstance, 'get'>;
}

export function createRssService({ http = axios.create({ timeout: 10_000 }) }: RssServiceOptions = {}): RssService {
  return {
    async fetchFeed(channelId) {
      let xml: string;
      try {
        const res = await http.get<string>(FEED_URL, {
          params: { channel_id: channelId },
          responseType: 'text',
          // axios가 JSON 파싱을 시도하지 않도록 문자열 그대로 받는다.
          transformResponse: (data: unknown) => data,
        });
        xml = String(res.data);
      } catch (err) {
        const status = axios.isAxiosError(err) ? (err.response?.status ?? err.code ?? 'none') : 'none';
        throw new RssError(`RSS 조회 실패 (status ${status})`);
      }
      return parseFeed(xml);
    },
  };
}
