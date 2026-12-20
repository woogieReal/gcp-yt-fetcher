import { FieldValue, Timestamp, type Firestore } from '@google-cloud/firestore';

export const CHANNELS_COLLECTION = 'channels';

export interface Channel {
  channelId: string;
  title: string;
  /** 감시 시작 시각. 이보다 먼저 게시된 영상은 신규로 보지 않는다. */
  addedAt: Date;
}

export interface ChannelService {
  /** 등록 순(addedAt 오름차순)으로 반환한다. /list 번호와 /remove 번호가 이 순서를 따른다. */
  list(): Promise<Channel[]>;
  /** 문서 ID를 channelId로 저장한다. 이미 등록돼 있으면 false. */
  add(channel: { channelId: string; title: string }): Promise<boolean>;
  /** 삭제했으면 true, 없던 채널이면 false. */
  remove(channelId: string): Promise<boolean>;
  /** 임시 제목(채널 ID)으로 등록된 채널의 제목을 피드의 채널 제목으로 바꾼다. */
  updateTitle(channelId: string, title: string): Promise<void>;
}

// gRPC ALREADY_EXISTS
const ALREADY_EXISTS = 6;

export function createFirestoreChannelService(db: Firestore): ChannelService {
  const channels = db.collection(CHANNELS_COLLECTION);
  return {
    async list() {
      const snapshot = await channels.get();
      const list: Channel[] = [];
      for (const doc of snapshot.docs) {
        const data = doc.data();
        const channelId = typeof data.channelId === 'string' ? data.channelId : undefined;
        const title = typeof data.title === 'string' ? data.title : '';
        const addedAt = data.addedAt instanceof Timestamp ? data.addedAt.toDate() : undefined;
        if (!channelId || !addedAt) {
          console.error(`channels/${doc.id}: channelId 또는 addedAt이 없어 건너뜁니다`);
          continue;
        }
        list.push({ channelId, title, addedAt });
      }
      return list.sort((a, b) => a.addedAt.getTime() - b.addedAt.getTime());
    },
    async add({ channelId, title }) {
      try {
        await channels.doc(channelId).create({ channelId, title, addedAt: FieldValue.serverTimestamp() });
        return true;
      } catch (err) {
        if ((err as { code?: unknown }).code === ALREADY_EXISTS) return false;
        throw err;
      }
    },
    async updateTitle(channelId, title) {
      await channels.doc(channelId).update({ title });
    },
    async remove(channelId) {
      const ref = channels.doc(channelId);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return false;
        tx.delete(ref);
        return true;
      });
    },
  };
}
