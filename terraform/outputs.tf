output "service_url" {
  value = local.service_url
}

output "image_repository" {
  value = "${google_artifact_registry_repository.yt_fetcher.location}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.yt_fetcher.repository_id}/${local.service_name}"
}

output "pubsub_topic" {
  value = google_pubsub_topic.video_approved.id
}

output "pubsub_subscription" {
  value = google_pubsub_subscription.video_approved_worker.id
}

output "firestore_database" {
  value = google_firestore_database.this.name
}

output "api_sa_email" {
  value = google_service_account.api.email
}

output "scheduler_invoker_sa_email" {
  value = google_service_account.scheduler_invoker.email
}

output "workload_identity_provider" {
  value = google_iam_workload_identity_pool_provider.github_actions.name
}

output "deployer_sa_email" {
  value = google_service_account.deployer.email
}

output "github_setup_reminder" {
  value = <<-EOT
    [TODO] GitHub → ${var.github_repository} → Settings → Environments → Production → Variables
      GCP_WIF_PROVIDER = ${google_iam_workload_identity_pool_provider.github_actions.name}
      GCP_DEPLOYER_SA  = ${google_service_account.deployer.email}
    (이미 등록했다면 값이 같은지만 확인)
  EOT
}
