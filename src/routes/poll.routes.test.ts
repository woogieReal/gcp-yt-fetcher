import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeVerifier, INVOKER_EMAIL, makeTestApp, SERVICE_URL } from '../test/helpers.js';

const verifier = fakeVerifier({
  good: { audience: SERVICE_URL, payload: { email: INVOKER_EMAIL, email_verified: true } },
  'other-sa': { audience: SERVICE_URL, payload: { email: 'attacker@p.iam.gserviceaccount.com', email_verified: true } },
  unverified: { audience: SERVICE_URL, payload: { email: INVOKER_EMAIL, email_verified: false } },
  'wrong-audience': { audience: 'https://other.run.app', payload: { email: INVOKER_EMAIL, email_verified: true } },
});

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('POST /poll', () => {
  it('Scheduler SA의 유효한 OIDC 토큰이면 폴링하고 결과 요약을 반환한다', async () => {
    const { app, poll } = makeTestApp({ verifier });
    poll.poll.mockResolvedValue({ channels: 3, newVideos: 2, failedChannels: 1, failedNotifications: 0 });
    const res = await request(app).post('/poll').set('Authorization', 'Bearer good');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', channels: 3, newVideos: 2, failedChannels: 1, failedNotifications: 0 });
    expect(verifier.verify).toHaveBeenCalledWith('good', SERVICE_URL);
  });

  it.each([
    ['토큰 없음', undefined],
    ['Bearer 형식 아님', 'good'],
    ['검증 실패', 'Bearer forged'],
    ['audience 불일치', 'Bearer wrong-audience'],
    ['다른 SA', 'Bearer other-sa'],
    ['email_verified=false', 'Bearer unverified'],
  ])('%s → 401, 폴링하지 않음', async (_name, authorization) => {
    const { app, poll } = makeTestApp({ verifier });
    const req = request(app).post('/poll');
    const res = await (authorization ? req.set('Authorization', authorization) : req);
    expect(res.status).toBe(401);
    expect(poll.poll).not.toHaveBeenCalled();
  });

  it('skipPollAuth가 켜져 있으면(development 전용) 토큰 없이 통과한다', async () => {
    const { app, poll } = makeTestApp({ verifier, config: { nodeEnv: 'development', skipPollAuth: true } });
    const res = await request(app).post('/poll');
    expect(res.status).toBe(200);
    expect(poll.poll).toHaveBeenCalled();
  });

  it('채널 목록 조회 등 폴링 자체가 실패하면 500을 반환한다 (Scheduler 재시도)', async () => {
    const { app, poll } = makeTestApp({ verifier });
    poll.poll.mockRejectedValue(new Error('firestore unavailable'));
    const res = await request(app).post('/poll').set('Authorization', 'Bearer good');
    expect(res.status).toBe(500);
  });

  it('GET /poll은 허용하지 않는다', async () => {
    const { app, poll } = makeTestApp({ config: { nodeEnv: 'development', skipPollAuth: true } });
    const res = await request(app).get('/poll');
    expect(res.status).toBe(404);
    expect(poll.poll).not.toHaveBeenCalled();
  });
});
