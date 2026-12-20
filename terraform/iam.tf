# Cloud Run 런타임 신원
resource "google_service_account" "api" {
  account_id   = "yt-fetcher-api"
  display_name = "yt-fetcher API (Cloud Run runtime)"

  depends_on = [google_project_service.this["iam.googleapis.com"]]
}

# Cloud Scheduler가 /poll을 호출할 때 OIDC 토큰을 발급하는 신원
resource "google_service_account" "scheduler_invoker" {
  account_id   = "yt-fetcher-scheduler-invoker"
  display_name = "yt-fetcher Cloud Scheduler invoker"

  depends_on = [google_project_service.this["iam.googleapis.com"]]
}

# 채널/영상 Firestore CRUD
resource "google_project_iam_member" "api_firestore" {
  project = var.project_id
  role    = "roles/datastore.user"
  member  = google_service_account.api.member
}

# 승인된 다운로드 작업 발행
resource "google_pubsub_topic_iam_member" "api_publisher" {
  topic  = google_pubsub_topic.video_approved.name
  role   = "roles/pubsub.publisher"
  member = google_service_account.api.member
}

resource "google_secret_manager_secret_iam_member" "api" {
  for_each = {
    telegram_bot_token      = google_secret_manager_secret.telegram_bot_token.id
    telegram_webhook_secret = google_secret_manager_secret.telegram_webhook_secret.id
    youtube_api_key         = google_secret_manager_secret.youtube_api_key.id
  }

  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.api.member
}

# Cloud Scheduler 서비스 에이전트가 scheduler_invoker 명의로 OIDC 토큰을 발급하려면 필요하다.
# (흔한 실패 지점: 이 권한이 없으면 /poll 호출이 403으로 막힌다.)
resource "google_service_account_iam_member" "scheduler_agent_token_creator" {
  service_account_id = google_service_account.scheduler_invoker.name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = "serviceAccount:service-${data.google_project.this.number}@gcp-sa-cloudscheduler.iam.gserviceaccount.com"
}
