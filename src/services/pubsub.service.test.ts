import type { PubSub } from '@google-cloud/pubsub';
import { describe, expect, it, vi } from 'vitest';
import { createPubSubPublishService } from './pubsub.service.js';

describe('createPubSubPublishService', () => {
  it('토픽에 { videoId, channelId, title, requestedAt } JSON을 발행한다', async () => {
    const publishMessage = vi.fn().mockResolvedValue('message-id-1');
    const topic = vi.fn().mockReturnValue({ publishMessage });
    const pubsub = { topic } as unknown as PubSub;
    const service = createPubSubPublishService(pubsub, 'yt-video-approved', () => new Date('2026-12-20T05:00:00Z'));

    const id = await service.publishDownload({ videoId: 'Qk0JZ5ca6oU', channelId: 'UC1', title: 'T' });

    expect(id).toBe('message-id-1');
    expect(topic).toHaveBeenCalledWith('yt-video-approved');
    expect(publishMessage).toHaveBeenCalledWith({
      json: { videoId: 'Qk0JZ5ca6oU', channelId: 'UC1', title: 'T', requestedAt: '2026-12-20T05:00:00.000Z' },
    });
  });
});
