import type { RequestHandler } from 'express';
import { OAuth2Client } from 'google-auth-library';

export interface IdTokenPayload {
  email?: string;
  email_verified?: boolean;
}

/** Google이 서명한 ID 토큰을 검증한다. 서명·만료·발급자·audience가 맞지 않으면 예외를 던진다. */
export interface IdTokenVerifier {
  verify(idToken: string, audience: string): Promise<IdTokenPayload>;
}

export function createGoogleIdTokenVerifier(client = new OAuth2Client()): IdTokenVerifier {
  return {
    async verify(idToken, audience) {
      const ticket = await client.verifyIdToken({ idToken, audience });
      const payload = ticket.getPayload();
      if (!payload) throw new Error('ID 토큰 payload가 없습니다');
      return { email: payload.email, email_verified: payload.email_verified };
    },
  };
}

export interface PollAuthOptions {
  verifier: IdTokenVerifier;
  /** Cloud Scheduler가 토큰에 넣는 audience (= SERVICE_URL) */
  audience: string;
  /** 토큰을 발급한 서비스 계정 (= SCHEDULER_INVOKER_SA_EMAIL) */
  invokerEmail: string;
  /** 로컬 개발 전용. config에서 NODE_ENV=development일 때만 true가 된다. */
  skip: boolean;
}

/** Cloud Scheduler가 붙인 OIDC 토큰을 검증한다. Cloud Run이 공개 상태라 앱에서 직접 확인해야 한다. */
export function requirePollAuth({ verifier, audience, invokerEmail, skip }: PollAuthOptions): RequestHandler {
  return async (req, res, next) => {
    if (skip) {
      next();
      return;
    }
    const match = /^Bearer (.+)$/.exec(req.get('Authorization') ?? '');
    if (!match?.[1]) {
      res.status(401).json({ error: '인증 토큰이 필요합니다' });
      return;
    }
    try {
      const payload = await verifier.verify(match[1], audience);
      if (payload.email_verified !== true || payload.email?.toLowerCase() !== invokerEmail.toLowerCase()) {
        throw new Error('허용되지 않은 발급 주체');
      }
    } catch (err) {
      console.error(`poll: OIDC 검증 실패: ${(err as Error).message}`);
      res.status(401).json({ error: '인증에 실패했습니다' });
      return;
    }
    next();
  };
}
