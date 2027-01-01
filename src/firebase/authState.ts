import {
  BufferJSON,
  initAuthCreds,
  proto,
  useMultiFileAuthState,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataTypeMap,
} from '@whiskeysockets/baileys';
import type { Firestore } from 'firebase-admin/firestore';
import { safeDocId } from '../utils/id.js';

export interface AuthStateResult {
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
  clearAuth: () => Promise<void>;
}

/**
 * Baileys v7 Firestore-backed Auth State Adapter.
 * Uses BufferJSON so Buffer/Uint8Array fields survive JSON round-trips intact,
 * and stores all Baileys v7 key families (including lid-mapping, device-list, tctoken).
 */
export async function useFirestoreAuthState(
  firestore: Firestore,
  prefix: string
): Promise<AuthStateResult> {
  const collection = firestore.collection(`${prefix}_auth_keys`);

  const writeData = async (key: string, data: unknown): Promise<void> => {
    const serialized = JSON.stringify(data, BufferJSON.replacer);
    await collection.doc(safeDocId(key)).set({
      key,
      data: serialized,
      updatedAt: Date.now(),
    });
  };

  const readData = async (key: string): Promise<unknown | null> => {
    const snap = await collection.doc(safeDocId(key)).get();
    if (!snap.exists) return null;
    const raw = snap.data()?.data;
    if (typeof raw !== 'string') return null;
    return JSON.parse(raw, BufferJSON.reviver);
  };

  const removeData = async (key: string): Promise<void> => {
    await collection.doc(safeDocId(key)).delete();
  };

  const creds = ((await readData('creds')) as AuthenticationCreds | null) || initAuthCreds();

  const state: AuthenticationState = {
    creds,
    keys: {
      get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
        const result: { [id: string]: SignalDataTypeMap[T] } = {};
        await Promise.all(
          ids.map(async (id) => {
            let value = await readData(`${type}-${id}`);
            if (type === 'app-state-sync-key' && value) {
              value = proto.Message.AppStateSyncKeyData.create(
                value as proto.Message.IAppStateSyncKeyData
              );
            }
            if (value !== null && value !== undefined) {
              result[id] = value as SignalDataTypeMap[T];
            }
          })
        );
        return result;
      },
      set: async (data) => {
        const tasks: Promise<void>[] = [];
        for (const category of Object.keys(data) as (keyof SignalDataTypeMap)[]) {
          const entries = data[category];
          if (!entries) continue;
          for (const id of Object.keys(entries)) {
            const value = entries[id];
            const key = `${category}-${id}`;
            if (value) {
              tasks.push(writeData(key, value));
            } else {
              tasks.push(removeData(key));
            }
          }
        }
        await Promise.all(tasks);
      },
    },
  };

  return {
    state,
    saveCreds: () => writeData('creds', creds),
    clearAuth: async () => {
      const snap = await collection.get();
      const batch = firestore.batch();
      for (const doc of snap.docs) {
        batch.delete(doc.ref);
      }
      await batch.commit();
    },
  };
}

export async function createFileAuthState(authDir: string): Promise<AuthStateResult> {
  const { state, saveCreds } = await useMultiFileAuthState(authDir);
  return {
    state,
    saveCreds,
    clearAuth: async () => {
      const fs = await import('node:fs/promises');
      await fs.rm(authDir, { recursive: true, force: true });
    },
  };
}
