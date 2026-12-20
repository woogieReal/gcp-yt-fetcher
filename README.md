# gcp-yt-fetcher
GCP Cloud Pub/Sub 기반으로 텔레그램 승인 이벤트를 비동기 큐로 전달해 유튜브 영상을 다운로드하는 애플리케이션

## 구성

| 영역 | 위치 | 설명 |
|---|---|---|
| 인프라 | `terraform/` | Firestore, Pub/Sub, Cloud Run, Cloud Scheduler, IAM, Secret Manager 등 |
| 제어 서버 | `src/` | TypeScript/Express. RSS 폴링(`/poll`), 텔레그램 Webhook(`/webhook`), `/health` |
| 로컬 워커 | `worker/` | Python/yt-dlp. Pub/Sub 구독 → 다운로드 → Google Drive 동기화 폴더 저장 |

설계 상세는 [`docs/blueprint.md`](docs/blueprint.md)를 참고한다.

## 제어 서버 로컬 실행

### 사전 조건

- Node.js 22, Docker
- gcloud 로그인 및 ADC 발급 (서비스 계정 키 파일은 쓰지 않는다)

```bash
gcloud auth login
gcloud auth application-default login
gcloud config set project woogie-sandbox-gcp
```

### 1. `.env` 작성

```bash
cp .env.example .env
```

비밀값 두 개는 Secret Manager에서 조회해 `.env`에 채운다.

```bash
gcloud secrets versions access latest --secret=yt-fetcher-telegram-bot-token   # TELEGRAM_BOT_TOKEN
gcloud secrets versions access latest --secret=telegram-webhook-secret         # TELEGRAM_WEBHOOK_SECRET
```

필수 환경 변수가 하나라도 비어 있으면 서버는 누락된 변수 이름을 출력하고 종료한다.

### 2. 실행

```bash
docker compose up --build
curl http://localhost:8080/health   # {"status":"ok"}
```

`src/`를 수정하면 `tsx watch`가 자동으로 재시작한다. 컨테이너는 호스트의 ADC 파일을 읽기 전용으로 마운트해 GCP에 인증한다.

### 3. 실제 텔레그램 봇으로 확인 (로컬)

Webhook이 등록되지 않은 상태에서 relay를 실행하면, 봇에 보낸 메시지·버튼 클릭이 로컬 서버의 `/webhook`으로 전달된다 (터널 도구 불필요).

```bash
docker compose up --build   # 터미널 1
npm run dev:relay           # 터미널 2 (getUpdates → http://localhost:8080/webhook)
```

봇과 처음 대화한다면 텔레그램에서 먼저 `/start`를 보내야 봇이 메시지를 보낼 수 있다.
로컬에서 `/poll`은 `SKIP_POLL_AUTH=true`(development 전용)일 때 `curl -X POST localhost:8080/poll`로 호출한다.

### 4. 운영 Webhook 등록

배포 후 Cloud Run이 실제 앱을 서비스할 때 한 번 실행한다 (`.env`의 `SERVICE_URL`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` 사용).

```bash
npm run webhook:set      # setWebhook + 명령어 메뉴
npm run webhook:delete   # 해제 (로컬 relay로 검증할 때)
```

### 5. 검사·테스트

```bash
npm ci
npm run typecheck
npm test
npm run build
```
