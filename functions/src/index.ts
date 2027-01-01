import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { onRequest } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';

initializeApp();
const db = getFirestore();
const PREFIX = process.env.FIRESTORE_PREFIX || 'wa_agent';

/**
 * Worker sağlık & istatistik ucu (Firebase üzerinden kolay kontrol için)
 */
export const agentHealth = onRequest({ region: 'europe-west1' }, async (_req, res) => {
  const connSnap = await db.collection(`${PREFIX}_state`).doc('connection').get();
  const pendingRemSnap = await db
    .collection(`${PREFIX}_reminders`)
    .where('status', '==', 'pending')
    .count()
    .get();

  res.json({
    ok: true,
    connection: connSnap.exists ? connSnap.data() : { status: 'unknown' },
    pendingReminders: pendingRemSnap.data().count,
    timestamp: Date.now(),
  });
});

/**
 * Firestore'a yeni kritik uyarı yazıldığında isteğe bağlı harici webhook'a iletir.
 */
export const onAlertCreated = onDocumentCreated(
  { document: `${PREFIX}_alerts/{alertId}`, region: 'europe-west1' },
  async (event) => {
    const alert = event.data?.data();
    if (!alert) return;

    const webhookUrl = process.env.CLOUD_ALERT_WEBHOOK_URL;
    if (!webhookUrl) return;

    if (alert.severity !== 'urgent' && alert.severity !== 'high') return;

    await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'firebase_alert', alert, timestamp: Date.now() }),
    });
  }
);

/**
 * Her 10 dakikada bir gecikmiş hatırlatma olup olmadığını kontrol eder.
 * Worker çevrimdışı kaldıysa log kaydı düşer ve istenirse Telegram'a uyarı yollar.
 */
export const overdueReminderWatchdog = onSchedule(
  { schedule: 'every 10 minutes', region: 'europe-west1', timeZone: 'Europe/Istanbul' },
  async () => {
    const tenMinutesAgo = Date.now() - 10 * 60 * 1000;
    const snap = await db
      .collection(`${PREFIX}_reminders`)
      .where('status', '==', 'pending')
      .where('scheduledFor', '<=', tenMinutesAgo)
      .get();

    if (snap.empty) return;

    const msg = `⚠️ ${snap.size} adet zamanlanmış WhatsApp hatırlatması 10 dakikadan uzun süredir bekliyor. Baileys worker bağlantısını kontrol edin.`;
    await db.collection(`${PREFIX}_logs`).add({
      id: `cf_${Date.now()}`,
      level: 'warn',
      scope: 'watchdog',
      message: msg,
      createdAt: Date.now(),
    });

    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = process.env.TELEGRAM_CHAT_ID;
    if (botToken && chatId) {
      await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: msg }),
      });
    }
  }
);
