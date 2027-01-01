import { loadConfig } from './config/env.js';
import { initFirebase } from './firebase/client.js';
import { MediaStorageService } from './firebase/storage.js';
import { createApiApp } from './server/apiServer.js';
import { AgentEngine } from './services/agentEngine.js';
import { GeminiService } from './services/geminiService.js';
import { NotificationService } from './services/notificationService.js';
import { ReminderService } from './services/reminderService.js';
import type { DataStore } from './store/dataStore.js';
import { FirestoreStore } from './store/firestoreStore.js';
import { LocalJsonStore } from './store/localStore.js';
import { RealtimeBus } from './utils/events.js';
import { createLogger } from './utils/logger.js';
import { BaileysWhatsAppClient } from './whatsapp/baileysClient.js';

async function main() {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);
  const bus = new RealtimeBus();

  const firebase = initFirebase(config, logger);
  const store: DataStore =
    config.storeMode !== 'local' && firebase.firestore
      ? new FirestoreStore(firebase.firestore, config)
      : new LocalJsonStore(config, true);

  await store.init();

  const storage = new MediaStorageService(config, firebase, logger);
  const gemini = new GeminiService(config, logger);
  const notifications = new NotificationService(config, logger);
  const reminders = new ReminderService(store, notifications, bus, logger, config.demoMode);
  const engine = new AgentEngine(
    config,
    store,
    storage,
    gemini,
    notifications,
    reminders,
    bus,
    logger
  );

  let waClient: BaileysWhatsAppClient | null = null;

  if (config.demoMode) {
    logger.info('DEMO_MODE aktif — örnek Türkçe veriler yükleniyor (QR kod gerekmez)');
    await engine.seedDemoData();
    await store.saveConnectionState({
      status: 'demo',
      phoneNumber: '+90 555 000 00 00',
      displayName: 'Demo Hesabı',
      storeMode: store.mode,
      authStoreMode: 'demo',
      storageMode: storage.mode,
      geminiConfigured: gemini.configured,
      firebaseConfigured: firebase.configured,
      demoMode: true,
      updatedAt: Date.now(),
    });
  } else {
    waClient = new BaileysWhatsAppClient(config, firebase, store, engine, bus, logger);
    notifications.setSelfChatSender((text) => waClient!.sendSelfChat(text));
    reminders.setSender((jid, text) => waClient!.sendTextMessage(jid, text));
    waClient.start().catch((err) => {
      logger.error({ err }, 'Baileys başlatma hatası');
    });
  }

  reminders.start(15_000);
  const settings = await store.getSettings();
  engine.startScheduler(settings.dailySummaryCron);

  const app = createApiApp({
    config,
    store,
    storage,
    gemini,
    reminders,
    engine,
    bus,
    logger,
    sendDirectMessage: waClient ? (jid, text) => waClient!.sendTextMessage(jid, text) : undefined,
  });

  const server = app.listen(config.port, '0.0.0.0', () => {
    logger.info(
      {
        port: config.port,
        storeMode: store.mode,
        storageMode: storage.mode,
        geminiConfigured: gemini.configured,
        demoMode: config.demoMode,
      },
      `🚀 WhatsApp Firebase Ajan çalışıyor: http://0.0.0.0:${config.port}`
    );
  });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Kapatılıyor...');
    reminders.stop();
    engine.stopScheduler();
    await waClient?.stop();
    server.close(() => process.exit(0));
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Kritik başlatma hatası:', err);
  process.exit(1);
});
