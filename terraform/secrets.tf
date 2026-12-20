# 시크릿 값은 write-only 속성(secret_data_wo)으로 넣어 plan/state에 남지 않게 한다.
# *_version 변수가 바뀔 때만 새 값이 기록된다.
#
# Secret Manager의 secret_id는 프로젝트 전체에서 유일해야 한다.
# woogie-sandbox-gcp를 gcp-task-reminder와 공유하므로 "telegram-bot-token"은 이미
# 그 프로젝트가 쓰고 있어(409 충돌) 이 저장소의 시크릿에는 yt-fetcher- 접두어를 붙인다.

resource "google_secret_manager_secret" "telegram_bot_token" {
  secret_id = "yt-fetcher-telegram-bot-token"

  replication {
    auto {}
  }

  depends_on = [google_project_service.this["secretmanager.googleapis.com"]]
}

resource "google_secret_manager_secret_version" "telegram_bot_token" {
  secret                 = google_secret_manager_secret.telegram_bot_token.id
  secret_data_wo         = var.telegram_bot_token
  secret_data_wo_version = var.telegram_bot_token_version
}

ephemeral "random_password" "telegram_webhook_secret" {
  length  = 64
  special = false
}

resource "google_secret_manager_secret" "telegram_webhook_secret" {
  secret_id = "telegram-webhook-secret"

  replication {
    auto {}
  }

  depends_on = [google_project_service.this["secretmanager.googleapis.com"]]
}

resource "google_secret_manager_secret_version" "telegram_webhook_secret" {
  secret                 = google_secret_manager_secret.telegram_webhook_secret.id
  secret_data_wo         = ephemeral.random_password.telegram_webhook_secret.result
  secret_data_wo_version = var.telegram_webhook_secret_version
}

# YouTube Data API 키. google_apikeys_key 리소스로 만들면 키 문자열이 state에 남으므로,
# 키는 gcloud로 발급하고(README) 봇 토큰과 같은 방식으로 write-only 버전에 넣는다.
resource "google_secret_manager_secret" "youtube_api_key" {
  secret_id = "yt-fetcher-youtube-api-key"

  replication {
    auto {}
  }

  depends_on = [google_project_service.this["secretmanager.googleapis.com"]]
}

resource "google_secret_manager_secret_version" "youtube_api_key" {
  secret                 = google_secret_manager_secret.youtube_api_key.id
  secret_data_wo         = var.youtube_api_key
  secret_data_wo_version = var.youtube_api_key_version
}
