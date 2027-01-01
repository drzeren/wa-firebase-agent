#!/usr/bin/env bash
set -euo pipefail

echo "==========================================================="
echo " WhatsApp Ajan — Tam Google Ekosistemi Kurulumu (Cloud Shell)"
echo " Firebase (Firestore + Hosting) + Cloud Run + Secret Manager"
echo "==========================================================="
echo ""

if ! command -v gcloud >/dev/null 2>&1; then
  echo "HATA: gcloud bulunamadi. Bu scripti https://shell.cloud.google.com uzerinden calistirin."
  exit 1
fi

DEFAULT_PROJECT="$(gcloud config get-value project 2>/dev/null || true)"
read -r -p "Firebase / GCP Proje ID [${DEFAULT_PROJECT}]: " PROJECT_ID
PROJECT_ID="${PROJECT_ID:-$DEFAULT_PROJECT}"
if [[ -z "${PROJECT_ID}" ]]; then
  echo "HATA: Proje ID bos olamaz."
  exit 1
fi

read -r -p "Bolge (varsayilan: europe-west1): " REGION
REGION="${REGION:-europe-west1}"

read -r -p "Gemini API Key (bos birakilabilir, sonra Secret Manager'a eklenebilir): " GEMINI_KEY

SERVICE_NAME="wa-firebase-agent"
BUCKET_NAME="${PROJECT_ID}.firebasestorage.app"
HOSTING_ORIGIN="https://${PROJECT_ID}.web.app,https://${PROJECT_ID}.firebaseapp.com"
DASHBOARD_TOKEN="$(node -e "console.log(require('crypto').randomBytes(24).toString('hex'))")"

echo ""
echo "[1/6] Proje seciliyor ve gerekli Google Cloud API'leri aciliyor..."
gcloud config set project "${PROJECT_ID}"
gcloud services enable \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  firestore.googleapis.com \
  secretmanager.googleapis.com

echo "[2/6] Gizli anahtarlar Secret Manager'a kaydediliyor..."
upsert_secret() {
  local name="$1"
  local value="$2"
  if gcloud secrets describe "${name}" >/dev/null 2>&1; then
    printf "%s" "${value}" | gcloud secrets versions add "${name}" --data-file=- >/dev/null
  else
    printf "%s" "${value}" | gcloud secrets create "${name}" --data-file=- --replication-policy="automatic" >/dev/null
  fi
}

upsert_secret "wa-agent-dashboard-token" "${DASHBOARD_TOKEN}"
SECRET_FLAGS="DASHBOARD_TOKEN=wa-agent-dashboard-token:latest"

if [[ -n "${GEMINI_KEY}" ]]; then
  upsert_secret "wa-agent-gemini-key" "${GEMINI_KEY}"
  SECRET_FLAGS="${SECRET_FLAGS},GEMINI_API_KEY=wa-agent-gemini-key:latest"
fi

# Cloud Run default service account Secret Manager erisimi
PROJECT_NUMBER="$(gcloud projects describe "${PROJECT_ID}" --format='value(projectNumber)')"
COMPUTE_SA="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"
gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${COMPUTE_SA}" \
  --role="roles/secretmanager.secretAccessor" >/dev/null || true

echo "[3/6] Baileys Worker Google Cloud Run'a deploy ediliyor (7/24 acik, tek ornek)..."
echo "      Not: --min-instances=1 --max-instances=1 --no-cpu-throttling (Blaze plan gerektirir)"
gcloud run deploy "${SERVICE_NAME}" \
  --source . \
  --region "${REGION}" \
  --platform managed \
  --allow-unauthenticated \
  --min-instances=1 \
  --max-instances=1 \
  --no-cpu-throttling \
  --cpu=1 \
  --memory=512Mi \
  --set-env-vars="^@^STORE_MODE=firestore@AUTH_STORE=firestore@FIREBASE_PROJECT_ID=${PROJECT_ID}@FIREBASE_STORAGE_BUCKET=${BUCKET_NAME}@CORS_ORIGIN=${HOSTING_ORIGIN}@TIMEZONE=Europe/Istanbul" \
  --set-secrets="${SECRET_FLAGS}"

CLOUD_RUN_URL="$(gcloud run services describe "${SERVICE_NAME}" --region "${REGION}" --format='value(status.url)')"
echo "Cloud Run URL: ${CLOUD_RUN_URL}"

echo "[4/6] Firebase Hosting paneli Cloud Run adresine baglaniyor..."
cat > public/firebase-client-config.js <<EOF
window.WA_AGENT_CONFIG = {
  apiBaseUrl: '${CLOUD_RUN_URL}',
};
EOF

cat > .firebaserc <<EOF
{
  "projects": {
    "default": "${PROJECT_ID}"
  }
}
EOF

echo "[5/6] Firebase Hosting + Firestore kurallari/indeksleri deploy ediliyor..."
if ! command -v firebase >/dev/null 2>&1; then
  npm install -g firebase-tools
fi
firebase use "${PROJECT_ID}"
firebase deploy --only hosting,firestore

echo "[6/6] Tamamlandi!"
echo ""
echo "==========================================================="
echo " CANLI FIREBASE LINKI : https://${PROJECT_ID}.web.app"
echo " CLOUD RUN WORKER URL : ${CLOUD_RUN_URL}"
echo " DASHBOARD_TOKEN      : ${DASHBOARD_TOKEN}"
echo "==========================================================="
echo ""
echo "Paneli acin -> Gizlilik & Ayarlar -> Uzak Worker Baglantisi bolumune"
echo "yukaridaki DASHBOARD_TOKEN degerini girin ve QR kodu telefonunuzla tarayin."
echo "Bilgisayarinizi acik tutmaniz gerekmez!"
