import fs from 'node:fs/promises';
import path from 'node:path';
import type { AppConfig } from '../config/env.js';
import type { FirebaseResources } from './client.js';
import type { Logger } from '../utils/logger.js';

export interface UploadedMedia {
  storageProvider: 'firebase' | 'local';
  storagePath: string;
  url: string;
  sizeBytes: number;
}

function extFromMime(mimeType: string, fallback = 'bin'): string {
  const map: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'video/mp4': 'mp4',
    'audio/ogg': 'ogg',
    'audio/ogg; codecs=opus': 'ogg',
    'audio/mpeg': 'mp3',
    'audio/mp4': 'm4a',
    'audio/wav': 'wav',
    'application/pdf': 'pdf',
    'text/plain': 'txt',
  };
  const key = mimeType.toLowerCase().trim();
  if (map[key]) return map[key];
  const base = key.split(';')[0];
  return map[base] || fallback;
}

export class MediaStorageService {
  constructor(
    private config: AppConfig,
    private firebase: FirebaseResources,
    private logger: Logger
  ) {}

  get mode(): 'firebase' | 'local' {
    return this.firebase.storageConfigured && this.firebase.storage ? 'firebase' : 'local';
  }

  async saveMedia(
    mediaId: string,
    buffer: Buffer,
    mimeType: string,
    originalName?: string
  ): Promise<UploadedMedia> {
    const ext = originalName?.includes('.')
      ? originalName.split('.').pop()?.replace(/[^a-zA-Z0-9]/g, '') || extFromMime(mimeType)
      : extFromMime(mimeType);
    const safeFileName = `${mediaId}.${ext}`;
    const dateFolder = new Date().toISOString().slice(0, 10);

    if (this.firebase.storageConfigured && this.firebase.storage && this.firebase.bucketName) {
      try {
        const storagePath = `${this.config.firestorePrefix}/media/${dateFolder}/${safeFileName}`;
        const file = this.firebase.storage.bucket(this.firebase.bucketName).file(storagePath);
        await file.save(buffer, {
          contentType: mimeType.split(';')[0],
          resumable: false,
          metadata: {
            metadata: {
              mediaId,
              originalName: originalName || safeFileName,
            },
          },
        });
        const [signedUrl] = await file.getSignedUrl({
          action: 'read',
          expires: Date.now() + 7 * 24 * 60 * 60 * 1000,
        });
        return {
          storageProvider: 'firebase',
          storagePath,
          url: signedUrl,
          sizeBytes: buffer.length,
        };
      } catch (err) {
        this.logger.warn({ err, mediaId }, 'Firebase Storage yüklemesi başarısız, yerel diske kaydediliyor');
      }
    }

    const folder = path.join(this.config.mediaDir, dateFolder);
    await fs.mkdir(folder, { recursive: true });
    const fullPath = path.join(folder, safeFileName);
    await fs.writeFile(fullPath, buffer);
    const relativePath = path.relative(this.config.mediaDir, fullPath).replace(/\\/g, '/');

    return {
      storageProvider: 'local',
      storagePath: relativePath,
      url: `/api/media-file/${encodeURIComponent(relativePath)}`,
      sizeBytes: buffer.length,
    };
  }

  async resolveLocalFile(relativeEncoded: string): Promise<string | null> {
    const decoded = decodeURIComponent(relativeEncoded);
    const resolved = path.resolve(this.config.mediaDir, decoded);
    const root = path.resolve(this.config.mediaDir);
    if (!resolved.startsWith(root + path.sep)) return null;
    try {
      await fs.access(resolved);
      return resolved;
    } catch {
      return null;
    }
  }
}
