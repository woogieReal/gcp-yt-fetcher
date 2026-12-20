import { AxiosError, AxiosHeaders } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createYoutubeFeedService, FeedError, parsePlaylistItems, uploadsPlaylistId } from './feed.service.js';

const CH = 'UCUj6rrhMTR9pipbAWBAMvUQ';
const API_KEY = 'AIzaSy-SECRET-API-KEY';

function item(videoId: string, title: string, videoPublishedAt?: string, channelTitle = '침착맨') {
  return {
    kind: 'youtube#playlistItem',
    snippet: {
      publishedAt: '2026-12-19T07:00:07Z',
      channelId: CH,
      title,
      channelTitle,
      playlistId: uploadsPlaylistId(CH),
      resourceId: { kind: 'youtube#video', videoId },
    },
    contentDetails: { videoId, ...(videoPublishedAt ? { videoPublishedAt } : {}) },
  };
}

function httpError(status: number, reason?: string) {
  const config = { headers: new AxiosHeaders(), url: 'https://www.googleapis.com/youtube/v3/playlistItems' };
  return new AxiosError(`status ${status}`, 'ERR_BAD_RESPONSE', config, null, {
    status,
    statusText: '',
    data: reason ? { error: { code: status, errors: [{ reason }] } } : '',
    headers: {},
    config,
  });
}

function playlistIds(http: { get: ReturnType<typeof vi.fn> }): string[] {
  return http.get.mock.calls.map((call) => (call[1] as { params: { playlistId: string } }).params.playlistId);
}

const noWait = { retryDelaysMs: [10, 20, 30], sleep: vi.fn(async () => {}) };

describe('uploadsPlaylistId', () => {
  it('채널 ID의 UC를 재생목록 접두어로 바꾼다', () => {
    expect(uploadsPlaylistId(CH)).toBe('UUUj6rrhMTR9pipbAWBAMvUQ');
    expect(uploadsPlaylistId(CH, 'UULF')).toBe('UULFUj6rrhMTR9pipbAWBAMvUQ');
    expect(uploadsPlaylistId(CH, 'UUSH')).toBe('UUSHUj6rrhMTR9pipbAWBAMvUQ');
  });
});

describe('parsePlaylistItems', () => {
  it('videoId·제목·게시 시각(videoPublishedAt)과 채널 제목을 추출한다', () => {
    const feed = parsePlaylistItems(CH, {
      items: [item('aaaaaaaaaaa', '와꾸', '2026-12-19T07:00:07Z'), item('bbbbbbbbbbb', '성형의 장단점', '2026-12-18T07:00:39Z')],
    });
    expect(feed).toEqual({
      title: '침착맨',
      videos: [
        { videoId: 'aaaaaaaaaaa', channelId: CH, title: '와꾸', publishedAt: new Date('2026-12-19T07:00:07Z') },
        { videoId: 'bbbbbbbbbbb', channelId: CH, title: '성형의 장단점', publishedAt: new Date('2026-12-18T07:00:39Z') },
      ],
    });
  });

  it('비공개·삭제 영상(videoPublishedAt 없음)과 형식이 잘못된 항목은 건너뛴다', () => {
    const feed = parsePlaylistItems(CH, {
      items: [
        item('ccccccccccc', 'Private video'),
        item('ddddddddddd', 'Bad date', 'not-a-date'),
        { snippet: { title: 'no id' }, contentDetails: { videoPublishedAt: '2026-12-19T07:00:07Z' } },
        item('eeeeeeeeeee', 'OK', '2026-12-19T07:00:07Z'),
      ],
    });
    expect(feed.videos.map((v) => v.videoId)).toEqual(['eeeeeeeeeee']);
  });

  it('업로드가 없으면 빈 목록과 빈 제목', () => {
    expect(parsePlaylistItems(CH, { items: [] })).toEqual({ title: '', videos: [] });
    expect(parsePlaylistItems(CH, {})).toEqual({ title: '', videos: [] });
  });
});

describe('createYoutubeFeedService', () => {
  it('fetchFeed: 일반 영상 재생목록(UULF)을 1유닛 호출로 조회하고, 키는 헤더로만 보낸다', async () => {
    const http = { get: vi.fn().mockResolvedValue({ data: { items: [item('aaaaaaaaaaa', '와꾸', '2026-12-19T07:00:07Z')] } }) };
    const feed = await createYoutubeFeedService({ apiKey: API_KEY, http, ...noWait }).fetchFeed(CH);
    expect(feed.title).toBe('침착맨');
    expect(feed.videos).toHaveLength(1);
    const [url, options] = http.get.mock.calls[0]!;
    expect(url).toBe('https://www.googleapis.com/youtube/v3/playlistItems');
    expect(options.params).toEqual({ part: 'snippet,contentDetails', playlistId: 'UULFUj6rrhMTR9pipbAWBAMvUQ', maxResults: 15 });
    expect(options.headers).toEqual({ 'X-Goog-Api-Key': API_KEY });
    expect(JSON.stringify([url, options.params])).not.toContain(API_KEY);
  });

  it('getChannel: channels.list로 제목을 확인하고, 결과가 비면 undefined', async () => {
    const http = {
      get: vi
        .fn()
        .mockResolvedValueOnce({ data: { items: [{ id: CH, snippet: { title: '침착맨' } }] } })
        .mockResolvedValueOnce({ data: { kind: 'youtube#channelListResponse', pageInfo: { totalResults: 0 } } }),
    };
    const service = createYoutubeFeedService({ apiKey: API_KEY, http, ...noWait });
    expect(await service.getChannel(CH)).toEqual({ title: '침착맨' });
    expect(await service.getChannel('UCxxxxxxxxxxxxxxxxxxxxxx')).toBeUndefined();
    expect(http.get.mock.calls[0]![0]).toBe('https://www.googleapis.com/youtube/v3/channels');
    expect(http.get.mock.calls[0]![1].params).toEqual({ part: 'snippet', id: CH });
  });

  it('getVideo: videos.list로 제목과 업로드 채널을 확인하고, 결과가 비면 undefined', async () => {
    const http = {
      get: vi
        .fn()
        .mockResolvedValueOnce({ data: { items: [{ id: 'cBb54DSFt9U', snippet: { title: "TAEYEON 태연 'Unspecial' Live Clip", channelId: CH } }] } })
        .mockResolvedValueOnce({ data: { items: [] } }),
    };
    const service = createYoutubeFeedService({ apiKey: API_KEY, http, ...noWait });
    expect(await service.getVideo('cBb54DSFt9U')).toEqual({ title: "TAEYEON 태연 'Unspecial' Live Clip", channelId: CH });
    expect(await service.getVideo('zzzzzzzzzzz')).toBeUndefined();
    expect(http.get.mock.calls[0]![0]).toBe('https://www.googleapis.com/youtube/v3/videos');
    expect(http.get.mock.calls[0]![1].params).toEqual({ part: 'snippet', id: 'cBb54DSFt9U' });
    expect(http.get.mock.calls[0]![1].headers).toEqual({ 'X-Goog-Api-Key': API_KEY });
  });

  it('5xx·429·네트워크 오류는 재시도하고 중간에 성공하면 결과를 반환한다', async () => {
    const sleep = vi.fn(async () => {});
    const http = {
      get: vi
        .fn()
        .mockRejectedValueOnce(httpError(503))
        .mockRejectedValueOnce(httpError(429, 'rateLimitExceeded'))
        .mockRejectedValueOnce(new AxiosError('timeout', 'ECONNABORTED'))
        .mockResolvedValueOnce({ data: { items: [] } }),
    };
    await createYoutubeFeedService({ apiKey: API_KEY, http, retryDelaysMs: [10, 20, 30], sleep }).fetchFeed(CH);
    expect(http.get).toHaveBeenCalledTimes(4);
    expect(sleep.mock.calls).toEqual([[10], [20], [30]]);
  });

  it('재시도를 모두 실패하면 시도 횟수를 담은 FeedError', async () => {
    const http = { get: vi.fn().mockRejectedValue(httpError(503, 'backendError')) };
    const err = (await createYoutubeFeedService({ apiKey: API_KEY, http, ...noWait })
      .fetchFeed(CH)
      .catch((e: unknown) => e)) as FeedError;
    expect(err).toBeInstanceOf(FeedError);
    expect(err.message).toBe('YouTube API playlistItems 실패 (status 503, backendError, 4회 시도)');
    expect(http.get).toHaveBeenCalledTimes(4);
  });

  it('UULF와 UU가 모두 404면 재시도 없이 isNotFound (채널 없음)', async () => {
    const http = { get: vi.fn().mockRejectedValue(httpError(404, 'playlistNotFound')) };
    const err = (await createYoutubeFeedService({ apiKey: API_KEY, http, ...noWait })
      .fetchFeed(CH)
      .catch((e: unknown) => e)) as FeedError;
    expect(err.isNotFound).toBe(true);
    expect(err.message).toBe('YouTube API playlistItems 실패 (status 404, playlistNotFound)');
    expect(playlistIds(http)).toEqual(['UULFUj6rrhMTR9pipbAWBAMvUQ', 'UUUj6rrhMTR9pipbAWBAMvUQ']);
  });

  describe('UULF 404 폴백', () => {
    const uploads = {
      data: {
        items: [
          item('short000001', '쇼츠', '2026-12-19T09:00:00Z'),
          item('long0000001', '본편', '2026-12-19T08:00:00Z'),
        ],
      },
    };
    beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => {}));
    afterEach(() => vi.restoreAllMocks());

    it('UU에서 UUSH에 든 쇼츠를 빼고 경고를 남긴다', async () => {
      const http = {
        get: vi
          .fn()
          .mockRejectedValueOnce(httpError(404, 'playlistNotFound'))
          .mockResolvedValueOnce(uploads)
          .mockResolvedValueOnce({ data: { items: [item('short000001', '쇼츠', '2026-12-19T09:00:00Z')] } }),
      };
      const feed = await createYoutubeFeedService({ apiKey: API_KEY, http, ...noWait }).fetchFeed(CH);
      expect(feed.title).toBe('침착맨');
      expect(feed.videos.map((v) => v.videoId)).toEqual(['long0000001']);
      expect(playlistIds(http)).toEqual(['UULFUj6rrhMTR9pipbAWBAMvUQ', 'UUUj6rrhMTR9pipbAWBAMvUQ', 'UUSHUj6rrhMTR9pipbAWBAMvUQ']);
      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('쇼츠 1개를 제외'));
    });

    it('UUSH도 404(쇼츠 없는 채널)면 UU를 그대로 쓴다', async () => {
      const http = {
        get: vi
          .fn()
          .mockRejectedValueOnce(httpError(404, 'playlistNotFound'))
          .mockResolvedValueOnce(uploads)
          .mockRejectedValueOnce(httpError(404, 'playlistNotFound')),
      };
      const feed = await createYoutubeFeedService({ apiKey: API_KEY, http, ...noWait }).fetchFeed(CH);
      expect(feed.videos.map((v) => v.videoId)).toEqual(['short000001', 'long0000001']);
    });

    it('UUSH 조회가 404 외 오류면 쇼츠를 거르지 못하므로 FeedError', async () => {
      const http = {
        get: vi
          .fn()
          .mockRejectedValueOnce(httpError(404, 'playlistNotFound'))
          .mockResolvedValueOnce(uploads)
          .mockRejectedValueOnce(httpError(403, 'quotaExceeded')),
      };
      await expect(createYoutubeFeedService({ apiKey: API_KEY, http, ...noWait }).fetchFeed(CH)).rejects.toThrow(
        'status 403, quotaExceeded',
      );
    });

    it('UULF가 404 외 오류면 폴백하지 않는다', async () => {
      const http = { get: vi.fn().mockRejectedValue(httpError(403, 'quotaExceeded')) };
      await expect(createYoutubeFeedService({ apiKey: API_KEY, http, ...noWait }).fetchFeed(CH)).rejects.toThrow(FeedError);
      expect(playlistIds(http)).toEqual(['UULFUj6rrhMTR9pipbAWBAMvUQ']);
    });
  });

  it.each([
    [403, 'quotaExceeded'],
    [400, 'keyInvalid'],
  ])('%s(%s)는 재시도하지 않고 사유를 남긴다', async (status, reason) => {
    const http = { get: vi.fn().mockRejectedValue(httpError(status, reason)) };
    await expect(createYoutubeFeedService({ apiKey: API_KEY, http, ...noWait }).fetchFeed(CH)).rejects.toThrow(
      `status ${status}, ${reason}`,
    );
    expect(http.get).toHaveBeenCalledTimes(1);
  });

  it('오류 메시지에 API 키가 들어가지 않는다', async () => {
    const config = { headers: new AxiosHeaders({ 'X-Goog-Api-Key': API_KEY }) };
    const axiosErr = new AxiosError(`Request failed key=${API_KEY}`, 'ERR_BAD_REQUEST', config, null, {
      status: 400,
      statusText: '',
      data: { error: { errors: [{ reason: 'badRequest' }] } },
      headers: {},
      config,
    });
    const http = { get: vi.fn().mockRejectedValue(axiosErr) };
    const err = (await createYoutubeFeedService({ apiKey: API_KEY, http, ...noWait })
      .fetchFeed(CH)
      .catch((e: unknown) => e)) as Error;
    expect(err.message).not.toContain(API_KEY);
  });
});
