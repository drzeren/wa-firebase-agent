# WhatsApp Kişisel Ajan (Firebase + Baileys v7 + Gemini AI)

Kendi kişisel WhatsApp hesabınızı QR kod ile bağlayıp dinleyen, tüm verileri **Firebase (Firestore + Storage + Hosting + Cloud Functions)** üzerinde saklayan, **Gemini ücretsiz katmanı** ile sesli mesajları yazıya çevirip özetleyen ve gerektiğinde **kişilere/gruplara zamanlanmış hatırlatma mesajı** gönderebilen tam özellikli ajan ve yönetim paneli.

## Mimari Özeti

> **Neden hem Firebase hem de bir Worker (`Dockerfile`) var?**
> Kişisel WhatsApp bağlantısı (**Baileys v7**) sürekli açık bir WebSocket oturumu gerektirir. Firebase Cloud Functions sunucusuz (stateless) olduğu için kalıcı WebSocket tutamaz. Bu yüzden mimari iki parçanın temiz birleşiminden oluşur:
> - **Firebase:** Firestore (tüm mesajlar, revizyonlar, görevler, kurallar, hatırlatmalar, `BufferJSON` ile Baileys v7 oturum anahtarları), Storage (medya arşivi), Hosting (web yönetim paneli), Cloud Functions (sağlık ucu, kritik uyarı webhook'u, gecikmiş hatırlatma watchdog'u).
> - **Baileys Worker (Node.js 22 / TypeScript):** Sürekli açık çalışan dinleyici + zamanlanmış hatırlatma gönderici + REST/SSE API. İster kendi bilgisayarınızda, ister Docker/VPS üzerinde, ister **Google Cloud Run** (`--min-instances=1 --no-cpu-throttling`) üzerinde çalıştırabilirsiniz.

## Özellikler

- **QR Kod ile Kişisel Hesap Bağlantısı (Baileys v7 + LID desteği):** Hem terminalde hem web panelinde canlı QR kod.
- **Firebase Firestore Oturum Saklama:** Oturum anahtarları `BufferJSON` ile güvenli şekilde `wa_agent_auth_keys` koleksiyonunda saklanır (yerel `auth/` fallback destekli).
- **Tam Mesaj & Medya Arşivi:** Metin, görsel, video, ses, sesli not, PDF, belge, konum, kişi, anket ve yanıt alıntıları.
- **Anti-Delete & Anti-Edit (Silinen/Düzenlenen Mesaj Takibi):** Düzenlenen mesajların eski sürümleri ve silinen mesajların orijinal içerikleri `wa_agent_message_revisions` koleksiyonunda korunur.
- **Zamanlanmış Hatırlatma Mesajları:** Kişilere, gruplara veya Kendine Not'a tek seferlik, **günlük** veya **haftalık** tekrarlı otomatik hatırlatma mesajları (web panelinden veya `!hatırlat` komutuyla).
- **Sesli Mesaj Çözümleme (Gemini AI Ücretsiz Katman):** Gelen sesli mesajları yazıya çevirir, özetler ve yapılacak işleri çıkarır.
- **Günlük & Grup Özetleri:** Zamanlanmış cron (`DAILY_SUMMARY_CRON`) veya tek tıkla özetleme.
- **Mesajlarıma Sor (AI Q&A):** Arşivdeki mesajlara Gemini ile Türkçe soru sorma.
- **Akıllı Uyarı Kuralları & Görev Çıkarma:** `contains`, `regex`, `sender`, `exact` kuralları; acil/fatura/kargo/toplantı şablonlarıyla hazır gelir.
- **Güvenli Varsayılanlar & Gizlilik Filtresi:** Varsayılan mod **`read_only` (salt okunur)** — kimseye istemeden otomatik mesaj atmaz. Arşivleme ve Gemini AI için ayrı ayrı `whitelist` / `blacklist` filtreleri.
- **Kendine Not (Self-Chat) Komutları:** `!yardım`, `!durum`, `!özet`, `!son`, `!ara`, `!silinen`, `!görev`, `!görevler`, `!hatırlat`, `!hatırlatmalar`, `!hatırlat-iptal`, `!kurallar`, `!sessiz`, `!dinle`, `!sor`.
- **Dış Entegrasyonlar:** Kendine Not, Telegram Bot API ve HMAC-SHA256 imzalı Webhook (n8n, Make, Zapier, Discord).
- **Demo Modu (`npm run demo`):** QR kod veya Firebase anahtarı olmadan tüm arayüzü ve hatırlatma akışını örnek Türkçe verilerle anında deneyebilirsiniz.

## Hızlı Başlangıç (Demo Modu)

```bash
npm install
npm run demo
```

Tarayıcıda `http://localhost:3000` adresini açın.

## Kurulum: Firebase + Ücretsiz Gemini API

### 1. Ortam Dosyası
```bash
cp .env.example .env
```

### 2. Gemini API Anahtarı (Ücretsiz)
1. [Google AI Studio](https://aistudio.google.com) adresinden giriş yapıp ücretsiz API anahtarı oluşturun.
2. `.env` dosyasında `GEMINI_API_KEY=...` alanına yapıştırın.
3. Ücretsiz katman limitlerine takılmamak için `GEMINI_MAX_RPM=10` koruması hazırdır.

### 3. Firebase Projesi Hazırlama
1. [Firebase Console](https://console.firebase.google.com) üzerinden bir proje oluşturun.
2. **Firestore Database**, **Storage** ve **Hosting** servislerini aktif edin.
3. *Project Settings → Service Accounts → Generate new private key* ile indirdiğiniz JSON dosyasını proje köküne `service-account.json` adıyla kaydedin (`.gitignore` içinde korunmaktadır).
4. `.env` dosyasında `FIREBASE_STORAGE_BUCKET=proje-id.firebasestorage.app` ayarlayın.
5. `.firebaserc.example` dosyasını `.firebaserc` olarak kopyalayıp kendi proje ID'nizi yazın.

### 4. Firebase Kuralları, İndeksler, Functions ve Hosting Deploy
```bash
cd functions && npm install && npm run build && cd ..
firebase deploy --only firestore,storage,functions,hosting
```

> Not: Hosting'de yayınlanan panelin çalışan Baileys worker'a bağlanması için `public/firebase-client-config.js` dosyasındaki `apiBaseUrl` değerini (veya paneldeki *Gizlilik & Ayarlar → Uzak Worker Bağlantısı* alanını) worker URL'niz ile güncelleyin ve production ortamında mutlaka güçlü bir `DASHBOARD_TOKEN` belirleyin.

### 5. Worker'ı Çalıştırma
Yerelde:
```bash
npm run dev
```

Docker / VPS üzerinde 7/24:
```bash
docker compose up -d --build
```

Google Cloud Run üzerinde 7/24:
```bash
gcloud run deploy wa-firebase-agent \
  --source . \
  --region europe-west1 \
  --min-instances 1 \
  --max-instances 1 \
  --no-cpu-throttling \
  --set-env-vars STORE_MODE=firestore,AUTH_STORE=firestore,GEMINI_API_KEY=...
```

> ⚠️ **Tek örnek kuralı:** Aynı WhatsApp hesabı için aynı anda **yalnızca 1 worker** (`--max-instances 1`) çalıştırın.

## Test ve Derleme Doğrulama

```bash
npm run check
```

Bu komut TypeScript tip kontrolünü (`typecheck`), production build'ini (`build`), test build'ini (`build:tests`) ve tüm otomatik testleri (`node --test`) çalıştırır.

## Güvenlik & Kullanım Notları

- Baileys resmi olmayan bir WhatsApp Web istemcisidir; yoğun otomatik mesaj göndermek hesap kısıtlama riski oluşturabilir. Varsayılan salt okunur modda tutmanız ve hatırlatmaları yalnızca gerçek kişisel ihtiyaçlarınız için kullanmanız önerilir.
- Gemini ücretsiz katmanına gönderilen içerikler Google tarafından ürün geliştirme amacıyla kullanılabilir. Hassas sohbetleri paneldeki **AI Gizlilik Filtresi (`whitelist` / `blacklist`)** ile hariç tutun.
- `service-account.json`, `.env` ve `auth/` klasörünü asla GitHub'a göndermeyin.
