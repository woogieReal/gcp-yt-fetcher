import { Timestamp, type Firestore } from '@google-cloud/firestore';

export const CHANNELS_COLLECTION = 'channels';

export interface Channel {
  channelId: string;
  title: string;
  /** 감시 시작 시각. 이보다 먼저 게시된 영상은 신규로 보지 않는다. */
  addedAt: Date;
}

export interface ChannelService {
  list(): Promise<Channel[]>;
}

export function createFirestoreChannelService(db: Firestore): ChannelService {
  return {
    async list() {
      const snapshot = await db.collection(CHANNELS_COLLECTION).get();
      const channels: Channel[] = [];
      for (const doc of snapshot.docs) {
        const data = doc.data();
        const channelId = typeof data.channelId === 'string' ? data.channelId : undefined;
        const title = typeof data.title === 'string' ? data.title : '';
        const addedAt = data.addedAt instanceof Timestamp ? data.addedAt.toDate() : undefined;
        if (!channelId || !addedAt) {
          console.error(`channels/${doc.id}: channelId 또는 addedAt이 없어 건너뜁니다`);
          continue;
        }
        channels.push({ channelId, title, addedAt });
      }
      return channels;
    },
  };
}
