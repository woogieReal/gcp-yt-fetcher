import { AxiosError, AxiosHeaders, type AxiosInstance } from 'axios';
import { describe, expect, it, vi } from 'vitest';
import {
  createChannelResolver,
  decodeHtmlEntities,
  extractChannelIdFromChannelPage,
  extractVideoInfoFromVideoPage,
  parseYoutubeInput,
  ResolveError,
} from './channel-resolver.service.js';

const CH = 'UC_x5XG1OV2P6uZZ5FSM9Ttw';
const OTHER_CH = 'UCNW6J6bFBIAmvbrnE0rCPnA';

// 실제 페이지(2026-12-20 조회)에서 필요한 부분만 남긴 축약본
const CHANNEL_PAGE = `<html><head><link rel="canonical" href="https://www.youtube.com/channel/${CH}">
<meta property="og:url" content="https://www.youtube.com/channel/${CH}"></head>
<script>var ytInitialData = {"metadata":{"channelMetadataRenderer":{"externalId":"${CH}"}},"browseId":"${OTHER_CH}"};</script></html>`;

const VIDEO_PAGE = `<html><head><meta property="og:title" content="Tom &amp; Jerry &#39;Live&#39;">
</head><script>var ytInitialData = {"related":{"channelId":"${OTHER_CH}"}};
var ytInitialPlayerResponse = {"videoDetails":{"videoId":"Qk0JZ5ca6oU","title":"Tom & Jerry","lengthSeconds":"300","channelId":"${CH}","isOwnerViewing":false}};</script></html>`;

describe('parseYoutubeInput', () => {
  it.each([
    [`https://www.youtube.com/channel/${CH}`, { kind: 'channel', channelId: CH }],
    [`youtube.com/channel/${CH}/videos`, { kind: 'channel', channelId: CH }],
    [CH, { kind: 'channel', channelId: CH }],
    ['https://www.youtube.com/@GoogleDevelopers', { kind: 'channelPage', path: '/@GoogleDevelopers' }],
    ['https://m.youtube.com/@GoogleDevelopers/videos', { kind: 'channelPage', path: '/@GoogleDevelopers' }],
    ['@GoogleDevelopers', { kind: 'channelPage', path: '/@GoogleDevelopers' }],
    ['@침착맨', { kind: 'channelPage', path: `/@${encodeURIComponent('침착맨')}` }],
    ['https://www.youtube.com/@%EC%B9%A8%EC%B0%A9%EB%A7%A8', { kind: 'channelPage', path: `/@${encodeURIComponent('침착맨')}` }],
    ['https://www.youtube.com/c/GoogleDevelopers', { kind: 'channelPage', path: '/c/GoogleDevelopers' }],
    ['http://youtube.com/user/GoogleDevelopers', { kind: 'channelPage', path: '/user/GoogleDevelopers' }],
    ['https://www.youtube.com/watch?v=Qk0JZ5ca6oU&t=30s', { kind: 'video', videoId: 'Qk0JZ5ca6oU' }],
    ['https://youtu.be/Qk0JZ5ca6oU?si=abc', { kind: 'video', videoId: 'Qk0JZ5ca6oU' }],
    ['https://www.youtube.com/shorts/Qk0JZ5ca6oU', { kind: 'video', videoId: 'Qk0JZ5ca6oU' }],
    ['https://www.youtube.com/live/Qk0JZ5ca6oU', { kind: 'video', videoId: 'Qk0JZ5ca6oU' }],
    ['https://m.youtube.com/watch?v=Qk0JZ5ca6oU', { kind: 'video', videoId: 'Qk0JZ5ca6oU' }],
  ])('%s', (input, expected) => {
    expect(parseYoutubeInput(input)).toEqual(expected);
  });

  it.each([
    ['다른 호스트', 'https://evil.example.com/@GoogleDevelopers'],
    ['유사 도메인', 'https://youtube.com.evil.example/@x'],
    ['userinfo 위장', 'https://www.youtube.com@evil.example/@x'],
    ['잘못된 videoId', 'https://www.youtube.com/watch?v=short'],
    ['잘못된 채널 ID', 'https://www.youtube.com/channel/UCshort'],
    ['경로 조작 문자', 'https://www.youtube.com/c/..%2F..%2Fadmin'],
    ['지원하지 않는 경로', 'https://www.youtube.com/playlist?list=PL123'],
    ['URL 아님', '그냥 텍스트'],
    ['빈 값', ''],
    ['javascript 스킴', 'javascript:alert(1)'],
  ])('%s → undefined', (_name, input) => {
    expect(parseYoutubeInput(input)).toBeUndefined();
  });
});

describe('페이지 파싱', () => {
  it('채널 페이지: canonical 링크에서 채널 ID를 찾는다 (다른 browseId에 속지 않음)', () => {
    expect(extractChannelIdFromChannelPage(CHANNEL_PAGE)).toBe(CH);
  });

  it('채널 페이지: canonical이 없으면 externalId를 쓴다', () => {
    expect(extractChannelIdFromChannelPage(`{"externalId":"${CH}"}`)).toBe(CH);
    expect(extractChannelIdFromChannelPage('<html></html>')).toBeUndefined();
  });

  it('영상 페이지: videoDetails의 채널 ID와 og:title(엔티티 디코딩)을 찾는다 (추천 영상 채널에 속지 않음)', () => {
    expect(extractVideoInfoFromVideoPage(VIDEO_PAGE)).toEqual({ channelId: CH, title: "Tom & Jerry 'Live'" });
  });

  it('영상 페이지: og:title이 없으면 videoDetails의 title(JSON 이스케이프 포함)을 쓴다', () => {
    const page = `<html><script>var ytInitialPlayerResponse = {"videoDetails":{"videoId":"nPH9uR2BMig","title":"프로로 돌아 온 \\"제왕\\", B\\u0026W 제플린 프로","lengthSeconds":"738","channelId":"${CH}"}};</script></html>`;
    expect(extractVideoInfoFromVideoPage(page)).toEqual({ channelId: CH, title: '프로로 돌아 온 "제왕", B&W 제플린 프로' });
  });

  it('영상 페이지: og:title도 videoDetails title도 없으면 제목 없음', () => {
    expect(extractVideoInfoFromVideoPage(`{"videoDetails":{"videoId":"x","channelId":"${CH}"}}`)).toEqual({
      channelId: CH,
      title: undefined,
    });
  });

  it('영상 페이지: videoDetails가 없으면 채널 ID 없음', () => {
    expect(extractVideoInfoFromVideoPage(`{"channelId":"${OTHER_CH}"}`).channelId).toBeUndefined();
  });

  it('HTML 엔티티 디코딩', () => {
    expect(decodeHtmlEntities('a &amp; b &lt;c&gt; &quot;d&quot; &#39;e&#39; &#x1F600; &unknown;')).toBe(
      'a & b <c> "d" \'e\' 😀 &unknown;',
    );
  });
});

function httpReturning(pages: Record<string, string | number>) {
  const http = {
    get: vi.fn(async (url: string) => {
      const page = pages[url];
      if (page === undefined || typeof page === 'number') {
        const config = { headers: new AxiosHeaders() };
        const status = typeof page === 'number' ? page : 404;
        throw new AxiosError('fail', 'ERR_BAD_REQUEST', config, null, {
          status,
          statusText: '',
          data: '',
          headers: {},
          config,
        });
      }
      return { data: page };
    }),
  };
  return http as typeof http & Pick<AxiosInstance, 'get'>;
}

describe('createChannelResolver', () => {
  it('채널 ID가 URL에 있으면 페이지를 조회하지 않는다', async () => {
    const http = httpReturning({});
    expect(await createChannelResolver({ http }).resolveChannelId({ kind: 'channel', channelId: CH })).toBe(CH);
    expect(http.get).not.toHaveBeenCalled();
  });

  it('@handle·/c/·/user/는 https://www.youtube.com 페이지를 조회해 채널 ID를 찾는다', async () => {
    const http = httpReturning({ 'https://www.youtube.com/@GoogleDevelopers': CHANNEL_PAGE });
    const resolver = createChannelResolver({ http });
    expect(await resolver.resolveChannelId({ kind: 'channelPage', path: '/@GoogleDevelopers' })).toBe(CH);
  });

  it('영상 URL은 영상 페이지에서 채널 ID를 찾는다', async () => {
    const http = httpReturning({ 'https://www.youtube.com/watch?v=Qk0JZ5ca6oU': VIDEO_PAGE });
    const resolver = createChannelResolver({ http });
    expect(await resolver.resolveChannelId({ kind: 'video', videoId: 'Qk0JZ5ca6oU' })).toBe(CH);
    expect(await resolver.resolveVideo('Qk0JZ5ca6oU')).toEqual({
      videoId: 'Qk0JZ5ca6oU',
      channelId: CH,
      title: "Tom & Jerry 'Live'",
    });
  });

  it('없는 핸들(404)은 ResolveError', async () => {
    const resolver = createChannelResolver({ http: httpReturning({}) });
    await expect(resolver.resolveChannelId({ kind: 'channelPage', path: '/@nope' })).rejects.toThrow(
      new ResolveError('존재하지 않는 채널 또는 영상입니다'),
    );
  });

  it('페이지에 채널 ID가 없으면(구조 변경 등) ResolveError', async () => {
    const http = httpReturning({ 'https://www.youtube.com/@x': '<html></html>', 'https://www.youtube.com/watch?v=Qk0JZ5ca6oU': '<html></html>' });
    const resolver = createChannelResolver({ http });
    await expect(resolver.resolveChannelId({ kind: 'channelPage', path: '/@x' })).rejects.toBeInstanceOf(ResolveError);
    await expect(resolver.resolveChannelId({ kind: 'video', videoId: 'Qk0JZ5ca6oU' })).rejects.toBeInstanceOf(ResolveError);
  });

  it('그 밖의 HTTP 오류도 ResolveError', async () => {
    const resolver = createChannelResolver({ http: httpReturning({ 'https://www.youtube.com/@x': 503 }) });
    await expect(resolver.resolveChannelId({ kind: 'channelPage', path: '/@x' })).rejects.toThrow('status 503');
  });
});
