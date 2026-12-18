resource "google_pubsub_topic" "video_approved" {
  name = "yt-video-approved"

  depends_on = [google_project_service.this["pubsub.googleapis.com"]]
}

resource "google_pubsub_subscription" "video_approved_worker" {
  name  = "yt-video-approved-worker"
  topic = google_pubsub_topic.video_approved.name

  # 다운로드가 끝날 때까지(최대 10분) 다른 워커에게 재배달되지 않도록 허용 최대치로 설정.
  ack_deadline_seconds = 600

  # 두 Mac이 모두 꺼져 있어도 메시지가 유실되지 않도록 최대 7일 보관.
  message_retention_duration = "604800s"

  # 두 Mac이 장기간 꺼져 있어도(기본 31일 비활성 시 자동 삭제) 구독 자체는 사라지지 않게 한다.
  expiration_policy {
    ttl = ""
  }
}
