import { AxiosError, AxiosHeaders } from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { createTelegramClient, TelegramError } from './client.js';

const botToken = '123456:SECRET-TOKEN';
const video = {
  videoId: 'Qk0JZ5ca6oU',
  channelId: 'UC_x5XG1OV2P6uZZ5FSM9Ttw',
  title: 'How to *make* <better> apps',
  publishedAt: new Date('2026-12-17T20:00:13Z'),
};

describe('createTelegramClient.sendVideoApproval', () => {
  it('채널명·제목·링크와 승인/무시 인라인 버튼을 보낸다 (parse_mode 없음)', async () => {
    const http = { post: vi.fn().mockResolvedValue({ data: { ok: true } }) };
    await createTelegramClient({ botToken, chatId: '42', http }).sendVideoApproval(video, 'Google for Developers');
    expect(http.post).toHaveBeenCalledWith(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      chat_id: '42',
      text: '🎬 Google for Developers\nHow to *make* <better> apps\nhttps://www.youtube.com/watch?v=Qk0JZ5ca6oU',
      reply_markup: {
        inline_keyboard: [
          [
            { text: '📥 드라이브 저장', callback_data: 'approve:Qk0JZ5ca6oU' },
            { text: '❌ 무시', callback_data: 'ignore:Qk0JZ5ca6oU' },
          ],
        ],
      },
    });
  });

  it('채널명이 비어 있으면 채널 ID를 표시한다', async () => {
    const http = { post: vi.fn().mockResolvedValue({ data: { ok: true } }) };
    await createTelegramClient({ botToken, chatId: '42', http }).sendVideoApproval(video, '');
    expect((http.post.mock.calls[0]?.[1] as { text: string }).text).toMatch(/^🎬 UC_x5XG1OV2P6uZZ5FSM9Ttw\n/);
  });

  it('callback_data는 Telegram 제한(64바이트) 안에 있다', async () => {
    const http = { post: vi.fn().mockResolvedValue({ data: { ok: true } }) };
    await createTelegramClient({ botToken, chatId: '42', http }).sendVideoApproval(video, 'c');
    const body = http.post.mock.calls[0]?.[1] as { reply_markup: { inline_keyboard: { callback_data: string }[][] } };
    for (const button of body.reply_markup.inline_keyboard.flat()) {
      expect(Buffer.byteLength(button.callback_data)).toBeLessThanOrEqual(64);
    }
  });

  it('실패 시 상태와 설명만 담은 TelegramError를 던지고 토큰은 포함하지 않는다', async () => {
    const config = { url: `https://api.telegram.org/bot${botToken}/sendMessage`, headers: new AxiosHeaders() };
    const axiosError = new AxiosError('Request failed with status code 400', 'ERR_BAD_REQUEST', config, null, {
      status: 400,
      statusText: 'Bad Request',
      data: { ok: false, description: 'Bad Request: chat not found' },
      headers: {},
      config,
    });
    const http = { post: vi.fn().mockRejectedValue(axiosError) };
    const promise = createTelegramClient({ botToken, chatId: '42', http }).sendVideoApproval(video, 'c');

    await expect(promise).rejects.toBeInstanceOf(TelegramError);
    await expect(promise).rejects.toThrow('sendMessage 실패 (status 400): Bad Request: chat not found');
    await promise.catch((err: Error) => {
      expect(err.message).not.toContain('SECRET-TOKEN');
    });
  });

  it('네트워크 오류(응답 없음)도 TelegramError로 감싼다', async () => {
    const http = { post: vi.fn().mockRejectedValue(new AxiosError('timeout', 'ECONNABORTED')) };
    await expect(
      createTelegramClient({ botToken, chatId: '42', http }).sendVideoApproval(video, 'c'),
    ).rejects.toThrow('status none');
  });
});

describe('createTelegramClient 기타 메서드', () => {
  const ok = () => ({ post: vi.fn().mockResolvedValue({ data: { ok: true } }) });

  it('sendMessage: 허용된 채팅으로 링크 미리보기 없이 보낸다', async () => {
    const http = ok();
    await createTelegramClient({ botToken, chatId: '42', http }).sendMessage('hi');
    expect(http.post).toHaveBeenCalledWith(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      chat_id: '42',
      text: 'hi',
      link_preview_options: { is_disabled: true },
    });
  });

  it('editMessageText: reply_markup 없이 보내 인라인 버튼을 없앤다', async () => {
    const http = ok();
    await createTelegramClient({ botToken, chatId: '42', http }).editMessageText(77, 'done');
    expect(http.post).toHaveBeenCalledWith(`https://api.telegram.org/bot${botToken}/editMessageText`, {
      chat_id: '42',
      message_id: 77,
      text: 'done',
    });
  });

  it('answerCallbackQuery: text가 있을 때만 포함한다', async () => {
    const http = ok();
    const client = createTelegramClient({ botToken, chatId: '42', http });
    await client.answerCallbackQuery('cb-1', '완료');
    await client.answerCallbackQuery('cb-2');
    expect(http.post).toHaveBeenNthCalledWith(1, `https://api.telegram.org/bot${botToken}/answerCallbackQuery`, {
      callback_query_id: 'cb-1',
      text: '완료',
    });
    expect(http.post).toHaveBeenNthCalledWith(2, `https://api.telegram.org/bot${botToken}/answerCallbackQuery`, {
      callback_query_id: 'cb-2',
    });
  });

  it('실패 메시지에 메서드 이름을 담고 토큰은 담지 않는다', async () => {
    const http = { post: vi.fn().mockRejectedValue(new AxiosError('timeout', 'ECONNABORTED')) };
    const promise = createTelegramClient({ botToken, chatId: '42', http }).editMessageText(1, 'x');
    await expect(promise).rejects.toThrow('editMessageText 실패 (status none)');
    await promise.catch((err: Error) => expect(err.message).not.toContain('SECRET-TOKEN'));
  });
});
