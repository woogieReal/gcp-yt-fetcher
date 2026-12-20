locals {
  services = [
    "apikeys.googleapis.com", # YouTube Data API 키 발급 (gcloud services api-keys create)
    "artifactregistry.googleapis.com",
    "cloudresourcemanager.googleapis.com", # data.google_project 조회
    "cloudscheduler.googleapis.com",
    "firestore.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com", # WIF
    "pubsub.googleapis.com",
    "run.googleapis.com",
    "secretmanager.googleapis.com",
    "sts.googleapis.com",     # WIF
    "youtube.googleapis.com", # 신규 영상 감지 (YouTube Data API v3)
  ]
}

resource "google_project_service" "this" {
  for_each = toset(local.services)

  service            = each.value
  disable_on_destroy = false
}
