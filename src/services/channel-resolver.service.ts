import axios, { type AxiosInstance } from 'axios';

const CHANNEL_ID = /^UC[\w-]{22}$/;
const VIDEO_ID = /^[\w-]{11}$/;
// 핸들·커스텀 이름에는 한글 등 유니코드 문자도 쓰인다.
const HANDLE = /^@[\p{L}\p{N}_.-]{1,100}$/u;
const CUSTOM_NAME = /^[\p{L}\p{N}_.-]{1,100}$/u;

/** 검증을 통과한 이름을 요청 경로에 넣을 수 있게 인코딩한다. */
function handlePath(handle: string): string {
  return `/@${encodeURIComponent(handle.slice(1))}`;
}

/**
 * 사용자 입력에서 판별한 YouTube 대상.
 * - `channel`: URL에 채널 ID가 그대로 있어 페이지 조회가 필요 없다 (페이지 구조가 바뀌어도 항상 동작하는 경로)
 * - `channelPage`: `@handle`, `/c/이름`, `/user/이름` — 채널 페이지를 조회해 ID를 찾아야 한다
 * - `video`: 영상 URL — 영상 페이지에서 채널 ID를 역으로 찾는다
 */
export type YoutubeTarget =
  | { kind: 'channel'; channelId: string }
  | { kind: 'channelPage'; path: string }
  | { kind: 'video'; videoId: string };

/**
 * 사용자 입력을 판별한다. YouTube 주소가 아니거나 형식이 맞지 않으면 undefined.
 * 이후 요청은 입력 URL을 그대로 쓰지 않고 여기서 뽑은 값으로 https://www.youtube.com/... 을 다시 만든다 (SSRF 방지).
 */
export function parseYoutubeInput(input: string): YoutubeTarget | undefined {
  const raw = input.trim();
  if (HANDLE.test(raw)) return { kind: 'channelPage', path: handlePath(raw) };
  if (CHANNEL_ID.test(raw)) return { kind: 'channel', channelId: raw };

  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
  const host = url.hostname.toLowerCase();
  let segments: string[];
  try {
    segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return undefined;
  }

  if (host === 'youtu.be') {
    const id = segments[0];
    return id && VIDEO_ID.test(id) ? { kind: 'video', videoId: id } : undefined;
  }
  if (host !== 'youtube.com' && host !== 'www.youtube.com' && host !== 'm.youtube.com') return undefined;

  const [first, second] = segments;
  if (first === 'watch') {
    const id = url.searchParams.get('v');
    return id && VIDEO_ID.test(id) ? { kind: 'video', videoId: id } : undefined;
  }
  if ((first === 'shorts' || first === 'live' || first === 'embed') && second && VIDEO_ID.test(second)) {
    return { kind: 'video', videoId: second };
  }
  if (first === 'channel' && second && CHANNEL_ID.test(second)) {
    return { kind: 'channel', channelId: second };
  }
  if (first && HANDLE.test(first)) {
    return { kind: 'channelPage', path: handlePath(first) };
  }
  if ((first === 'c' || first === 'user') && second && CUSTOM_NAME.test(second)) {
    return { kind: 'channelPage', path: `/${first}/${encodeURIComponent(second)}` };
  }
  return undefined;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
    if (code[0] === '#') {
      const n = code[1]?.toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n <= 0x10ffff ? String.fromCodePoint(n) : match;
    }
    return ENTITIES[code.toLowerCase()] ?? match;
  });
}

/** 채널 페이지 HTML에서 채널 ID를 찾는다. canonical 링크가 우선, 없으면 externalId. */
export function extractChannelIdFromChannelPage(html: string): string | undefined {
  const canonical = /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/.exec(html);
  if (canonical?.[1]) return canonical[1];
  return /"externalId":"(UC[\w-]{22})"/.exec(html)?.[1];
}

/**
 * 영상 페이지 HTML에서 업로드 채널 ID와 영상 제목을 찾는다. 추천 영상의 채널과 섞이지 않게 videoDetails 이후만 본다.
 * 제목은 og:title을 우선하고, 없으면 videoDetails의 title(JSON 문자열)을 쓴다.
 * (Cloud Run(GCP IP)이 받는 페이지에는 og:title이 없는 경우가 있었다 — task 8 운영 검증)
 */
export function extractVideoInfoFromVideoPage(html: string): { channelId?: string; title?: string } {
  const detailsAt = html.indexOf('"videoDetails":{');
  const details = detailsAt >= 0 ? html.slice(detailsAt, detailsAt + 5000) : '';
  const channelId = /"channelId":"(UC[\w-]{22})"/.exec(details)?.[1];
  const ogTitle = /<meta property="og:title" content="([^"]*)"/.exec(html)?.[1];
  if (ogTitle) return { channelId, title: decodeHtmlEntities(ogTitle) };
  return { channelId, title: parseJsonStringField(details, 'title') };
}

/** `"key":"..."` 형태의 JSON 문자열 값을 이스케이프까지 풀어 읽는다. 형식이 맞지 않으면 undefined. */
function parseJsonStringField(source: string, key: string): string | undefined {
  const match = new RegExp(`"${key}":("(?:[^"\\\\]|\\\\.)*")`).exec(source);
  if (!match?.[1]) return undefined;
  try {
    const value = JSON.parse(match[1]) as unknown;
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  } catch {
    return undefined;
  }
}

export class ResolveError extends Error {
  override name = 'ResolveError';
}

export interface VideoInfo {
  videoId: string;
  channelId?: string;
  title?: string;
}

export interface ChannelResolver {
  /** 입력(URL 또는 @handle)에서 채널 ID를 찾는다. 찾지 못하면 ResolveError. */
  resolveChannelId(target: YoutubeTarget): Promise<string>;
  /** 영상 페이지에서 채널 ID와 제목을 찾는다. 페이지를 읽지 못하면 ResolveError. */
  resolveVideo(videoId: string): Promise<VideoInfo>;
}

export interface ChannelResolverOptions {
  http?: Pick<AxiosInstance, 'get'>;
}

const BASE = 'https://www.youtube.com';

export function createChannelResolver({
  http = axios.create({
    timeout: 10_000,
    // 브라우저가 아닌 요청에는 축약된 페이지가 올 수 있어 일반 브라우저처럼 요청한다.
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9',
    },
  }),
}: ChannelResolverOptions = {}): ChannelResolver {
  async function fetchPage(path: string): Promise<string> {
    try {
      const res = await http.get<string>(`${BASE}${path}`, {
        responseType: 'text',
        transformResponse: (data: unknown) => data,
      });
      return String(res.data);
    } catch (err) {
      const status = axios.isAxiosError(err) ? (err.response?.status ?? err.code ?? 'none') : 'none';
      throw new ResolveError(status === 404 ? '존재하지 않는 채널 또는 영상입니다' : `페이지 조회 실패 (status ${status})`);
    }
  }

  async function resolveVideo(videoId: string): Promise<VideoInfo> {
    const html = await fetchPage(`/watch?v=${encodeURIComponent(videoId)}`);
    return { videoId, ...extractVideoInfoFromVideoPage(html) };
  }

  return {
    async resolveChannelId(target) {
      if (target.kind === 'channel') return target.channelId;
      if (target.kind === 'video') {
        const { channelId } = await resolveVideo(target.videoId);
        if (!channelId) throw new ResolveError('영상 페이지에서 채널 ID를 찾지 못했습니다');
        return channelId;
      }
      // path는 parseYoutubeInput이 허용 문자만 통과시킨 값이다.
      const channelId = extractChannelIdFromChannelPage(await fetchPage(target.path));
      if (!channelId) throw new ResolveError('채널 페이지에서 채널 ID를 찾지 못했습니다');
      return channelId;
    },
    resolveVideo,
  };
}
