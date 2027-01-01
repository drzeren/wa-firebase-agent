import fs from 'node:fs';
import path from 'node:path';
import { initializeApp, cert, getApps, applicationDefault, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getStorage, type Storage } from 'firebase-admin/storage';
import type { AppConfig } from '../config/env.js';
import type { Logger } from '../utils/logger.js';

export interface FirebaseResources {
  configured: boolean;
  storageConfigured: boolean;
  app?: App;
  firestore?: Firestore;
  storage?: Storage;
  bucketName?: string;
}

export function initFirebase(config: AppConfig, logger: Logger): FirebaseResources {
  if (config.demoMode || config.storeMode === 'local') {
    return { configured: false, storageConfigured: false };
  }

  try {
    let app: App | undefined = getApps()[0];

    if (!app) {
      if (config.firebaseServiceAccountJson.trim()) {
        const parsed = JSON.parse(config.firebaseServiceAccountJson);
        app = initializeApp({
          credential: cert(parsed),
          projectId: parsed.project_id || config.firebaseProjectId || undefined,
          storageBucket: config.firebaseStorageBucket || undefined,
        });
      } else {
        const resolvedPath = path.resolve(config.firebaseServiceAccountPath);
        if (fs.existsSync(resolvedPath)) {
          const parsed = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
          app = initializeApp({
            credential: cert(parsed),
            projectId: parsed.project_id || config.firebaseProjectId || undefined,
            storageBucket: config.firebaseStorageBucket || undefined,
          });
        } else if (config.firebaseProjectId || process.env.GOOGLE_APPLICATION_CREDENTIALS || process.env.FIRESTORE_EMULATOR_HOST) {
          app = initializeApp({
            credential: process.env.FIRESTORE_EMULATOR_HOST ? undefined : applicationDefault(),
            projectId: config.firebaseProjectId || 'demo-wa-agent',
            storageBucket: config.firebaseStorageBucket || undefined,
          });
        } else {
          logger.warn(
            'Firebase kimlik bilgisi bulunamadı (service-account.json / FIREBASE_SERVICE_ACCOUNT_JSON / FIREBASE_PROJECT_ID). Yerel JSON moduna geçiliyor.'
          );
          return { configured: false, storageConfigured: false };
        }
      }
    }

    const firestore = getFirestore(app);
    firestore.settings({ ignoreUndefinedProperties: true });

    let storage: Storage | undefined;
    let storageConfigured = false;
    if (config.firebaseStorageBucket) {
      storage = getStorage(app);
      storageConfigured = true;
    }

    logger.info(
      { storageConfigured, bucket: config.firebaseStorageBucket || undefined, prefix: config.firestorePrefix },
      'Firebase bağlantısı hazır'
    );

    return {
      configured: true,
      storageConfigured,
      app,
      firestore,
      storage,
      bucketName: config.firebaseStorageBucket || undefined,
    };
  } catch (err) {
    logger.error({ err }, 'Firebase başlatılırken hata oluştu; yerel JSON moduna geçiliyor');
    return { configured: false, storageConfigured: false };
  }
}
