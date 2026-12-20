import { AxiosError, AxiosHeaders } from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { createRssService, parseFeed, RssError } from './rss.service.js';

const CHANNEL_ID = 'UC_x5XG1OV2P6uZZ5FSM9Ttw';

function entry(videoId: string, title: string, published: string): string {
  return `
 <entry>
  <id>yt:video:${videoId}</id>
  <yt:videoId>${videoId}</yt:videoId>
  <yt:channelId>${CHANNEL_ID}</yt:channelId>
  <title>${title}</title>
  <link rel="alternate" href="https://www.youtube.com/watch?v=${videoId}"/>
  <author>
   <name>Google for Developers</name>
   <uri>https://www.youtube.com/channel/${CHANNEL_ID}</uri>
  </author>
  <published>${published}</published>
  <updated>2026-12-17T21:23:14+00:00</updated>
  <media:group>
   <media:title>${title}</media:title>
   <media:thumbnail url="https://i2.ytimg.com/vi/${videoId}/hqdefault.jpg" width="480" height="360"/>
  </media:group>
 </entry>`;
}

// 실제 YouTube Atom 피드 구조 (2026-12 조회 결과를 축약)
function feed(entries: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
 <link rel="self" href="http://www.youtube.com/feeds/videos.xml?channel_id=${CHANNEL_ID}"/>
 <id>yt:channel:_x5XG1OV2P6uZZ5FSM9Ttw</id>
 <yt:channelId>_x5XG1OV2P6uZZ5FSM9Ttw</yt:channelId>
 <title>Google for Developers</title>
 <published>2007-08-23T00:34:43+00:00</published>${entries}
</feed>`;
}

describe('parseFeed', () => {
  it('entry에서 videoId·channelId·title·publishedAt을 추출한다', () => {
    const videos = parseFeed(
      feed(
        entry('Qk0JZ5ca6oU', 'How to make better 3D apps', '2026-12-17T20:00:13+00:00') +
          entry('abcDEF12345', 'Second video', '2026-12-16T10:00:00+00:00'),
      ),
    );
    expect(videos).toEqual([
      {
        videoId: 'Qk0JZ5ca6oU',
        channelId: CHANNEL_ID,
        title: 'How to make better 3D apps',
        publishedAt: new Date('2026-12-17T20:00:13Z'),
      },
      {
        videoId: 'abcDEF12345',
        channelId: CHANNEL_ID,
        title: 'Second video',
        publishedAt: new Date('2026-12-16T10:00:00Z'),
      },
    ]);
  });

  it('entry가 1개여도 배열로 반환한다', () => {
    const videos = parseFeed(feed(entry('Qk0JZ5ca6oU', 'Only one', '2026-12-17T20:00:13+00:00')));
    expect(videos).toHaveLength(1);
  });

  it('entry가 없는 채널은 빈 배열을 반환한다', () => {
    expect(parseFeed(feed(''))).toEqual([]);
  });

  it('XML·HTML 엔티티를 디코딩하고 숫자로만 된 제목도 문자열로 유지한다', () => {
    const videos = parseFeed(
      feed(
        entry('aaaaaaaaaaa', 'Tom &amp; Jerry &#39;Live&#39; &lt;HD&gt;', '2026-12-17T20:00:13+00:00') +
          entry('bbbbbbbbbbb', '2024', '2026-12-17T20:00:13+00:00'),
      ),
    );
    expect(videos[0]?.title).toBe("Tom & Jerry 'Live' <HD>");
    expect(videos[1]?.title).toBe('2024');
  });

  it('필수 필드가 없거나 날짜가 잘못된 항목은 건너뛴다', () => {
    const noId = entry('', 'No id', '2026-12-17T20:00:13+00:00');
    const badDate = entry('ccccccccccc', 'Bad date', 'not-a-date');
    const ok = entry('ddddddddddd', 'OK', '2026-12-17T20:00:13+00:00');
    expect(parseFeed(feed(noId + badDate + ok)).map((v) => v.videoId)).toEqual(['ddddddddddd']);
  });

  it('XML이 아니거나 feed 요소가 없으면 RssError', () => {
    expect(() => parseFeed('<html><body>oops')).toThrow(RssError);
    expect(() => parseFeed('<?xml version="1.0"?><rss></rss>')).toThrow(RssError);
  });
});

describe('createRssService', () => {
  it('channel_id 쿼리로 피드를 조회해 파싱한다', async () => {
    const http = { get: vi.fn().mockResolvedValue({ data: feed(entry('Qk0JZ5ca6oU', 't', '2026-12-17T20:00:13+00:00')) }) };
    const videos = await createRssService({ http }).fetchFeed(CHANNEL_ID);
    expect(videos).toHaveLength(1);
    expect(http.get).toHaveBeenCalledWith(
      'https://www.youtube.com/feeds/videos.xml',
      expect.objectContaining({ params: { channel_id: CHANNEL_ID }, responseType: 'text' }),
    );
  });

  it('HTTP 404(존재하지 않는 채널)는 RssError', async () => {
    const config = { headers: new AxiosHeaders() };
    const err = new AxiosError('Not Found', 'ERR_BAD_REQUEST', config, null, {
      status: 404,
      statusText: 'Not Found',
      data: '',
      headers: {},
      config,
    });
    const http = { get: vi.fn().mockRejectedValue(err) };
    await expect(createRssService({ http }).fetchFeed(CHANNEL_ID)).rejects.toThrow(new RssError('RSS 조회 실패 (status 404)'));
  });

  it('네트워크 오류·타임아웃도 RssError', async () => {
    const http = { get: vi.fn().mockRejectedValue(new AxiosError('timeout', 'ECONNABORTED')) };
    await expect(createRssService({ http }).fetchFeed(CHANNEL_ID)).rejects.toThrow('status ECONNABORTED');
  });
});
