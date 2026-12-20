import { Router } from 'express';
import type { PollService } from '../services/poll.service.js';

export function pollRouter(poll: PollService): Router {
  const router = Router();

  router.post('/', async (_req, res) => {
    // 실패는 Express 5가 에러 핸들러(500)로 넘기고, Scheduler가 retry_config에 따라 재시도한다.
    const result = await poll.poll();
    console.log(`poll: 완료 ${JSON.stringify(result)}`);
    res.status(200).json({ status: 'ok', ...result });
  });

  return router;
}
