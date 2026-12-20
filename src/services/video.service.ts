import { FieldValue, Timestamp, type Firestore } from '@google-cloud/firestore';
import type { FeedVideo } from './rss.service.js';

export const VIDEOS_COLLECTION = 'videos';

export type VideoStatus = 'pending_approval' | 'queued' | 'ignored';

export interface VideoService {
  /**
   * 영상을 `pending_approval`로 기록한다. 문서 ID가 videoId라 이미 있으면 기록하지 않고 false를 반환한다.
   * 동시에 여러 폴링이 돌아도 한쪽만 true를 받으므로 알림 중복을 막는 선점 역할도 한다.
   */
  claim(video: FeedVideo): Promise<boolean>;
  /** 선점 후 알림 발송에 실패했을 때 다음 폴링에서 다시 시도하도록 기록을 지운다. */
  release(videoId: string): Promise<void>;
}

// gRPC ALREADY_EXISTS
const ALREADY_EXISTS = 6;

export function createFirestoreVideoService(db: Firestore): VideoService {
  const videos = db.collection(VIDEOS_COLLECTION);
  return {
    async claim(video) {
      try {
        await videos.doc(video.videoId).create({
          videoId: video.videoId,
          channelId: video.channelId,
          title: video.title,
          publishedAt: Timestamp.fromDate(video.publishedAt),
          status: 'pending_approval' satisfies VideoStatus,
          addedAt: FieldValue.serverTimestamp(),
        });
        return true;
      } catch (err) {
        if ((err as { code?: unknown }).code === ALREADY_EXISTS) return false;
        throw err;
      }
    },
    async release(videoId) {
      await videos.doc(videoId).delete();
    },
  };
}
