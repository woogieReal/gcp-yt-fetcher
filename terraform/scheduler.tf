resource "google_cloud_scheduler_job" "rss_poll" {
  name        = "rss-poll-job"
  region      = var.region
  schedule    = "*/30 * * * *"
  time_zone   = "Asia/Seoul"
  description = "등록된 채널의 RSS 피드를 폴링해 신규 영상을 감지한다"

  http_target {
    uri         = "${local.service_url}/poll"
    http_method = "POST"

    oidc_token {
      service_account_email = google_service_account.scheduler_invoker.email
      audience              = local.service_url
    }
  }

  retry_config {
    retry_count = 3
  }

  depends_on = [
    google_project_service.this["cloudscheduler.googleapis.com"],
    google_cloud_run_v2_service.api,
    google_service_account_iam_member.scheduler_agent_token_creator,
  ]
}
