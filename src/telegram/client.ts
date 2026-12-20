import axios, { type AxiosInstance } from 'axios';
import type { FeedVideo } from '../services/rss.service.js';

/** 인라인 버튼 callback_data. task 4의 콜백 처리가 이 형식을 파싱한다 (Telegram 제한 64바이트). */
export const CALLBACK_APPROVE = 'approve';
export const CALLBACK_IGNORE = 'ignore';

export interface TelegramClient {
  /** 신규 영상 승인 요청을 [📥 드라이브 저장] / [❌ 무시] 버튼과 함께 보낸다. */
  sendVideoApproval(video: FeedVideo, channelTitle: string): Promise<void>;
}

export class TelegramError extends Error {
  override name = 'TelegramError';
}

export interface TelegramClientOptions {
  botToken: string;
  chatId: string;
  http?: Pick<AxiosInstance, 'post'>;
}

export function videoUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

export function createTelegramClient({
  botToken,
  chatId,
  http = axios.create({ timeout: 10_000 }),
}: TelegramClientOptions): TelegramClient {
  async function call(method: string, body: Record<string, unknown>): Promise<void> {
    try {
      await http.post(`https://api.telegram.org/bot${botToken}/${method}`, body);
    } catch (err) {
      // axios 에러 객체에는 토큰이 포함된 URL이 들어 있으므로 상태와 설명만 옮긴다.
      if (axios.isAxiosError(err)) {
        const status = err.response?.status ?? 'none';
        const description = (err.response?.data as { description?: string } | undefined)?.description ?? err.code;
        throw new TelegramError(`${method} 실패 (status ${status}): ${description ?? 'unknown'}`);
      }
      throw new TelegramError(`${method} 실패`);
    }
  }

  return {
    async sendVideoApproval(video, channelTitle) {
      // parse_mode를 지정하지 않아 영상 제목의 특수문자가 서식으로 해석되지 않는다.
      await call('sendMessage', {
        chat_id: chatId,
        text: `🎬 ${channelTitle || video.channelId}\n${video.title}\n${videoUrl(video.videoId)}`,
        reply_markup: {
          inline_keyboard: [
            [
              { text: '📥 드라이브 저장', callback_data: `${CALLBACK_APPROVE}:${video.videoId}` },
              { text: '❌ 무시', callback_data: `${CALLBACK_IGNORE}:${video.videoId}` },
            ],
          ],
        },
      });
    },
  };
}
