import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { makeTestApp } from './test/helpers.js';

describe('createApp', () => {
  it('GET /health는 인증 없이 200을 반환한다', async () => {
    const res = await request(makeTestApp().app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('없는 경로는 404 JSON을 반환한다', async () => {
    const res = await request(makeTestApp().app).get('/no-such-path');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Not Found' });
  });

  it('처리되지 않은 에러는 내부 메시지 없이 500을 반환한다', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { app, poll } = makeTestApp({ config: { nodeEnv: 'development', skipPollAuth: true } });
    poll.poll.mockRejectedValue(new Error('db password=hunter2'));
    const res = await request(app).post('/poll');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Internal Server Error' });
    expect(JSON.stringify(res.body)).not.toContain('hunter2');
  });

  it('X-Powered-By 헤더를 노출하지 않는다', async () => {
    const res = await request(makeTestApp().app).get('/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
