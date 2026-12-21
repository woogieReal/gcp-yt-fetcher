# gcp-yt-fetcher AI 에이전트 개발 가이드 & 시스템 설계서

본 문서는 AI 코딩 에이전트(Claude Code 등)가 단일 컨텍스트로 프로젝트를 파악하고 기능 구현, 인프라 배포, 동작 검증을 완결할 수 있도록 정의한 설계서다. 구현 코드는 포함하지 않으며, 무엇을 어떤 규칙으로 만들어야 하는지를 정의한다.

---

## 1. 프로젝트 개요 및 목표

* **목적:** 관심 유튜브 채널의 신규 영상을 자동 감지하여 텔레그램으로 승인 요청을 받고, 승인된 영상만 광고 없는 고화질 MP4로 다운로드해 아이폰·아이패드에서 쾌적하게 시청하는 개인용 자동화 파이프라인 구축
* **핵심 설계 원칙:**
  * **추가 비용 최소화 (Zero-Cost 지향):** 유료 플레이어나 추가 구독 없이 기존에 보유한 iOS/iPadOS **Google Drive 공식 앱**으로 즉시 재생 가능하도록 영상 포맷을 **H.264 + AAC MP4(최대 1080p)** 로 고정하여 저장
  * **클라우드 IP 차단 회피 (Hybrid 구조):** 24시간 감시 및 승인 인터페이스(Webhook)는 GCP 서버리스 인프라가 담당하고, 실제 영상 다운로드는 가정·사무실 회선을 쓰는 로컬 Mac 워커가 수행
  * **무중단 다중 기기 전환:** 회사 MacBook과 집 Mac mini 중 어느 기기가 켜져 있든 단일 메시지 큐에서 작업을 낚아채 처리하며, 둘 다 꺼져 있을 때는 대기열에 안전하게 보관

* **고정 인프라 정보:**
  * GCP Project ID: `woogie-sandbox-gcp` (`gcp-task-reminder`와 **공유**. 이 프로젝트 전용 리소스만 신규 생성한다)
  * GCP Project Number: `371125433847`
  * GCP Region: `asia-northeast3` (Seoul)
  * Cloud Run 서비스명: `yt-fetcher-api`
  * Cloud Run URL(결정적 URL): `https://yt-fetcher-api-371125433847.asia-northeast3.run.app`
  * Telegram Chat ID(화이트리스트): `8509618162` (`gcp-task-reminder`와 동일 인물, 재사용)
  * Telegram Bot: **신규 발급**. 기존 reminder 봇과 용도(명령어, 인라인 버튼)가 겹치면 메시지가 섞이므로 BotFather로 전용 봇을 새로 만든다. 코드·문서·Git에는 토큰을 절대 기록하지 않는다
  * 비밀값(텔레그램 봇 토큰, Webhook secret token): Secret Manager에 저장

---

## 2. 전체 시스템 아키텍처 및 데이터 흐름

```text
[YouTube Data API v3 — 채널 업로드 재생목록] (task 7에서 공개 RSS에서 교체)
       │
       │ ① 주기적 폴링 (Cloud Scheduler, 30분 간격)
       ▼
┌──────────────────────────────────────────────────────────────┐
│ Cloud Run: yt-fetcher-api (공개 서비스, 인증은 앱이 담당)    │
│   POST /poll      → Cloud Scheduler OIDC 토큰 검증           │
│   POST /webhook   → Telegram Secret Token + Chat ID 화이트리스트 │
│   GET  /health    → 인증 없음                                 │
│   런타임 SA: yt-fetcher-api@                                 │
└──────────────────────────────────────────────────────────────┘
       │ ② 기존 영상 ID 대조          ▲ ③ 채널/영상 CRUD
       ▼                              │
┌───────────────────┐                 │
│ Firestore          │ ◀───────────────┘
│  channels / videos │
└───────────────────┘
       │ ④ 신규 영상 발견 시 텔레그램 인라인 버튼 발송
       ▼
┌──────────────────────────────────────────────────────────────┐
│ Telegram Servers ──> 사용자 스마트폰 (승인 버튼 / 명령어)     │
└──────────────────────────────────────────────────────────────┘
       │ ⑤ [📥 드라이브 저장] 클릭 → POST /webhook
       ▼
┌──────────────────────────────────────────────────────────────┐
│ Cloud Pub/Sub Topic: yt-video-approved                        │
│ Subscription: yt-video-approved-worker (Pull, 최대 7일 보존) │
└──────────────────────────────────────────────────────────────┘
       │
       ├─────────────────┬─────────────────┐
       ▼ (출근 시 활성)   ▼ (퇴근 후 활성)
 [회사 MacBook 워커]   [집 Mac mini 워커]   (경쟁적 소비자, 둘 다 Pull 방식 상시 구독)
       │                     │
       └──────────┬──────────┘
                   │ ⑥ yt-dlp + ffmpeg 로 iOS 호환 MP4 다운로드
                   ▼
       [로컬 Google Drive 동기화 폴더]
                   │ ⑦ 시작/완료 상태를 텔레그램으로 피드백
                   ▼
    [iPhone / iPad Google Drive 공식 앱에서 시청]
```

### 인증 모델

Telegram과 Cloud Scheduler 모두 Cloud Run IAM용 ID 토큰을 자동으로 붙이지 않으므로, `gcp-task-reminder`의 `/trigger`와 동일하게 Cloud Run 서비스는 공개(`allUsers` invoker)로 두고 **앱 레벨에서 경로별로 인증을 검증**한다.

| 경로 | 호출 주체 | 인증 방식 | 실패 시 |
|---|---|---|---|
| `GET /health` | 누구나 | 없음 | - |
| `POST /poll` | Cloud Scheduler | OIDC 토큰 검증 (audience = `SERVICE_URL`, 발급 SA = `yt-fetcher-scheduler-invoker`) | `401` |
| `POST /webhook` | Telegram | `X-Telegram-Bot-Api-Secret-Token` 헤더 대조 + 발신자 `chat_id` 화이트리스트 | 즉시 `200` 반환 후 무시 (Telegram 재시도 폭주 방지) |

**Webhook 이중 잠금 (기존 blueprint 보안 설계 유지)**
1. **발신자 Chat ID 화이트리스트 검증:** 수신된 메시지·버튼 클릭 이벤트의 발신자 ID가 `TELEGRAM_CHAT_ID`와 다르면 모든 명령을 무시하되, Telegram에는 항상 `200`을 반환해 재전송을 막는다
2. **Webhook Secret Token 검증:** `setWebhook` 등록 시 설정한 비밀 토큰 헤더를 대조하여 공식 Telegram 서버가 아닌 외부 HTTP 호출을 차단
3. **시크릿 관리:** 봇 토큰, Webhook 시크릿, GCP 인증 정보는 Git 레포지토리에서 철저히 배제하고 Secret Manager로 관리

---

## 3. 기술 스택 및 제약 조건

클라우드 제어 서버는 `gcp-task-reminder`와 동일한 스택을 재사용해 Terraform·CI/CD 패턴을 그대로 가져간다. 로컬 워커는 `yt-music-downloader`의 다운로드 로직을 재사용하기 위해 Python을 쓴다 — **두 언어가 공존**하는 구조다.

### 3.1 클라우드 제어 서버 (`src/`)

* **Language & Runtime:** TypeScript, Node.js 22 LTS
* **Framework:** Express
* **GCP SDK:** `@google-cloud/firestore`, `@google-cloud/pubsub`
* **HTTP Client:** `axios` (Telegram API, YouTube Data API v3, 채널 페이지 조회)
* **신규 영상 감지:** YouTube Data API v3 (`playlistItems.list`·`channels.list`, API 키는 Secret Manager). task 3에서 쓰던 공개 RSS + `fast-xml-parser`는 task 7에서 제거
* **Compute:** Cloud Run (v2 API)
* **Local Dev:** Docker Compose, `tsx watch` 핫 리로드
* **CI/CD:** GitHub Actions, Workload Identity Federation (키 없음)
* **Container Registry:** Artifact Registry
* **Secret:** Secret Manager
* **IaC:** Terraform >= 1.11, Google Provider `~> 8.0`, Random Provider `~> 3.7`, state는 GCS backend (`gs://woogie-sandbox-gcp-tfstate`, prefix `gcp-yt-fetcher` — `gcp-task-reminder`와 버킷은 공유하고 prefix로 state를 분리)

### 3.2 로컬 다운로드 워커 (`worker/`)

* **Language & Runtime:** Python 3.11+
* **핵심 라이브러리:** `yt-dlp`, `ffmpeg`(시스템 설치), `google-cloud-pubsub`, `requests`
* **상시 실행:** macOS `launchd` (LaunchAgent plist)로 로그인 시 자동 기동, 두 Mac 모두 등록
* **GCP 인증:** 서비스 계정 키 파일을 쓰지 않는다. 각 Mac에서 `gcloud auth application-default login`으로 소유자 본인 계정 ADC를 발급해 `pubsub.subscriber` 권한으로 Pull

### 3.3 공통 제약 사항

* 환경 구분(Dev/Prod) 없이 단일 환경 구성
* 서비스 계정 키 파일(`*.json`)을 생성·사용하지 않는다. 로컬(제어 서버 개발)은 gcloud ADC, Cloud Run은 연결된 서비스 계정, GitHub Actions는 WIF, 로컬 워커는 소유자 계정 ADC를 사용한다
* 인프라는 Terraform으로만 정의한다. 예외: 텔레그램 봇 생성(BotFather)은 콘솔/챗 밖에서 수동 처리
* 애플리케이션(제어 서버) 배포는 GitHub Actions가 수행한다. 로컬 워커는 CI/CD 대상이 아니며 각 Mac에 수동 배포한다(8장 "로컬 워커 갱신" 참고)
* `terraform apply`, `git commit`, `git push`는 사용자가 직접 실행한다. 에이전트는 코드를 작성하고 `fmt`·`validate`·`plan`, 빌드·테스트까지만 수행한다

---

## 4. 디렉터리 구조

```text
gcp-yt-fetcher/
├── terraform/
│   ├── versions.tf             # terraform / provider 버전, GCS backend
│   ├── variables.tf
│   ├── apis.tf                 # 필요 API 활성화
│   ├── firestore.tf             # Firestore (Native) 데이터베이스, 인덱스
│   ├── pubsub.tf                # Topic + Pull Subscription
│   ├── scheduler.tf             # Cloud Scheduler job (/poll 호출)
│   ├── run.tf                   # Cloud Run 서비스 및 공개 invoker 바인딩
│   ├── iam.tf                   # 런타임 SA, scheduler invoker SA, IAM 바인딩
│   ├── secrets.tf                # Secret Manager 시크릿/버전
│   ├── registry.tf              # Artifact Registry 저장소 + cleanup policy
│   ├── github.tf                # WIF Provider(이 repo 전용) + 배포용 SA
│   └── outputs.tf
├── .github/
│   └── workflows/
│       └── deploy.yml          # main push 시 Cloud Run 자동 배포 (제어 서버만)
├── src/
│   ├── index.ts                 # 설정 로드, 서버 기동(listen)
│   ├── app.ts                   # Express 앱 생성 함수 (테스트에서 직접 호출)
│   ├── config.ts                # 환경 변수 로드·검증
│   ├── auth/
│   │   └── oidc.ts              # /poll Scheduler OIDC 토큰 검증 (ID 토큰 검증기 + 미들웨어)
│   ├── routes/
│   │   ├── poll.routes.ts       # /poll (Scheduler → 신규 영상 폴링 트리거)
│   │   └── webhook.routes.ts    # /webhook (Telegram)  ※ /health는 app.ts에 직접 정의
│   ├── telegram/
│   │   ├── auth.ts              # Secret Token 검증, Chat ID 화이트리스트
│   │   ├── commands.ts          # /add, /list, /remove, 영상 링크 단축 등록
│   │   ├── callbacks.ts         # 인라인 버튼(승인/무시) 처리
│   │   ├── client.ts            # sendMessage, editMessageText, answerCallbackQuery
│   │   └── types.ts             # 사용하는 Telegram Update 최소 타입
│   ├── services/
│   │   ├── feed.service.ts      # YouTube Data API: 업로드 재생목록(쇼츠 제외)·채널·영상 조회 (task 7, rss.service.ts 대체)
│   │   ├── poll.service.ts      # 채널 순회 → 신규 영상 선별 → 승인 요청 발송
│   │   ├── channel-resolver.service.ts  # URL → 채널 ID 추출
│   │   ├── channel.service.ts   # Firestore channels CRUD
│   │   ├── video.service.ts     # Firestore videos 기록·상태 관리
│   │   └── pubsub.service.ts    # 다운로드 작업 발행
│   ├── test/
│   │   └── helpers.ts           # 테스트 공용 헬퍼 (testConfig, makeTestApp)
│   └── **/*.test.ts             # 테스트는 대상 파일 옆에 둔다 (예: config.test.ts). 빌드(tsconfig.build.json)에서 제외
├── worker/
│   ├── requirements.txt         # + requirements-dev.txt(pytest), pytest.ini, .env.example
│   ├── main.py                  # Pub/Sub Pull 루프, 데몬 엔트리포인트, ack deadline 연장·실패 정책
│   ├── downloader.py            # yt-dlp 다운로드 (yt-music-downloader 패턴 포팅), 실패 영구/일시 분류
│   ├── notifier.py              # 텔레그램 상태 알림 (시작/완료/실패)
│   ├── config.py                # worker/.env 로드·검증
│   ├── launchd/
│   │   ├── com.woogie.ytfetcher.worker.plist   # 템플릿 (자리표시자)
│   │   ├── install.sh           # 경로 치환 → ~/Library/LaunchAgents 등록·재등록
│   │   └── uninstall.sh
│   └── test/                    # pytest (yt-dlp·Pub/Sub·Telegram mock)
├── scripts/                     # tsx로 실행 (빌드 대상 아님, typecheck 대상)
│   ├── set-webhook.ts           # 운영 Webhook 등록/해제 + 명령어 메뉴 (npm run webhook:set / webhook:delete)
│   ├── dev-relay.ts             # 로컬 검증: getUpdates → localhost /webhook 전달 (npm run dev:relay)
│   └── telegram-api.ts          # 스크립트 공용 Telegram API 호출
├── docs/
│   └── blueprint.md
├── Dockerfile                    # 제어 서버용 멀티 스테이지 빌드
├── .dockerignore
├── compose.yaml
├── .env.example
├── .gitignore
├── package.json
├── tsconfig.json
├── tsconfig.build.json
├── vitest.config.ts
├── README.md
└── LICENSE
```

---

## 5. 단계별 구현 명세 (AI 에이전트 작업 지침)

### 작업(Task) 구성과 Phase 매핑

구현은 PDCA 방식(`/new-task` → 구현 → `/check-task` → `/act-task` → `/work-log`)으로 진행하며, 아래 task 순서를 따른다. Phase는 **무엇을 만드는지**(명세 단위), task는 **어떤 순서로 만들고 검증하는지**(작업 단위)를 나타내므로 순서가 다르다.

| 순서 | Task (`docs/{n}_{name}/`) | 포함하는 명세 | 핵심 완료 기준 | 구현 시 확인 항목 |
|---|---|---|---|---|
| 1 | `gcp-infra-terraform` | Phase 0, Phase 1 | `terraform fmt -check`·`validate` 통과, apply 후 `plan` 변경 없음, `SERVICE_URL` postcondition 통과, output 값 확인 | 기존 `github` WIF 풀을 재사용할 수 있는지, 아니면 provider를 분리해야 하는지 `gcp-task-reminder`의 `github.tf` 확인 후 결정 |
| 2 | `project-init` | 제어 서버 골격(`package.json`, `tsconfig.json`), `config.ts`, `/health`, Phase 4, Phase 5 일부 | `typecheck`·`test` 통과, `docker compose up` 후 `/health` `200` | - |
| 3 | `rss-detector` | Phase 2 중 RSS 폴링, Firestore 신규 영상 판별, `/poll` | 단위 테스트 통과, 로컬에서 실제 RSS 피드로 신규 영상 선별 성공 | 채널마다 RSS 피드 요청 간 호출 간격을 두어 과도한 폴링을 피할지 결정 |
| 4 | `telegram-bot` | Phase 2 중 Webhook 등록/검증, 인라인 버튼, `/add` `/list` `/remove`, 영상 링크 단축 등록, Pub/Sub 발행 | 인증 테스트 통과, 실제 봇으로 전체 명령어·버튼 동작 확인 | `/add`에 채널 핸들(`@handle`)·구 URL(`/c/`, `/user/`)이 들어올 때 채널 ID 추출 방식을 구현 중 실제 페이지 구조로 검증 (5.2절 "기술적 리스크" 참고) |
| 5 | `local-worker` | Phase 3 전체 | 단위 테스트 통과(다운로드 로직은 mock), 로컬에서 실제 큐 메시지 Pull → 다운로드 → Drive 폴더 저장까지 1회 성공 | `yt-music-downloader`의 `get_js_challenge_opts()` 그대로 포팅, 포맷 필터를 MP4(H.264+AAC)로 교체 |
| 6 | `cicd-pipeline` | Phase 6, GitHub 저장소 설정 | `main` push 후 Actions 성공, 새 리비전 배포 확인 | 워크플로 트리거 경로를 `src/`, `test/` 등 제어 서버 관련 파일로 한정(`worker/` 변경은 트리거하지 않음) |
| 7 | `youtube-data-api` | (추가) 신규 영상 감지 소스를 공개 RSS → YouTube Data API v3로 교체 | 운영 폴링에서 등록 채널 전부 조회 성공(`failedChannels: 0`), API 키가 Git·state·로그에 없음 | 운영에 채널 12개 등록 후 RSS가 요청의 70~80%를 503으로 반환(Cloud Run 12개 중 10개 실패)해 task 6 이후 추가 |
| 8 | `deploy-verification` | 7장 시나리오 | 운영 환경 E2E 성공 (신규 영상 감지 → 승인 → 두 Mac 중 하나가 다운로드 → Drive 반영 → iOS 재생) | - |
| 9 | `skip-shorts` | (추가) 정기 폴링에서 쇼츠 제외 (`UULF` 재생목록, 404 시 `UU` − `UUSH`) | 운영 폴링에서 등록 채널 전부 조회 성공, 쇼츠 알림 없음 | 운영 사용 중 사용자 요청(쇼츠는 다운로드하지 않음)으로 추가 |

**진행 상태:** task 1(`gcp-infra-terraform`) 완료 (2026-12-18, PASS). GCP 인프라(Firestore, Pub/Sub, Cloud Run, Cloud Scheduler, IAM, Secret Manager, Artifact Registry, GitHub WIF) 34개 리소스 배포 완료. task 2(`project-init`) 완료 (2026-12-20, PASS). 제어 서버 골격(`config.ts`, `/health`), vitest·supertest 테스트, Dockerfile·compose 로컬 개발 환경 구성. task 3(`rss-detector`) 완료 (2026-12-20, PASS). `/poll`(Scheduler OIDC 검증) → RSS 신규 영상 감지 → Firestore `pending_approval` 기록 → 텔레그램 승인 요청 발송. task 4(`telegram-bot`) 완료 (2026-12-20, PASS). `/webhook`(Secret Token + Chat ID), `/add` `/list` `/remove`, 승인/무시 버튼, 영상 링크 단축 등록, Pub/Sub 발행, YouTube RSS 503 재시도. 운영 Webhook 등록(`npm run webhook:set`)은 task 6 배포 후 실행. task 5(`local-worker`) 완료 (2026-12-20, PASS). Python 워커(Pub/Sub Pull, H.264+AAC MP4 짧은 변 1080p, Drive 저장, 텔레그램 알림, 실패 분류·lease 연장), Mac mini에 launchd 등록. 회사 MacBook은 README 절차로 등록 예정. task 6(`cicd-pipeline`) 완료 (2026-12-20, PASS). GitHub Actions(WIF) 자동 배포 + 스모크 테스트, 첫 배포로 실제 앱 서비스 시작, 운영 Webhook 등록, Scheduler 실제 OIDC 호출 확인. task 7(`youtube-data-api`, 추가) 완료 (2026-12-20, PASS). 공개 RSS 503(요청의 70~80%) 때문에 신규 영상 감지를 YouTube Data API v3로 교체, API 키는 Secret Manager(write-only) → Cloud Run. 운영 폴링 12/12 채널 성공. task 8(`deploy-verification`) 완료 (2026-12-20, PASS). 실제 신규 영상(침착맨)으로 감지 → 승인 → Mac mini 다운로드 → Drive → iOS 재생 E2E 성공, 영상 링크 단독 전송·보호·로그·큐 확인, 영상 정보 조회를 YouTube Data API `videos.list`로 변경. task 9(`skip-shorts`, 추가) 완료 (2026-12-20, PASS). 정기 폴링이 `UULF` 재생목록을 조회해 쇼츠를 알리지 않음(`UULF` 404 시 `UU` − `UUSH`), 운영 14/14 채널 성공. **전체 task 완료.** 회사 MacBook 워커 등록 완료 (2026-12-21) — `DEVICE_NAME=MacBook`, launchd 상시 실행 중, pytest 54개 통과. **두 Mac 모두 워커 등록 완료, 남은 사용자 작업 없음.** 각 task의 작업계획·검증결과·작업내역은 `docs/{n}_{name}/`에 있다.

**task 진행 규칙** (`gcp-task-reminder`와 동일)
* **순서 제약:** task 6(`cicd-pipeline`)은 반드시 task 4(`telegram-bot`) 이후 진행한다. task 3의 `/poll`은 인증 없이 로컬에서만 호출해 검증한다.
* **커밋:** task가 끝날 때(`/work-log` 이후)마다 커밋해서 다음 task의 `git diff`에 이전 변경이 섞이지 않게 한다.
* **실행 주체:** `terraform apply`, `git commit`, `git push`는 사용자가 직접 실행한다.

### 5.1 기존 기능 명세 (영역별, 유지)

#### A. 클라우드 제어 영역 (GCP 서버리스)

1. **신규 영상 자동 감지 (`Cloud Scheduler` + `Cloud Run /poll`)**
   * 내 유튜브 계정 연동(OAuth) 없이 각 채널의 최근 업로드를 주기적으로 조회 — 원안은 공개 RSS(`feeds/videos.xml`)였으나 503이 잦아 task 7에서 YouTube Data API v3(API 키, 업로드 재생목록 `playlistItems.list`)로 교체
   * Firestore `videos`에 기록된 기존 영상 ID와 대조하여 신규 영상만 선별
   * 새 영상 발견 시 텔레그램으로 영상 정보와 함께 **`[📥 드라이브 저장]`**, **`[❌ 무시]`** 인라인 버튼 전송
2. **텔레그램 양방향 리모컨 (`POST /webhook`)**
   * **인라인 버튼 응답:**
     * `[📥 드라이브 저장]` 선택 시 다운로드 대기열(Pub/Sub)에 작업 등록 후 메시지를 *"⏳ 다운로드 대기열 등록 완료"* 상태로 갱신(`editMessageText`)
     * `[❌ 무시]` 선택 시 대기열에 넣지 않고 *"🗑️ 무시 처리됨"*으로 갱신
   * **채팅 명령어 기반 채널 관리:**
     * `/add <채널 URL 또는 영상 URL>`: 페이지에서 고유 채널 ID를 자동 추출해 Firestore `channels`에 추가
     * `/list`: 현재 감시 중인 채널 목록 조회
     * `/remove <번호 또는 채널명>`: 감시 목록에서 제외
     * *(단축 기능)* 명령어 없이 유튜브 영상 링크만 단독 전송 시, 채널 등록·승인 절차 없이 해당 영상만 즉시 다운로드 대기열에 추가
3. **작업 대기열 (`Cloud Pub/Sub`)**
   * 승인된 다운로드 요청을 보관하는 우체통 역할 (활성 기기가 없을 경우 최대 7일간 메시지 보존)

#### B. 로컬 다운로드 영역 (회사 MacBook & 집 Mac mini)

1. **경쟁적 소비자(Competing Consumers) 워커 동작**
   * 두 Mac 모두 **동일한 단일 Pub/Sub Subscription**을 구독하며 백그라운드 데몬(launchd)으로 상시 실행
   * 외부 포트포워딩이나 고정 IP 없이 로컬에서 GCP로 연결을 뻗는 Outbound Pull 방식 사용
   * 켜져 있는 기기 한 곳만 메시지를 수신해 중복 다운로드를 방지하며, 다운로드가 완전히 끝난 시점에 ACK를 보내 유실 차단
2. **iOS 호환 포맷 고정 & 드라이브 동기화**
   * Google Drive 공식 앱에서 별도 변환 오류 없이 바로 재생되도록 비디오(H.264)와 오디오(AAC) 스트림을 1080p 이하 MP4로 병합 저장
   * 저장 경로를 **Google Drive for Desktop 동기화 폴더**로 지정하여, 다운로드 완료 즉시 백그라운드에서 클라우드로 자동 업로드
3. **진행 상태 피드백**
   * 작업 시작 시(*"💻 [기기명] 다운로드 시작"*)와 완료 시(*"✅ Google Drive 저장 완료"*) 텔레그램으로 상태 알림 발송

### 5.2 Phase 0: 수동 사전 작업

1. **Telegram 봇 생성:** BotFather에서 신규 봇 생성 → 토큰 확보. 이후 Terraform apply로 Secret Manager에 넣는다
2. **로컬 Google Drive 동기화:** 두 Mac 모두 Google Drive for Desktop 설치, 동기화 폴더 경로를 확인해 `worker/.env`의 `DRIVE_SYNC_PATH`에 기록
3. **채널 ID 추출 기술 검증 (리스크):** `/add` 명령이 받는 URL은 `/channel/UC...`(채널 ID 그대로 노출), `@handle`, `/c/이름`, `/user/이름` 등 다양한 형태다. ID가 URL에 없는 경우 채널 페이지 HTML을 조회해 `"channelId":"UC..."` 패턴이나 canonical 링크를 파싱해야 하며, YouTube 페이지 구조 변경에 취약하다. task 4 구현 시작 전에 실제 채널 페이지 몇 개를 조회해 파싱 방식을 확정한다

### 5.3 Phase 1: Terraform 인프라 정의 (`terraform/`)

모든 리소스는 `var.project_id`, `var.region`을 참조하며 값을 하드코딩하지 않는다.

**`versions.tf`**: `gcp-task-reminder`와 동일 버전 제약. backend는 같은 GCS 버킷(`woogie-sandbox-gcp-tfstate`)을 쓰되 prefix를 `gcp-yt-fetcher`로 분리해 state가 섞이지 않게 한다.

**`variables.tf`** (주요 항목)

| 변수 | 기본값 | 비고 |
|---|---|---|
| `project_id` | `woogie-sandbox-gcp` | |
| `region` | `asia-northeast3` | |
| `telegram_chat_id` | `8509618162` | |
| `telegram_bot_token` | 없음 | sensitive + ephemeral, `TF_VAR_telegram_bot_token`으로만 주입 |
| `telegram_bot_token_version` / `telegram_webhook_secret_version` | `"1"` | 교체 시 +1 |
| `placeholder_image` | `us-docker.pkg.dev/cloudrun/container/hello` | 최초 서비스 생성용 |
| `github_repository` | `woogieReal/gcp-yt-fetcher` | WIF 접근 허용 저장소 |

**`apis.tf`** — 활성화할 API: `run`, `firestore`, `pubsub`, `cloudscheduler`, `artifactregistry`, `secretmanager`, `iam`, `iamcredentials`, `sts`, `cloudresourcemanager`

**`firestore.tf`**
* `google_firestore_database` (Native 모드, `asia-northeast3`, 프로젝트당 `(default)` 데이터베이스는 1개만 가능하므로 다른 용도로 이미 쓰고 있지 않은지 apply 전 확인)
* 컬렉션: `channels`(`channelId`, `title`, `addedAt`), `videos`(`videoId`, `channelId`, `title`, `publishedAt`, `status`: `pending_approval`/`queued`/`ignored`, `addedAt`)
* `videos`를 `channelId` + `publishedAt` 역순으로 조회하는 쿼리가 필요하면 복합 색인을 `google_firestore_index`로 추가

**`pubsub.tf`**
* Topic `yt-video-approved`
* Pull Subscription `yt-video-approved-worker`: ack deadline 600초(다운로드 시간을 고려), 메시지 보존 7일, 최대 재전송 횟수 제한 없음(at-least-once 허용, 8장 참고)

**`scheduler.tf`**
* Job `rss-poll-job`: HTTP 타깃 `${SERVICE_URL}/poll`, cron `*/30 * * * *`, 시간대 `Asia/Seoul`, OIDC 토큰(발급 SA = `yt-fetcher-scheduler-invoker`, audience = `SERVICE_URL`)

**`iam.tf`** — 런타임 서비스 계정 2개

| SA | 용도 | 부여 권한 |
|---|---|---|
| `yt-fetcher-api` | Cloud Run 런타임 | Firestore `datastore.user`, Pub/Sub `pubsub.publisher`(topic), `yt-fetcher-scheduler-invoker`에 `iam.serviceAccountUser`, 두 시크릿에 `secretmanager.secretAccessor` |
| `yt-fetcher-scheduler-invoker` | Cloud Scheduler가 `/poll`을 호출할 때의 신원 | 없음 (OIDC 토큰 발급 주체로만 사용) |

**`run.tf`** — Cloud Run 서비스 `yt-fetcher-api`
* 모든 트래픽 허용, 런타임 SA `yt-fetcher-api`, 인스턴스 0~1개(개인 용도라 동시성 낮음)
* `allUsers`에 `run.invoker` 부여
* 환경 변수: `NODE_ENV`, `GCP_PROJECT_ID`, `GCP_LOCATION`, `PUBSUB_TOPIC`, `SERVICE_URL`, `SCHEDULER_INVOKER_SA_EMAIL`, `TELEGRAM_CHAT_ID`, `TELEGRAM_BOT_TOKEN`(시크릿), `TELEGRAM_WEBHOOK_SECRET`(시크릿)
* 계산한 `SERVICE_URL`이 실제 서비스 URL 목록에 없으면 apply를 실패시키는 postcondition을 둔다

**`secrets.tf`** — `yt-fetcher-telegram-bot-token`(값: `var.telegram_bot_token`), `telegram-webhook-secret`(값: ephemeral `random_password`, `gcp-task-reminder`의 `session-secret`과 동일 패턴). 둘 다 write-only 속성 사용. secret_id는 프로젝트 전체에서 유일해야 하는데 `gcp-task-reminder`가 이미 `telegram-bot-token`을 쓰고 있어 `yt-fetcher-` 접두어를 붙임(task 1에서 409 충돌로 확인됨)

**`registry.tf`** — Artifact Registry 저장소 `yt-fetcher`, cleanup policy `keep-recent-5` + `delete-others` (`gcp-task-reminder`와 동일 패턴)

**`github.tf`** — `gcp-task-reminder`가 이미 만든 WIF 풀 `github`을 재사용할지, 이 repo 전용 provider를 새로 추가할지는 task 1에서 기존 `github.tf` state를 확인 후 결정한다 (리소스 재정의 충돌 방지가 우선). 배포용 SA `yt-fetcher-deployer`는 신규 생성하며 권한은 `gcp-task-reminder`의 `reminder-deployer`와 동일한 구조(Artifact Registry `writer`, Cloud Run `developer`, 런타임 SA에 `serviceAccountUser`)로 구성한다.

**`outputs.tf`**: `service_url`, `image_repository`, `pubsub_topic`, `pubsub_subscription`, `firestore_database`, `api_sa_email`, `scheduler_invoker_sa_email`, `workload_identity_provider`, `deployer_sa_email`, `github_setup_reminder`

### 5.4 Phase 2: 제어 서버 구현 (`src/`)

**`config.ts`**: 필수 환경 변수 누락 시 기동 즉시 종료. `.env`는 Compose/Cloud Run이 주입하며 앱 코드는 직접 읽지 않는다 (`gcp-task-reminder`와 동일 규칙).

**API/Webhook 명세**

| 메서드·경로 | 인증 | 요청 | 성공 응답 | 비고 |
|---|---|---|---|---|
| `GET /health` | 없음 | - | `200` | |
| `POST /poll` | OIDC | - | `200` | 전체 채널 순회(YouTube Data API), 신규 영상 있으면 텔레그램 발송 |
| `POST /webhook` | Secret Token + Chat ID | Telegram Update 객체 | `200` (항상) | 명령어/버튼 분기 처리. 미인증 요청도 `200`으로 응답해 Telegram 재시도를 막되 실제 처리는 하지 않음 |

**신규 영상 폴링 (`feed.service.ts`, task 7에서 RSS → YouTube Data API v3)**
* 등록된 모든 채널의 업로드 재생목록(`UU` + 채널 ID의 `UC` 뒤 부분)을 `playlistItems.list?part=snippet,contentDetails&maxResults=15`(1유닛)로 순회 조회해 Firestore 기존 ID와 대조. 게시 시각은 `contentDetails.videoPublishedAt`(없으면 비공개·삭제 영상이라 건너뜀), 채널 제목은 `snippet.channelTitle`
* (task 9 변경) **쇼츠 제외:** 업로드 재생목록 `UU` 대신 일반 영상만 담긴 `UULF`(쇼츠·라이브 다시보기 제외)를 조회한다(비용 동일 1유닛). `UULF`·`UUSH`(쇼츠)는 비공식 재생목록이라 `UULF`가 404면 `UU`에서 `UUSH` 최근 15개에 든 영상을 뺀다(3유닛, `console.warn` 기록). `UUSH`도 404면(쇼츠 없는 채널) `UU`를 그대로 쓰고, `UU`까지 404면 채널 없음. 2026-12-20 운영 채널 14개 확인: 전부 `UU` ≈ `UULF` + `UUSH`, 쇼츠가 없는 채널 3개는 `UUSH`가 404. 영상 링크 직접 전송(수동 다운로드)은 쇼츠도 그대로 지원
* API 키는 `X-Goog-Api-Key` 헤더로 보낸다(URL·로그에 키가 남지 않게). 키는 YouTube Data API로만 제한해 gcloud로 발급하고 ephemeral 변수 → write-only 시크릿 버전(`yt-fetcher-youtube-api-key`) → Cloud Run env `YOUTUBE_API_KEY`
* 할당량: 무료 일 10,000유닛. 폴링은 채널당 1유닛(채널 12개 × 48회 ≈ 576유닛/일). 채널이 200개를 넘으면 한도에 가까워진다
* 오류: 5xx·429·네트워크는 0.5/1.5/3초 간격 최대 4회 시도, 403(할당량·키)·400은 재시도 없이 사유(`quotaExceeded` 등) 기록, 404(`playlistNotFound`)는 채널 없음
* **RSS를 버린 이유(2026-12-20 측정):** 공개 RSS는 요청의 70~80%가 503 — Cloud Run 폴링 1회에서 12개 채널 중 10개가 4회 재시도까지 실패(60초 소요), 로컬 회선도 12개 중 5개 실패. 같은 12개 채널을 Data API로는 재시도 없이 12/12 성공(4.5초)
* 신규 영상마다 `videos` 문서를 `status: pending_approval`로 생성하고 텔레그램 발송
* (task 3 결정) 채널의 `addedAt` 이후 게시된 영상만 신규 후보로 본다. 피드가 최근 15개를 돌려주므로 채널 추가 직후 과거 영상이 한꺼번에 알림으로 오는 것을 막고, 이전 영상은 Firestore 조회도 하지 않는다
* (task 3 결정) `videos/{videoId}`를 `create()`로 먼저 선점한 뒤 발송한다. 폴링이 겹쳐도 한쪽만 발송하며, 발송 실패 시 문서를 삭제해 다음 폴링에서 재시도한다
* (task 3 결정) 채널은 순차 조회(요청당 타임아웃 10초)하고 인위적 지연은 두지 않는다. 조회 실패 채널만 건너뛰고 나머지는 계속 처리하며, 채널 목록 조회 실패는 `500`으로 응답해 Scheduler가 재시도한다
* 인라인 버튼 `callback_data`: `approve:<videoId>` / `ignore:<videoId>` (task 4 콜백 처리가 파싱)
* **봇 대화 시작 필요:** 텔레그램 봇은 사용자가 먼저 `/start`하지 않으면 메시지를 보낼 수 없다(`400 chat not found`). Phase 0에서 봇 생성 후 반드시 대화를 시작해 둔다

**채널 ID 추출 (`channel-resolver.service.ts`)**
* `/channel/UC...` 형태는 URL에서 바로 추출
* `@handle`, `/c/`, `/user/` 형태는 채널 페이지를 조회해 `channelId` 패턴을 파싱 (5.2절 리스크 참고)
* 영상 URL이 들어오면 비디오 페이지에서 채널 ID를 역으로 추출 → (task 8 변경) YouTube Data API `videos.list`(1유닛)로 업로드 채널 ID를 찾고, API 장애일 때만 페이지 파싱으로 대체
* (task 4 확정, 2026-12-20 실제 페이지 확인) 채널 페이지는 `<link rel="canonical" href=".../channel/UC…">`(대체: `"externalId"`), 영상 페이지는 `"videoDetails"` 이후의 `"channelId"`(추천 영상 채널과 섞이지 않게), 제목은 `og:title`. 없는 핸들은 404. 한글 등 유니코드 핸들은 인코딩해 요청
* 채널 존재·제목은 YouTube Data API `channels.list`(1유닛)로 확인한다(task 7, 이전엔 RSS `<feed><title>`). 결과가 비면 없는 채널로 거부한다. 사용자 입력 URL은 그대로 요청하지 않고 호스트(`youtube.com`·`www.`·`m.`·`youtu.be`)와 경로를 검증한 뒤 `https://www.youtube.com/...`으로 재구성한다(SSRF 방지)
* **채널 조회 일시 장애:** `/add`에서 채널 조회가 재시도 후에도 실패하면 채널 ID를 임시 제목으로 등록하고 다음 폴링에서 피드의 채널 제목으로 갱신한다 (task 4에서 RSS 503 대응으로 도입, task 7에서 Data API로 바뀐 뒤에도 유지)

**명령어/콜백 처리 (`telegram/`)**
* `/add`, `/list`, `/remove`는 Firestore `channels` CRUD로 직결
* 영상 링크 단독 전송은 `videos` 상태 생성 없이 바로 Pub/Sub 발행. 제목·채널은 `videos.list`로 조회(API에 없는 영상은 발행하지 않고 안내, API 장애면 videoId만으로 발행)
  * (task 8 발견) Cloud Run(GCP IP)이 받는 영상 페이지는 로컬과 구조가 달라 `og:title`이 없거나 `videoDetails` 뒤 첫 `title`이 영상 제목이 아니었다("28K" 등). 데이터센터 IP에서 페이지 파싱으로 영상 정보를 얻는 방식은 신뢰할 수 없다
* 인라인 버튼 콜백은 `answerCallbackQuery`로 Telegram 클라이언트의 로딩 상태를 해제하고, `editMessageText`로 원본 메시지를 갱신
* (task 4 결정) 승인/무시는 Firestore 트랜잭션으로 `pending_approval`일 때만 전이해 중복 클릭에도 한 번만 발행한다. 발행 실패 시 `pending_approval`로 되돌리고 버튼을 유지한다
* (task 4 결정) `/webhook`은 인증 실패·처리 실패와 무관하게 항상 `200`. Secret Token은 본문 파싱 전에 해시 상수 시간 비교, Chat ID는 `message.chat.id`/`callback_query.message.chat.id`로 확인. Cloud Run CPU 회수 때문에 처리를 끝낸 뒤 응답한다
* `/remove`는 `/list` 번호(등록 순), 채널 제목(대소문자 무시), 채널 ID를 받는다
* **Webhook 등록:** `npm run webhook:set`(`setWebhook` + `secret_token` + `allowed_updates: [message, callback_query]` + `setMyCommands`). 배포 이후(task 6·7)에 실행한다. 로컬 검증은 Webhook을 등록하지 않은 상태에서 `npm run dev:relay`로 한다

**Pub/Sub 발행 메시지 스키마**: `{ videoId, channelId, title, requestedAt }` (JSON). 영상 링크 단축 등록에서 페이지 조회가 실패하면 `channelId`는 빈 문자열, `title`은 `videoId`로 발행한다 — 워커는 yt-dlp가 가져온 메타데이터를 우선 사용해야 한다

### 5.5 Phase 3: 로컬 워커 구현 (`worker/`)

**`main.py`**
* `google-cloud-pubsub`의 동기 Pull 클라이언트로 `yt-video-approved-worker` 구독에서 메시지를 하나씩 가져온다
* 메시지 수신 시: 시작 알림 발송 → `downloader.py` 호출 → 성공 시 ACK + 완료 알림, 실패 시 ACK하지 않고 로그만 남겨 Pub/Sub가 재전송하도록 둔다 (ack deadline 600초를 넘기면 자동 재전송)
* (task 5 결정) **실패 정책 보완:** 실패를 무조건 재전송하면 비공개·삭제 영상이 7일 보존 기간 동안 무한 재시도·알림 폭주가 된다. 따라서
  * 일시 실패(403·네트워크·봇 확인 요구·예정된 프리미어 등): ACK하지 않고 ack deadline을 60초로 줄여 반환 → 60초 뒤 재전달(다른 Mac 포함). 즉시 반환(0초)하면 같은 워커가 곧바로 다시 가져가 장애 중에 쉬지 않고 재시도한다
  * 영구 실패(비공개·`This video is unavailable`·삭제·회원 전용·연령/지역 제한): ACK + 실패 알림
  * 발행 후 `MAX_MESSAGE_AGE_HOURS`(기본 24시간)가 지난 메시지가 또 실패: ACK + 포기 알림
  * 잘못된 메시지(JSON·`videoId` 형식): ACK + 로그 / Drive 폴더 없음(Drive for Desktop 꺼짐): 즉시 반환해 다른 Mac이 처리
  * 시작·일시 실패 알림은 워커 프로세스당 영상별 1회만 보낸다
* (task 5 결정) **ack deadline 연장:** 처리 중에는 60초마다 `modify_ack_deadline(600)`을 호출해, 10분이 넘는 다운로드가 다른 Mac으로 재전달돼 중복 다운로드되지 않게 한다. SIGTERM을 받으면 처리 중 메시지를 즉시 반환하고 종료한다

**`downloader.py`** (`yt-music-downloader`의 `ytmd/downloader.py` 포팅)
* `get_js_challenge_opts()`를 그대로 가져와 YouTube 서명/n 챌린지 대응(JS 런타임 자동 탐지)에 사용한다 — 이 처리가 없으면 다수 영상에서 다운로드가 막힌다
* macOS PATH에 homebrew `ffmpeg` 경로를 추가하는 처리도 그대로 유지한다
* `format`을 오디오 전용에서 비디오 포함으로 교체: `bestvideo[ext=mp4][vcodec^=avc1][width<=1920][height<=1920]+bestaudio[ext=m4a]/best[ext=mp4][vcodec^=avc1][width<=1920][height<=1920]` + `format_sort: ["res:1080"]`
  * (task 5 수정) "1080p"는 **짧은 변** 기준이다. 원안의 `[height<=1080]`은 세로 영상(Shorts, 1080x1920)을 480p로 떨어뜨렸다(실제 확인). 긴 변 1920 이하로 1440p·4K를 제외하고, `res`(짧은 변) 1080을 우선한다
* (task 5 결정) yt-dlp `paths`: `home`은 Drive 동기화 폴더, `temp`는 로컬 임시 폴더 — `.part`·분리된 영상/음성 파일이 Drive에 동기화되지 않게 한다
* 이미 같은 파일(`[{videoId}].mp4`)이 있으면 다시 받지 않고 완료 처리한다(덮어쓰기 대신 건너뛰기 — 결과는 같고 비용이 없다)
* 오디오 추출용 postprocessor(`FFmpegExtractAudio`, ID3 태깅, 앨범아트 임베드)는 제거하고, 비디오+오디오 병합(`merge_output_format: mp4`)으로 교체
* 저장 경로: `{DRIVE_SYNC_PATH}/{채널명} - {영상 제목} [{videoId}].mp4` (채널 하위폴더 없이 평평하게 저장, 2026-12-21 변경) — 파일명에 `videoId`를 포함해 중복 다운로드 시 동일 파일로 덮어써지게 해 멱등성을 확보한다(8장 중복 발송 대응)
* `progress_hooks`로 다운로드 진행률을 받아 로그에 남긴다 (텔레그램에는 시작/완료만 보내 메시지 폭주를 막는다)

**`notifier.py`**: 텔레그램 `sendMessage`로 `"💻 [DEVICE_NAME] 다운로드 시작"` / `"✅ Google Drive 저장 완료"` / 실패 시 `"⚠️ [DEVICE_NAME] 다운로드 실패: <사유>"` 발송

**`launchd/com.woogie.ytfetcher.worker.plist`**: 로그인 시 자동 기동 + 비정상 종료 시 재시작(`KeepAlive`), 각 Mac에 `launchd/install.sh`로 등록(`launchctl bootstrap`/`kickstart`)
* (task 5 결정) launchd는 로그인 셸의 PATH(nvm의 node 등)를 모르므로 `install.sh`가 설치 시점의 JS 런타임·ffmpeg 경로를 plist `PATH`에 넣는다. node 버전을 바꾸면 `install.sh`를 다시 실행한다
* **macOS 권한(TCC):** 저장소가 `~/Desktop` 아래에 있으면 첫 기동 때 "Python이 데스크탑 폴더에 접근" 허용이 필요하다. 허용 전에는 프로세스가 시작 단계에서 멈춘 채 로그도 남기지 않는다(시스템 설정 → 개인정보 보호 및 보안 → 파일 및 폴더)
* 로그: `~/Library/Logs/ytfetcher-worker.log`

### 5.6 Phase 4~6: 컨테이너, 로컬 개발, CI/CD

`gcp-task-reminder`와 동일한 패턴을 그대로 적용하되 범위를 제어 서버(`src/`)로 한정한다.

* **Dockerfile**: `deps` → `dev`(compose) → `build` → `runtime` 멀티 스테이지, `node:22-slim`, 비root 사용자
* **compose.yaml**: `src/`만 마운트. 에뮬레이터는 쓰지 않는다(task 3 결정). 자동 테스트는 서비스 인터페이스를 mock으로 대체하고, 수동 검증은 실제 Firestore에 테스트 데이터를 넣고 검증 후 정리한다
* **`.github/workflows/deploy.yml`**: 트리거 경로를 `src/`, `test/`, `package*.json`, `Dockerfile`, 워크플로 파일로 한정해 `worker/` 변경으로는 배포가 돌지 않게 한다. 나머지(WIF 인증, 이미지 빌드·푸시, `gcloud run deploy`, 스모크 테스트)는 `gcp-task-reminder`와 동일
  * (task 6 확정) 트리거 경로: `src/**`, `package.json`, `package-lock.json`, `tsconfig.json`, `tsconfig.build.json`, `vitest.config.ts`, `Dockerfile`, `.dockerignore`, 워크플로 파일 (테스트는 `src/` 안에 있어 별도 `test/` 없음. `scripts/`는 이미지에 들어가지 않아 제외)
  * 단계: checkout v7 → setup-node v7(Node 22, npm 캐시) → `npm ci` → typecheck → test → auth v3(WIF) → setup-gcloud v3 → 빌드·푸시(태그 = 커밋 SHA, provenance/SBOM 끔) → `gcloud run deploy`(이미지만 교체) → 스모크 테스트
  * 스모크 테스트: `GET /health` 200, 토큰 없는 `POST /poll` **401**(운영에서 `SKIP_POLL_AUTH` 우회가 꺼져 있는지), Secret Token 없는 `POST /webhook` 200(무시)
  * 워크플로는 이미지만 교체하므로 배포 후에도 `terraform plan`은 변경 없음이어야 한다 (환경 변수·시크릿·SA·공개 범위는 Terraform 소유)
* **운영 Webhook 등록:** 첫 배포 후 `npm run webhook:set`을 한 번 실행한다(task 6에서 실행 완료). 이후 배포에서는 URL이 같으므로 다시 할 필요가 없다. 운영 Webhook이 등록된 동안에는 로컬 `npm run dev:relay`를 쓸 수 없다
* **unhandled rejection 방어 (task 6 발견):** Google 클라이언트 라이브러리는 인증 정보 로드 실패 시 내부 Promise를 거부해 Node 기본 동작으로 프로세스가 종료된다. `src/index.ts`에서 로그만 남기고 요청 쪽 오류 처리(500)에 맡긴다

**로컬 워커 배포(갱신)는 CI/CD 대상이 아니다.** `worker/` 코드를 수정한 뒤에는 각 Mac에서 수동으로 `git pull` 후 `launchctl kickstart -k`로 데몬을 재시작한다.

---

## 6. 테스트 전략

### 도구와 명령

| 구분 | 대상 | 도구 | 명령 |
|---|---|---|---|
| 타입 검사 | 제어 서버 | TypeScript | `typecheck` (`tsc --noEmit`) |
| 단위·HTTP 테스트 | 제어 서버 | vitest + supertest | `test` |
| 단위 테스트 | 로컬 워커 | pytest | `pytest` |
| Terraform | 인프라 | Terraform CLI | `terraform fmt -check`, `validate`, `plan` |

### 테스트 원칙
* 자동 테스트는 **실제 외부 API를 호출하지 않는다.** Firestore, Pub/Sub, Telegram 발송, YouTube Data API 조회, 채널 페이지 조회는 mock으로 대체한다
* 로컬 워커의 `yt_dlp.YoutubeDL` 호출은 테스트에서 mock 처리하고, 실제 다운로드는 수동 시나리오로 검증한다
* 라우터는 Express 앱을 만드는 함수와 서버 기동(`listen`)을 분리해 supertest로 직접 호출한다 (`gcp-task-reminder`와 동일)

### task별 자동 테스트 범위

| Task | 테스트 대상 | 주요 케이스 |
|---|---|---|
| 2 `project-init` | `config.ts`, `/health` | 필수 환경 변수 누락 시 기동 실패, `/health` `200` |
| 3 `rss-detector` | RSS 파싱, 신규 영상 판별 | 기존 ID와 겹치는 영상 제외, 신규 영상만 선별, 피드 조회 실패 시 해당 채널만 건너뛰고 나머지는 계속 처리 |
| 4 `telegram-bot` | Webhook 인증, 명령어, 콜백 | Secret Token 불일치 → 무시, 다른 chat_id → 무시, `/add` 각 URL 형태별 채널 ID 추출, `/remove` 존재하지 않는 채널 → 안내 메시지, 버튼 클릭 → Pub/Sub 발행 확인, 영상 링크 단독 전송 → 승인 절차 없이 즉시 발행 |
| 5 `local-worker` | 메시지 처리 흐름, 포맷 옵션 | 다운로드 성공 → ACK + 완료 알림, 다운로드 실패 → ACK 안 함 + 실패 알림, 파일명에 `videoId` 포함 확인, `format` 옵션이 1080p 이하로 제한되는지 확인 |

### 수동 검증 시나리오
* **task 1:** apply 후 `gcloud`로 Firestore, Pub/Sub, Cloud Run, Scheduler, 시크릿 존재 확인
* **task 3:** 실제 RSS 피드로 `/poll` 호출 → 신규 영상 텔레그램 수신 확인
* **task 4:** 실제 봇으로 `/add`(핸들/채널URL/영상URL 각각), `/list`, `/remove`, 버튼 승인/무시, 영상 링크 단독 전송 전체 확인
* **task 5:** 로컬에서 워커 실행 → 테스트 메시지 발행 → 다운로드 → Drive 폴더에 파일 생성 확인 → iOS Google Drive 앱에서 재생 확인
* **task 6·7:** 7장 시나리오

---

## 7. 배포 및 검증 시나리오

**사전 조건:** gcloud 로그인 및 ADC 설정 완료, Terraform 1.11 이상, Docker 실행 중, GitHub 원격 저장소 연결, 두 Mac에 Google Drive for Desktop 설치 완료

1. **수동 사전 작업** — Phase 0 (Telegram 봇 생성, Drive 동기화 폴더 확인)
2. **인프라 배포** — 봇 토큰을 `TF_VAR_telegram_bot_token`에 넣고 `terraform init` → `plan` → `apply`
3. **GitHub 설정** — apply 출력의 WIF 관련 값을 `Production` Environment Variables에 등록
4. **제어 서버 배포** — `main`에 push → GitHub Actions 성공 확인
5. **Telegram Webhook 등록** — `setWebhook` API로 `${SERVICE_URL}/webhook`과 secret token 등록
6. **보호 확인**
   * Secret Token 없이 `/webhook` 호출 → `200` 이지만 처리 안 됨(로그로 확인)
   * OIDC 토큰 없이 `/poll` 호출 → `401`
7. **기능 확인 (E2E)**
   * `/add`로 관심 채널 등록 → `/list`로 확인
   * 해당 채널에 신규 영상이 올라오면(또는 테스트용으로 최근 영상이 아직 `videos`에 없는 채널을 등록해) 텔레그램 승인 버튼 수신
   * `[📥 드라이브 저장]` 클릭 → 메시지가 "⏳ 대기열 등록 완료"로 바뀜
   * 두 Mac 중 켜져 있는 쪽에서 "💻 다운로드 시작" → "✅ Google Drive 저장 완료" 수신
   * Drive 동기화 폴더에 MP4 생성 확인 → 아이폰/아이패드 Google Drive 앱에서 끊김 없이 재생 확인
   * 영상 링크 단독 전송 → 승인 절차 없이 바로 다운로드되는지 확인
8. **로그·큐 확인** — `gcloud run services logs read`, `gcloud pubsub subscriptions pull`로 서버 로그와 큐 상태 확인

---

## 8. 운영 주의사항

* **중복 발송/다운로드 가능성:** Pub/Sub는 at-least-once 전달이므로 드물게 같은 영상이 두 번 큐에 들어가거나 두 Mac이 동시에 처리를 시도할 수 있다. 파일명에 `videoId`를 포함해 두 번째 다운로드가 같은 파일을 덮어쓰도록 해 피해를 최소화한다
* **Pub/Sub 구독자 권한 재인증:** `gcloud auth application-default login`으로 발급한 ADC는 만료되거나 로그아웃되면 워커가 조용히 실패할 수 있다. 워커 로그에 인증 오류가 보이면 재로그인한다
* **YouTube 페이지 구조 변경 리스크:** `@handle`, `/c/`, `/user/` 형태의 채널 ID 추출은 YouTube 비공식 페이지 구조 파싱에 의존하므로 추후 깨질 수 있다. 깨지면 `/channel/UC...` 형태의 정식 URL로 등록하는 우회 경로를 항상 열어둔다
* **WIF 풀 재사용 주의:** `gcp-task-reminder`가 만든 WIF 풀/provider를 재사용할 경우, 두 저장소의 `github.tf`가 같은 리소스를 서로 다르게 정의하면 `terraform apply`끼리 state 충돌이 날 수 있다. 신규 provider를 추가하는 쪽으로 설계해 기존 리소스를 건드리지 않는다
* **Firestore 비용:** 무료 한도(저장 1GiB, 읽기/쓰기/삭제 일 수만 건) 내에서 개인 프로젝트 규모로는 사실상 무료다. 폴링 주기(30분)와 채널 수가 늘어나면 읽기 횟수를 주기적으로 점검한다 (YouTube Data API 할당량도 함께: 채널당 1유닛/회)
* **로컬 워커 갱신:** `worker/` 코드를 고친 뒤에는 각 Mac에서 수동으로 `git pull` → `launchctl kickstart -k <label>`로 데몬을 재시작해야 반영된다. CI/CD가 자동으로 배포해주지 않는다
* **비용:** Cloud Run(요청 기반, 최소 인스턴스 0), Pub/Sub(월 10GiB 무료), Cloud Scheduler(3개 작업까지 무료), Firestore, Artifact Registry(0.5GB 무료, 정리 정책으로 최근 5개만 유지) 범위에서 사실상 무료다
