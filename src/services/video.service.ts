import { FieldValue, Timestamp, type Firestore } from '@google-cloud/firestore';
import type { FeedVideo } from './feed.service.js';

export const VIDEOS_COLLECTION = 'videos';

export type VideoStatus = 'pending_approval' | 'queued' | 'ignored';

export interface StoredVideo {
  videoId: string;
  channelId: string;
  title: string;
  status: VideoStatus;
}

/**
 * 승인/무시 상태 전이 결과.
 * - `changed`: 이번 호출로 pending_approval → 목표 상태가 됐다 (발행 등 후속 처리를 해야 한다)
 * - `already`: 이미 처리된 영상이다 (버튼 중복 클릭 등)
 * - `not_found`: 기록이 없다
 */
export type TransitionResult =
  | { result: 'changed'; video: StoredVideo }
  | { result: 'already'; video: StoredVideo }
  | { result: 'not_found' };

export interface VideoService {
  /**
   * 영상을 `pending_approval`로 기록한다. 문서 ID가 videoId라 이미 있으면 기록하지 않고 false를 반환한다.
   * 동시에 여러 폴링이 돌아도 한쪽만 true를 받으므로 알림 중복을 막는 선점 역할도 한다.
   */
  claim(video: FeedVideo): Promise<boolean>;
  /** 선점 후 알림 발송에 실패했을 때 다음 폴링에서 다시 시도하도록 기록을 지운다. */
  release(videoId: string): Promise<void>;
  /** pending_approval일 때만 목표 상태로 바꾼다 (트랜잭션). */
  transition(videoId: string, to: Exclude<VideoStatus, 'pending_approval'>): Promise<TransitionResult>;
  /** 승인 후 발행에 실패했을 때 다시 누를 수 있도록 pending_approval로 되돌린다. */
  revertToPending(videoId: string): Promise<void>;
}

// gRPC ALREADY_EXISTS
const ALREADY_EXISTS = 6;

function toStoredVideo(id: string, data: FirebaseFirestore.DocumentData): StoredVideo {
  return {
    videoId: typeof data.videoId === 'string' ? data.videoId : id,
    channelId: typeof data.channelId === 'string' ? data.channelId : '',
    title: typeof data.title === 'string' ? data.title : '',
    status: data.status as VideoStatus,
  };
}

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
    async transition(videoId, to) {
      const ref = videos.doc(videoId);
      return db.runTransaction(async (tx): Promise<TransitionResult> => {
        const snap = await tx.get(ref);
        if (!snap.exists) return { result: 'not_found' };
        const video = toStoredVideo(snap.id, snap.data() ?? {});
        if (video.status !== 'pending_approval') return { result: 'already', video };
        tx.update(ref, { status: to, updatedAt: FieldValue.serverTimestamp() });
        return { result: 'changed', video: { ...video, status: to } };
      });
    },
    async revertToPending(videoId) {
      await videos.doc(videoId).update({
        status: 'pending_approval' satisfies VideoStatus,
        updatedAt: FieldValue.serverTimestamp(),
      });
    },
  };
}
