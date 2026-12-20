/** 스크립트 공용: Telegram Bot API 호출. 에러 메시지에 봇 토큰이 들어가지 않게 한다. */
export function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    console.error(`환경 변수 ${name}가 없습니다. npm 스크립트는 .env를 읽어 실행합니다.`);
    process.exit(1);
  }
  return value;
}

export async function telegramApi<T>(botToken: string, method: string, body: Record<string, unknown> = {}): Promise<T> {
  const res = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as { ok: boolean; result?: T; description?: string };
  if (!data.ok) throw new Error(`${method} 실패 (status ${res.status}): ${data.description ?? 'unknown'}`);
  return data.result as T;
}

export interface WebhookInfo {
  url: string;
  pending_update_count: number;
  last_error_message?: string;
}
