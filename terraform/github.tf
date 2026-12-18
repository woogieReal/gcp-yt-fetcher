# GitHub Actions가 키 없이 GCP에 인증하기 위한 Workload Identity Federation.
#
# WIF 풀은 프로젝트당 1개면 충분하므로, gcp-task-reminder가 이미 만든 풀("github")을 재사용한다.
# 풀 리소스 자체는 이 state가 관리하지 않고(= 재생성/충돌 방지) 데이터 소스로만 참조하며,
# 이 저장소 전용 provider와 배포용 SA만 새로 만든다.
data "google_iam_workload_identity_pool" "github" {
  workload_identity_pool_id = "github"
}

resource "google_iam_workload_identity_pool_provider" "github_actions" {
  workload_identity_pool_id          = data.google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "github-actions-yt-fetcher"
  display_name                       = "GitHub Actions OIDC (yt-fetcher)"

  attribute_mapping = {
    "google.subject"       = "assertion.sub"
    "attribute.repository" = "assertion.repository"
    "attribute.ref"        = "assertion.ref"
  }

  # 이 저장소의 main 브랜치에서 실행된 워크플로만 토큰 교환을 허용한다.
  attribute_condition = "assertion.repository == '${var.github_repository}' && assertion.ref == 'refs/heads/main'"

  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }

  depends_on = [
    google_project_service.this["iam.googleapis.com"],
    google_project_service.this["sts.googleapis.com"],
  ]
}

resource "google_service_account" "deployer" {
  account_id   = "yt-fetcher-deployer"
  display_name = "yt-fetcher GitHub Actions deployer"

  depends_on = [google_project_service.this["iam.googleapis.com"]]
}

# GitHub 워크플로가 deployer SA로 위장. provider가 아니라 풀 단위로 묶어서
# 이 저장소의 어떤 provider를 타든(향후 풀을 쓰는 다른 저장소와) 동일하게 동작하게 한다.
resource "google_service_account_iam_member" "deployer_wif" {
  service_account_id = google_service_account.deployer.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${data.google_iam_workload_identity_pool.github.name}/attribute.repository/${var.github_repository}"
}

# 이미지 push
resource "google_artifact_registry_repository_iam_member" "deployer" {
  location   = google_artifact_registry_repository.yt_fetcher.location
  repository = google_artifact_registry_repository.yt_fetcher.name
  role       = "roles/artifactregistry.writer"
  member     = google_service_account.deployer.member
}

# 새 리비전 배포 (IAM 정책 변경 권한은 없음)
resource "google_cloud_run_v2_service_iam_member" "deployer" {
  location = google_cloud_run_v2_service.api.location
  name     = google_cloud_run_v2_service.api.name
  role     = "roles/run.developer"
  member   = google_service_account.deployer.member
}

# yt-fetcher-api SA로 실행되는 리비전을 배포하기 위한 actAs
resource "google_service_account_iam_member" "deployer_act_as_api" {
  service_account_id = google_service_account.api.name
  role               = "roles/iam.serviceAccountUser"
  member             = google_service_account.deployer.member
}
