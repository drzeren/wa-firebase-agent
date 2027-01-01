import makeWASocket, {
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import QRCode from 'qrcode';
import qrcodeTerminal from 'qrcode-terminal';
import type { AppConfig } from '../config/env.js';
import {
  createFileAuthState,
  useFirestoreAuthState,
  type AuthStateResult,
} from '../firebase/authState.js';
import type { FirebaseResources } from '../firebase/client.js';
import type { AgentEngine } from '../services/agentEngine.js';
import type { DataStore } from '../store/dataStore.js';
import type { AgentConnectionState, MessageKind } from '../types/models.js';
import type { RealtimeBus } from '../utils/events.js';
import { displayPhoneFromJid } from '../utils/id.js';
import type { Logger } from '../utils/logger.js';

function unwrapMessageContent(msg: WAMessage['message']) {
  if (!msg) return null;
  if (msg.ephemeralMessage?.message) return msg.ephemeralMessage.message;
  if (msg.viewOnceMessage?.message) return msg.viewOnceMessage.message;
  if (msg.viewOnceMessageV2?.message) return msg.viewOnceMessageV2.message;
  if (msg.documentWithCaptionMessage?.message) return msg.documentWithCaptionMessage.message;
  return msg;
}

function extractMessageDetails(raw: WAMessage): {
  kind: MessageKind;
  text: string;
  caption?: string;
  mimeType?: string;
  fileName?: string;
  durationSec?: number;
  quotedMessageId?: string;
  quotedText?: string;
  isRevoke?: boolean;
  revokedMessageId?: string;
  isEdit?: boolean;
  editedMessageId?: string;
  editedText?: string;
} {
  const m = unwrapMessageContent(raw.message);
  if (!m) return { kind: 'unknown', text: '' };

  // Protocol messages (delete / edit)
  if (m.protocolMessage) {
    const pm = m.protocolMessage;
    if (pm.type === 0 && pm.key?.id) {
      return { kind: 'system', text: '', isRevoke: true, revokedMessageId: pm.key.id };
    }
    if (pm.type === 14 && pm.key?.id && pm.editedMessage) {
      const inner = unwrapMessageContent(pm.editedMessage);
      const editedText =
        inner?.conversation ||
        inner?.extendedTextMessage?.text ||
        inner?.imageMessage?.caption ||
        inner?.videoMessage?.caption ||
        '';
      return {
        kind: 'system',
        text: '',
        isEdit: true,
        editedMessageId: pm.key.id,
        editedText,
      };
    }
    return { kind: 'system', text: '' };
  }

  const contextInfo =
    m.extendedTextMessage?.contextInfo ||
    m.imageMessage?.contextInfo ||
    m.videoMessage?.contextInfo ||
    m.audioMessage?.contextInfo ||
    m.documentMessage?.contextInfo;

  const quotedMessageId = contextInfo?.stanzaId || undefined;
  const quotedText =
    contextInfo?.quotedMessage?.conversation ||
    contextInfo?.quotedMessage?.extendedTextMessage?.text ||
    undefined;

  if (m.conversation) {
    return { kind: 'text', text: m.conversation, quotedMessageId, quotedText };
  }
  if (m.extendedTextMessage?.text) {
    return { kind: 'text', text: m.extendedTextMessage.text, quotedMessageId, quotedText };
  }
  if (m.imageMessage) {
    return {
      kind: 'image',
      text: m.imageMessage.caption || '',
      caption: m.imageMessage.caption || undefined,
      mimeType: m.imageMessage.mimetype || 'image/jpeg',
      quotedMessageId,
      quotedText,
    };
  }
  if (m.videoMessage) {
    return {
      kind: 'video',
      text: m.videoMessage.caption || '',
      caption: m.videoMessage.caption || undefined,
      mimeType: m.videoMessage.mimetype || 'video/mp4',
      durationSec: m.videoMessage.seconds || undefined,
      quotedMessageId,
      quotedText,
    };
  }
  if (m.audioMessage) {
    return {
      kind: m.audioMessage.ptt ? 'voice' : 'audio',
      text: '',
      mimeType: m.audioMessage.mimetype || 'audio/ogg; codecs=opus',
      durationSec: m.audioMessage.seconds || undefined,
      quotedMessageId,
      quotedText,
    };
  }
  if (m.documentMessage) {
    return {
      kind: 'document',
      text: m.documentMessage.caption || m.documentMessage.fileName || '',
      caption: m.documentMessage.caption || undefined,
      mimeType: m.documentMessage.mimetype || 'application/octet-stream',
      fileName: m.documentMessage.fileName || undefined,
      quotedMessageId,
      quotedText,
    };
  }
  if (m.stickerMessage) {
    return { kind: 'sticker', text: '[Çıkartma]', mimeType: 'image/webp' };
  }
  if (m.locationMessage) {
    return {
      kind: 'location',
      text: `[Konum: ${m.locationMessage.degreesLatitude}, ${m.locationMessage.degreesLongitude}]`,
    };
  }
  if (m.contactMessage) {
    return { kind: 'contact', text: `[Kişi: ${m.contactMessage.displayName || 'Bilinmiyor'}]` };
  }
  if (m.pollCreationMessage?.name) {
    return { kind: 'poll', text: `[Anket: ${m.pollCreationMessage.name}]` };
  }
  if (m.reactionMessage) {
    return { kind: 'reaction', text: m.reactionMessage.text || '[Tepki]' };
  }
  return { kind: 'unknown', text: '' };
}

export class BaileysWhatsAppClient {
  private sock: WASocket | null = null;
  private auth: AuthStateResult | null = null;
  private groupNameCache = new Map<string, string>();
  private lidToPnMap = new Map<string, string>();
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stopping = false;
  private selfJid = '';

  constructor(
    private config: AppConfig,
    private firebase: FirebaseResources,
    private store: DataStore,
    private engine: AgentEngine,
    private bus: RealtimeBus,
    private logger: Logger
  ) {}

  getSelfJid(): string {
    return this.selfJid;
  }

  private resolveAuthMode(): 'firestore' | 'file' {
    if (this.config.authStoreMode === 'firestore' && this.firebase.firestore) return 'firestore';
    if (this.config.authStoreMode === 'file') return 'file';
    return this.firebase.firestore ? 'firestore' : 'file';
  }

  private async updateState(patch: Partial<AgentConnectionState>): Promise<void> {
    const current = await this.store.getConnectionState();
    const next: AgentConnectionState = {
      ...current,
      ...patch,
      storeMode: this.store.mode,
      authStoreMode: this.resolveAuthMode(),
      storageMode: this.firebase.storageConfigured ? 'firebase' : 'local',
      geminiConfigured: Boolean(this.config.geminiApiKey),
      firebaseConfigured: this.firebase.configured,
      demoMode: false,
      updatedAt: Date.now(),
    };
    await this.store.saveConnectionState(next);
    this.bus.publish('state', next);
  }

  async start(): Promise<void> {
    this.stopping = false;
    await this.updateState({ status: 'connecting', qrDataUrl: undefined, qrRaw: undefined });

    const authMode = this.resolveAuthMode();
    if (authMode === 'firestore' && this.firebase.firestore) {
      this.logger.info('Baileys v7 oturumu Firebase Firestore üzerinde saklanacak');
      this.auth = await useFirestoreAuthState(this.firebase.firestore, this.config.firestorePrefix);
    } else {
      this.logger.info({ authDir: this.config.authDir }, 'Baileys v7 oturumu yerel klasörde saklanacak');
      this.auth = await createFileAuthState(this.config.authDir);
    }

    const { version } = await fetchLatestBaileysVersion();
    const waLogger = this.logger.child({ module: 'baileys' });
    waLogger.level = 'warn';

    const sock = makeWASocket({
      version,
      auth: this.auth.state,
      logger: waLogger,
      printQRInTerminal: false,
      browser: ['WA Firebase Ajan', 'Chrome', '1.0.0'],
      syncFullHistory: false,
      markOnlineOnConnect: false,
    });
    this.sock = sock;

    sock.ev.on('creds.update', async () => {
      try {
        await this.auth?.saveCreds();
      } catch (err) {
        this.logger.error({ err }, 'Baileys kimlik bilgisi kaydedilemedi');
      }
    });

    sock.ev.on('lid-mapping.update', (mapping) => {
      if (Array.isArray(mapping)) {
        for (const item of mapping) {
          if (item && typeof item === 'object' && 'lid' in item && 'pn' in item) {
            this.lidToPnMap.set(String(item.lid), String(item.pn));
          }
        }
      }
    });

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        qrcodeTerminal.generate(qr, { small: true });
        try {
          const qrDataUrl = await QRCode.toDataURL(qr, { width: 280, margin: 1 });
          await this.updateState({ status: 'qr', qrDataUrl, qrRaw: qr, lastError: undefined });
        } catch (err) {
          this.logger.error({ err }, 'QR kod görseli oluşturulamadı');
        }
      }

      if (connection === 'open') {
        const rawUserId = sock.user?.id || '';
        this.selfJid = rawUserId ? jidNormalizedUser(rawUserId) : '';
        this.engine.setSelfJid(this.selfJid);
        await this.updateState({
          status: 'connected',
          phoneNumber: displayPhoneFromJid(this.selfJid),
          displayName: sock.user?.name || 'WhatsApp Hesabım',
          qrDataUrl: undefined,
          qrRaw: undefined,
          lastConnectedAt: Date.now(),
          lastError: undefined,
        });
        await this.engine.log('info', 'whatsapp', `WhatsApp bağlandı (${displayPhoneFromJid(this.selfJid)})`);
      }

      if (connection === 'close') {
        const statusCode = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;

        if (loggedOut) {
          await this.updateState({
            status: 'logged_out',
            lastError: 'Oturum telefondan kapatıldı. Yeniden QR kod tarayın.',
            qrDataUrl: undefined,
          });
          await this.engine.log('warn', 'whatsapp', 'Oturum kapatıldı (logged_out)');
          await this.auth?.clearAuth();
          return;
        }

        if (!this.stopping) {
          await this.updateState({
            status: 'disconnected',
            lastError: lastDisconnect?.error?.message || 'Bağlantı koptu, yeniden bağlanılıyor...',
          });
          this.reconnectTimer = setTimeout(() => {
            void this.start();
          }, 5_000);
        }
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify' && type !== 'append') return;

      for (const raw of messages) {
        try {
          await this.processMessage(raw, type === 'append');
        } catch (err) {
          this.logger.error({ err, id: raw.key?.id }, 'Mesaj işlenirken hata');
        }
      }
    });

    sock.ev.on('messages.update', async (updates) => {
      for (const upd of updates) {
        const msgId = upd.key?.id;
        if (!msgId) continue;
        // Handle message edit delivered via messages.update
        const edited = upd.update?.message?.editedMessage?.message;
        if (edited) {
          const text =
            edited.conversation ||
            edited.extendedTextMessage?.text ||
            edited.imageMessage?.caption ||
            '';
          if (text) await this.engine.handleMessageEdit(msgId, text);
        }
      }
    });
  }

  private async resolveChatName(chatJid: string, fallbackPushName?: string | null): Promise<string> {
    if (this.selfJid && jidNormalizedUser(chatJid) === this.selfJid) {
      return 'Kendine Not';
    }
    if (chatJid.endsWith('@g.us')) {
      const cached = this.groupNameCache.get(chatJid);
      if (cached) return cached;
      if (this.sock) {
        try {
          const meta = await this.sock.groupMetadata(chatJid);
          if (meta.subject) {
            this.groupNameCache.set(chatJid, meta.subject);
            return meta.subject;
          }
        } catch {
          // ignore metadata fetch failure
        }
      }
      return displayPhoneFromJid(chatJid);
    }
    return fallbackPushName || displayPhoneFromJid(chatJid);
  }

  private async processMessage(raw: WAMessage, isHistoryAppend: boolean): Promise<void> {
    const key = raw.key;
    if (!key.remoteJid || !key.id) return;
    if (key.remoteJid === 'status@broadcast') return;

    const details = extractMessageDetails(raw);

    if (details.isRevoke && details.revokedMessageId) {
      await this.engine.handleMessageDelete(details.revokedMessageId);
      return;
    }
    if (details.isEdit && details.editedMessageId && details.editedText !== undefined) {
      await this.engine.handleMessageEdit(details.editedMessageId, details.editedText);
      return;
    }

    if (details.kind === 'system' || details.kind === 'unknown' || details.kind === 'reaction') {
      return;
    }

    const chatJid = key.remoteJid;
    const altChatJid = this.lidToPnMap.get(chatJid) || (key as { remoteJidAlt?: string }).remoteJidAlt;
    const isGroup = chatJid.endsWith('@g.us');
    const isSelf = Boolean(this.selfJid && jidNormalizedUser(chatJid) === this.selfJid);
    const senderJid = isGroup ? key.participant || chatJid : chatJid;
    const senderName = key.fromMe
      ? 'Ben'
      : raw.pushName || displayPhoneFromJid(this.lidToPnMap.get(senderJid) || senderJid);
    const chatName = await this.resolveChatName(chatJid, key.fromMe ? undefined : raw.pushName);

    let mediaBuffer: Buffer | undefined;
    const wantsMedia =
      ['image', 'video', 'audio', 'voice', 'document'].includes(details.kind) &&
      !isHistoryAppend;

    if (wantsMedia && this.sock) {
      try {
        const downloaded = await downloadMediaMessage(
          raw,
          'buffer',
          {},
          { logger: this.logger.child({ module: 'media' }), reuploadRequest: this.sock.updateMediaMessage }
        );
        if (Buffer.isBuffer(downloaded)) {
          mediaBuffer = downloaded;
        }
      } catch (err) {
        this.logger.warn({ err, msgId: key.id }, 'Medya indirilemedi');
      }
    }

    const timestampSec = Number(raw.messageTimestamp || Math.floor(Date.now() / 1000));

    await this.engine.handleIncomingMessage(
      {
        id: key.id,
        chatJid,
        altChatJid,
        chatName,
        senderJid,
        senderName,
        isGroup,
        isSelf,
        fromMe: Boolean(key.fromMe),
        kind: details.kind,
        text: details.text,
        caption: details.caption,
        quotedMessageId: details.quotedMessageId,
        quotedText: details.quotedText,
        mediaBuffer,
        mediaMimeType: details.mimeType,
        mediaFileName: details.fileName,
        durationSec: details.durationSec,
        timestamp: timestampSec * 1000,
      },
      async (targetJid, text) => {
        await this.sendTextMessage(targetJid, text);
      }
    );
  }

  async sendTextMessage(jid: string, text: string): Promise<void> {
    if (!this.sock) {
      throw new Error('WhatsApp soketi bağlı değil');
    }
    await this.sock.sendMessage(jid, { text });
  }

  async sendSelfChat(text: string): Promise<boolean> {
    if (!this.sock || !this.selfJid) return false;
    await this.sock.sendMessage(this.selfJid, { text });
    return true;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.sock) {
      this.sock.end(undefined);
      this.sock = null;
    }
  }
}
