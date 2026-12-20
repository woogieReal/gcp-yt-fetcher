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

### 3. 검사·테스트

```bash
npm ci
npm run typecheck
npm test
npm run build
```
