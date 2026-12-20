import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidSecretToken } from '../telegram/auth.js';
import { CHAT_ID, makeTestApp, WEBHOOK_SECRET } from '../test/helpers.js';

const SECRET_HEADER = 'X-Telegram-Bot-Api-Secret-Token';

function messageUpdate(text: string, chatId = Number(CHAT_ID)) {
  return { update_id: 1, message: { message_id: 10, chat: { id: chatId }, text } };
}

function callbackUpdate(data: string, chatId = Number(CHAT_ID)) {
  return {
    update_id: 2,
    callback_query: { id: 'cb-1', data, message: { message_id: 77, chat: { id: chatId }, text: 'original' } },
  };
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('POST /webhook 인증', () => {
  it.each([
    ['Secret Token 없음', undefined],
    ['Secret Token 불일치', 'wrong-secret'],
    ['접두어만 일치', WEBHOOK_SECRET.slice(0, -1)],
  ])('%s → 200, 아무것도 처리하지 않음', async (_name, secret) => {
    const { app, commands, callbacks, telegram } = makeTestApp();
    const req = request(app).post('/webhook');
    const res = await (secret ? req.set(SECRET_HEADER, secret) : req).send(messageUpdate('/list'));
    expect(res.status).toBe(200);
    expect(commands.handle).not.toHaveBeenCalled();
    expect(callbacks.handle).not.toHaveBeenCalled();
    expect(telegram.sendMessage).not.toHaveBeenCalled();
  });

  it('다른 chat_id의 메시지·버튼 클릭 → 200, 처리하지 않음', async () => {
    const { app, commands, callbacks } = makeTestApp();
    const r1 = await request(app).post('/webhook').set(SECRET_HEADER, WEBHOOK_SECRET).send(messageUpdate('/list', 999));
    const r2 = await request(app)
      .post('/webhook')
      .set(SECRET_HEADER, WEBHOOK_SECRET)
      .send(callbackUpdate('approve:Qk0JZ5ca6oU', 999));
    expect([r1.status, r2.status]).toEqual([200, 200]);
    expect(commands.handle).not.toHaveBeenCalled();
    expect(callbacks.handle).not.toHaveBeenCalled();
  });

  it('chat 정보가 없는 업데이트도 무시한다', async () => {
    const { app, commands } = makeTestApp();
    const res = await request(app).post('/webhook').set(SECRET_HEADER, WEBHOOK_SECRET).send({ update_id: 3 });
    expect(res.status).toBe(200);
    expect(commands.handle).not.toHaveBeenCalled();
  });

  it('잘못된 JSON도 200으로 응답한다 (재전송 방지)', async () => {
    const { app } = makeTestApp();
    const res = await request(app)
      .post('/webhook')
      .set(SECRET_HEADER, WEBHOOK_SECRET)
      .set('Content-Type', 'application/json')
      .send('{bad');
    expect(res.status).toBe(200);
  });
});

describe('POST /webhook 분기', () => {
  it('허용된 채팅의 텍스트 메시지 → 명령어 처리', async () => {
    const { app, commands, callbacks } = makeTestApp();
    const res = await request(app).post('/webhook').set(SECRET_HEADER, WEBHOOK_SECRET).send(messageUpdate('/list'));
    expect(res.status).toBe(200);
    expect(commands.handle).toHaveBeenCalledWith('/list');
    expect(callbacks.handle).not.toHaveBeenCalled();
  });

  it('허용된 채팅의 버튼 클릭 → 콜백 처리', async () => {
    const { app, commands, callbacks } = makeTestApp();
    await request(app).post('/webhook').set(SECRET_HEADER, WEBHOOK_SECRET).send(callbackUpdate('approve:Qk0JZ5ca6oU'));
    expect(callbacks.handle).toHaveBeenCalledWith(expect.objectContaining({ id: 'cb-1', data: 'approve:Qk0JZ5ca6oU' }));
    expect(commands.handle).not.toHaveBeenCalled();
  });

  it('텍스트가 없는 메시지(스티커 등)는 무시한다', async () => {
    const { app, commands } = makeTestApp();
    await request(app)
      .post('/webhook')
      .set(SECRET_HEADER, WEBHOOK_SECRET)
      .send({ update_id: 4, message: { message_id: 1, chat: { id: Number(CHAT_ID) } } });
    expect(commands.handle).not.toHaveBeenCalled();
  });

  it('처리 중 오류가 나도 200을 반환하고 사용자에게 오류를 알린다', async () => {
    const { app, commands, telegram } = makeTestApp();
    commands.handle.mockRejectedValue(new Error('firestore down'));
    const res = await request(app).post('/webhook').set(SECRET_HEADER, WEBHOOK_SECRET).send(messageUpdate('/list'));
    expect(res.status).toBe(200);
    expect(telegram.sendMessage).toHaveBeenCalledWith('⚠️ 처리 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.');
  });

  it('오류 안내 발송까지 실패해도 200을 반환한다', async () => {
    const { app, commands, telegram } = makeTestApp();
    commands.handle.mockRejectedValue(new Error('firestore down'));
    telegram.sendMessage.mockRejectedValue(new Error('telegram down'));
    const res = await request(app).post('/webhook').set(SECRET_HEADER, WEBHOOK_SECRET).send(messageUpdate('/list'));
    expect(res.status).toBe(200);
  });
});

describe('isValidSecretToken', () => {
  it('정확히 일치할 때만 true', () => {
    expect(isValidSecretToken('abc', 'abc')).toBe(true);
    expect(isValidSecretToken('abcd', 'abc')).toBe(false);
    expect(isValidSecretToken('', 'abc')).toBe(false);
    expect(isValidSecretToken(undefined, 'abc')).toBe(false);
    expect(isValidSecretToken('abc', '')).toBe(false);
  });
});
