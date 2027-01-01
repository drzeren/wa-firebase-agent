import type { DataStore } from '../store/dataStore.js';
import type { ScheduledMessageRecord } from '../types/models.js';
import type { RealtimeBus } from '../utils/events.js';
import { displayPhoneFromJid, makeId, normalizeJid } from '../utils/id.js';
import type { Logger } from '../utils/logger.js';
import { nextOccurrence } from '../utils/turkishParser.js';
import type { NotificationService } from './notificationService.js';

export type DirectMessageSender = (jid: string, text: string) => Promise<void>;

export interface CreateReminderInput {
  recipientJid: string;
  recipientName?: string;
  message: string;
  scheduledFor: number;
  recurrence?: ScheduledMessageRecord['recurrence'];
  sourceTaskId?: string;
  createdBy?: ScheduledMessageRecord['createdBy'];
}

const MAX_ATTEMPTS = 3;

export class ReminderService {
  private timer: NodeJS.Timeout | null = null;
  private sender: DirectMessageSender | null = null;
  private running = false;

  constructor(
    private store: DataStore,
    private notifications: NotificationService,
    private bus: RealtimeBus,
    private logger: Logger,
    private demoMode = false
  ) {}

  setSender(sender: DirectMessageSender): void {
    this.sender = sender;
  }

  start(intervalMs = 15_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, intervalMs);
    this.logger.info({ intervalMs }, 'Zamanlanmış hatırlatma servisi başlatıldı');
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async createReminder(input: CreateReminderInput): Promise<ScheduledMessageRecord> {
    const recipientJid = normalizeJid(input.recipientJid);
    if (!recipientJid) {
      throw new Error('Geçersiz alıcı telefon numarası veya JID');
    }
    const existingChat = await this.store.getChat(recipientJid);
    const now = Date.now();
    const record: ScheduledMessageRecord = {
      id: makeId('rem'),
      recipientJid,
      recipientName: input.recipientName?.trim() || existingChat?.name || displayPhoneFromJid(recipientJid),
      message: input.message.trim(),
      scheduledFor: input.scheduledFor,
      recurrence: input.recurrence || 'none',
      status: 'pending',
      attempts: 0,
      sourceTaskId: input.sourceTaskId,
      createdBy: input.createdBy || 'user',
      createdAt: now,
      updatedAt: now,
    };
    await this.store.saveReminder(record);
    this.bus.publish('reminder', record);
    await this.logInfo(`Yeni hatırlatma planlandı: ${record.recipientName} (${new Date(record.scheduledFor).toLocaleString('tr-TR')})`);
    return record;
  }

  async cancelReminder(id: string): Promise<ScheduledMessageRecord | null> {
    const updated = await this.store.updateReminder(id, { status: 'cancelled' });
    if (updated) this.bus.publish('reminder', updated);
    return updated;
  }

  async tick(now = Date.now()): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let sentCount = 0;

    try {
      const settings = await this.store.getSettings();
      if (settings.paused || !settings.remindersEnabled) return 0;

      const due = await this.store.getDueReminders(now);
      for (const rem of due) {
        const ok = await this.dispatchOne(rem, false);
        if (ok) sentCount++;
      }
    } catch (err) {
      this.logger.error({ err }, 'Hatırlatma tarama döngüsü hatası');
    } finally {
      this.running = false;
    }

    return sentCount;
  }

  async sendNow(id: string): Promise<ScheduledMessageRecord | null> {
    const rem = await this.store.getReminder(id);
    if (!rem) return null;
    await this.dispatchOne(rem, true);
    return this.store.getReminder(id);
  }

  private async dispatchOne(rem: ScheduledMessageRecord, manual: boolean): Promise<boolean> {
    if (!this.demoMode && !this.sender) {
      this.logger.warn({ id: rem.id }, 'WhatsApp bağlantısı aktif olmadığı için hatırlatma bekliyor');
      return false;
    }

    try {
      if (this.demoMode) {
        this.logger.info({ id: rem.id, recipient: rem.recipientName }, '[DEMO] Hatırlatma gönderildi olarak simüle edildi');
      } else if (this.sender) {
        await this.sender(rem.recipientJid, rem.message);
      }

      const now = Date.now();
      const updated = await this.store.updateReminder(rem.id, {
        status: 'sent',
        attempts: rem.attempts + 1,
        sentAt: now,
        lastError: undefined,
      });
      if (updated) this.bus.publish('reminder', updated);

      await this.logInfo(
        `${manual ? '[Manuel] ' : ''}Hatırlatma gönderildi → ${rem.recipientName}: ${rem.message.slice(0, 80)}`
      );

      const settings = await this.store.getSettings();
      if (settings.notifySelfChat && !this.demoMode && rem.createdBy !== 'user') {
        await this.notifications.sendSelfChat(
          `⏰ *Hatırlatma gönderildi*\nAlıcı: ${rem.recipientName}\nMesaj: ${rem.message}`
        );
      }

      // Schedule next occurrence if recurring
      const nextTs = nextOccurrence(rem.scheduledFor, rem.recurrence);
      if (nextTs && !manual) {
        const nextRec: ScheduledMessageRecord = {
          ...rem,
          id: makeId('rem'),
          scheduledFor: nextTs,
          status: 'pending',
          attempts: 0,
          sentAt: undefined,
          lastError: undefined,
          createdAt: now,
          updatedAt: now,
        };
        await this.store.saveReminder(nextRec);
        this.bus.publish('reminder', nextRec);
      }

      return true;
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      const attempts = rem.attempts + 1;
      const status = attempts >= MAX_ATTEMPTS ? 'failed' : 'pending';
      const updated = await this.store.updateReminder(rem.id, {
        attempts,
        status,
        lastError: errorMsg,
      });
      if (updated) this.bus.publish('reminder', updated);
      await this.store.addLog({
        id: makeId('log'),
        level: 'error',
        scope: 'reminder',
        message: `Hatırlatma gönderilemedi (${rem.recipientName}): ${errorMsg}`,
        createdAt: Date.now(),
      });
      return false;
    }
  }

  private async logInfo(message: string): Promise<void> {
    const entry = {
      id: makeId('log'),
      level: 'info' as const,
      scope: 'reminder',
      message,
      createdAt: Date.now(),
    };
    await this.store.addLog(entry);
    this.bus.publish('log', entry);
  }
}
