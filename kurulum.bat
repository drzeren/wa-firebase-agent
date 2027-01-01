@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

echo ==========================================
echo  WhatsApp Firebase Ajan - Otomatik Kurulum
echo ==========================================
echo.

where node >nul 2>&1
if errorlevel 1 (
  echo HATA: Node.js bulunamadi. Lutfen https://nodejs.org adresinden Node 22 LTS kurun.
  pause
  exit /b 1
)

set /p PROJECT_ID=Firebase Proje ID'niz (orn: whatsapp-12345): 
if "%PROJECT_ID%"=="" (
  echo HATA: Proje ID bos olamaz.
  pause
  exit /b 1
)

set /p GEMINI_KEY=Gemini API Key (bos birakilabilir): 

> .firebaserc echo { "projects": { "default": "%PROJECT_ID%" } }

if not exist .env copy .env.example .env >nul

node -e "const fs=require('fs');const p=process.argv[1];const k=process.argv[2]||'';let s=fs.readFileSync('.env','utf8');s=s.replace(/^FIREBASE_PROJECT_ID=.*/m,'FIREBASE_PROJECT_ID='+p);if(k)s=s.replace(/^GEMINI_API_KEY=.*/m,'GEMINI_API_KEY='+k);fs.writeFileSync('.env',s);" "%PROJECT_ID%" "%GEMINI_KEY%"

echo.
echo [1/4] Bagimliliklar yukleniyor...
call npm install

echo [2/4] Proje derleniyor...
call npm run build

echo [3/4] Firebase CLI kontrol ediliyor ve deploy yapiliyor...
where firebase >nul 2>&1
if errorlevel 1 (
  call npm install -g firebase-tools
)
call firebase login
call firebase use %PROJECT_ID%
call firebase deploy --only hosting,firestore

echo.
echo ==========================================
echo  HAZIR! Canli Panel Linkiniz:
echo  https://%PROJECT_ID%.web.app
echo ==========================================
echo.
echo WhatsApp dinleyiciyi baslatmak icin service-account.json dosyasini
echo bu klasore koyup su komutu calistirin: npm start
echo Demo icin: npm run demo
pause
