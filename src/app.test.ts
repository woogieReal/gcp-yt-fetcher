import request from 'supertest';
import { describe, expect, it } from 'vitest';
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

  it('X-Powered-By 헤더를 노출하지 않는다', async () => {
    const res = await request(makeTestApp().app).get('/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
