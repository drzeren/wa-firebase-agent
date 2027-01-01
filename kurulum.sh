#!/usr/bin/env bash
set -euo pipefail

echo "=========================================="
echo " WhatsApp Firebase Ajan — Otomatik Kurulum"
echo "=========================================="
echo ""

if ! command -v node >/dev/null 2>&1; then
  echo "HATA: Node.js bulunamadi. Lutfen https://nodejs.org adresinden Node 22 LTS kurun."
  exit 1
fi

read -r -p "Firebase Proje ID'niz (orn: whatsapp-12345): " PROJECT_ID
if [[ -z "${PROJECT_ID}" ]]; then
  echo "HATA: Proje ID bos olamaz."
  exit 1
fi

read -r -p "Gemini API Key (bos birakilabilir, sonra .env'e eklenir): " GEMINI_KEY

cat > .firebaserc <<EOF
{
  "projects": {
    "default": "${PROJECT_ID}"
  }
}
EOF

if [[ ! -f .env ]]; then
  cp .env.example .env
fi

if [[ -n "${GEMINI_KEY}" ]]; then
  if grep -q "^GEMINI_API_KEY=" .env; then
    node -e "const fs=require('fs');const k=process.argv[1];let s=fs.readFileSync('.env','utf8');s=s.replace(/^GEMINI_API_KEY=.*/m,'GEMINI_API_KEY='+k);fs.writeFileSync('.env',s);" "${GEMINI_KEY}"
  else
    echo "GEMINI_API_KEY=${GEMINI_KEY}" >> .env
  fi
fi

node -e "const fs=require('fs');const p=process.argv[1];let s=fs.readFileSync('.env','utf8');s=s.replace(/^FIREBASE_PROJECT_ID=.*/m,'FIREBASE_PROJECT_ID='+p);fs.writeFileSync('.env',s);" "${PROJECT_ID}"

echo ""
echo "[1/4] Bagimliliklar yukleniyor..."
npm install

echo "[2/4] Proje derleniyor..."
npm run build

echo "[3/4] Firebase Hosting & Firestore deploy ediliyor..."
if ! command -v firebase >/dev/null 2>&1; then
  npm install -g firebase-tools
fi
firebase login
firebase use "${PROJECT_ID}"
firebase deploy --only hosting,firestore

echo ""
echo "=========================================="
echo " HAZIR! Canli Panel Linkiniz:"
echo " https://${PROJECT_ID}.web.app"
echo "=========================================="
echo ""
echo "[4/4] Simdi WhatsApp ajani baslatmak icin service-account.json dosyanizi"
echo "bu klasore koyup asagidaki komutu calistirin:"
echo "  npm start"
echo ""
echo "Demo modunda hemen acmak icin:"
echo "  npm run demo"
