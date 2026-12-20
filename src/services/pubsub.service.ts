import type { PubSub } from '@google-cloud/pubsub';

/** 워커가 구독하는 다운로드 작업 메시지 (블루프린트 5.4절 스키마). */
export interface DownloadJob {
  videoId: string;
  /** 영상 링크 단축 등록에서 페이지 조회에 실패하면 빈 문자열일 수 있다. */
  channelId: string;
  title: string;
  /** ISO 8601 */
  requestedAt: string;
}

export interface PublishService {
  /** 다운로드 작업을 발행하고 메시지 ID를 반환한다. */
  publishDownload(job: Omit<DownloadJob, 'requestedAt'>): Promise<string>;
}

export function createPubSubPublishService(pubsub: PubSub, topicName: string, now = () => new Date()): PublishService {
  const topic = pubsub.topic(topicName);
  return {
    async publishDownload(job) {
      const message: DownloadJob = { ...job, requestedAt: now().toISOString() };
      return topic.publishMessage({ json: message });
    },
  };
}
