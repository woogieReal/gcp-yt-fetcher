# 프로젝트당 (default) Firestore 데이터베이스는 1개만 가능하다.
# apply 전 woogie-sandbox-gcp에 이미 (default) 데이터베이스가 없는지 확인한다 (gcp-task-reminder는 Firestore를 쓰지 않으므로 없을 것으로 예상).
resource "google_firestore_database" "this" {
  project     = var.project_id
  name        = "(default)"
  location_id = var.region
  type        = "FIRESTORE_NATIVE"

  depends_on = [google_project_service.this["firestore.googleapis.com"]]
}
