import cron from 'node-cron';
import type { AppConfig } from '../config/env.js';
import type { MediaStorageService } from '../firebase/storage.js';
import type { DataStore } from '../store/dataStore.js';
import type {
  AgentLogEntry,
  ChatRecord,
  MediaRecord,
  MessageKind,
  MessageRecord,
  MessageRevision,
  SummaryRecord,
  TaskRecord,
  TranscriptRecord,
} from '../types/models.js';
import type { RealtimeBus } from '../utils/events.js';
import { makeId } from '../utils/id.js';
import type { Logger } from '../utils/logger.js';
import {
  isWithinQuietHours,
  shouldArchiveChat,
  shouldSendToAi,
} from '../utils/privacyFilter.js';
import { extractRuleBasedTask } from '../utils/turkishParser.js';
import { handleSelfCommand } from './commandHandler.js';
import type { GeminiService } from './geminiService.js';
import type { NotificationService } from './notificationService.js';
import type { ReminderService } from './reminderService.js';
import { buildAlertFromMatch, matchRules } from './ruleEngine.js';

export interface IncomingMessagePayload {
  id: string;
  chatJid: string;
  altChatJid?: string;
  chatName: string;
  senderJid: string;
  senderName: string;
  isGroup: boolean;
  isSelf: boolean;
  fromMe: boolean;
  kind: MessageKind;
  text: string;
  caption?: string;
  quotedMessageId?: string;
  quotedText?: string;
  mediaBuffer?: Buffer;
  mediaMimeType?: string;
  mediaFileName?: string;
  durationSec?: number;
  timestamp: number;
}

export class AgentEngine {
  private lastAutoReplyAt = new Map<string, number>();
  private cronTask: cron.ScheduledTask | null = null;
  private selfJid = '';

  constructor(
    private config: AppConfig,
    private store: DataStore,
    private storage: MediaStorageService,
    private gemini: GeminiService,
    private notifications: NotificationService,
    private reminders: ReminderService,
    private bus: RealtimeBus,
    private logger: Logger
  ) {}

  setSelfJid(jid: string): void {
    this.selfJid = jid;
  }

  startScheduler(cronExpr?: string): void {
    this.stopScheduler();
    const expr = cronExpr || this.config.dailySummaryCron;
    if (!cron.validate(expr)) {
      this.logger.warn({ expr }, 'Geçersiz DAILY_SUMMARY_CRON ifadesi; zamanlayıcı atlandı');
      return;
    }
    this.cronTask = cron.schedule(
      expr,
      async () => {
        const settings = await this.store.getSettings();
        if (settings.paused || !settings.dailySummaryEnabled) return;
        try {
          await this.generateAndSaveSummary({ hours: 24, scope: 'all', deliver: true });
        } catch (err) {
          this.logger.error({ err }, 'Günlük özet zamanlayıcısı başarısız');
        }
      },
      { timezone: this.config.timezone }
    );
    this.logger.info({ expr, tz: this.config.timezone }, 'Günlük özet zamanlayıcısı aktif');
  }

  stopScheduler(): void {
    if (this.cronTask) {
      this.cronTask.stop();
      this.cronTask = null;
    }
  }

  async log(level: AgentLogEntry['level'], scope: string, message: string, meta?: Record<string, unknown>): Promise<void> {
    const entry: AgentLogEntry = {
      id: makeId('log'),
      level,
      scope,
      message,
      meta,
      createdAt: Date.now(),
    };
    await this.store.addLog(entry);
    this.bus.publish('log', entry);
  }

  async handleIncomingMessage(
    input: IncomingMessagePayload,
    replySender?: (jid: string, text: string) => Promise<void>
  ): Promise<void> {
    const settings = await this.store.getSettings();

    // 1. Always allow self-chat commands even when paused (!dinle / !durum)
    if (input.isSelf && input.fromMe && input.text.trim().startsWith('!')) {
      const tempMsg: MessageRecord = {
        id: input.id,
        chatJid: input.chatJid,
        chatName: 'Kendine Not',
        senderJid: input.senderJid,
        senderName: 'Ben',
        isGroup: false,
        fromMe: true,
        kind: input.kind,
        text: input.text,
        isDeleted: false,
        isEdited: false,
        editCount: 0,
        isAiProcessed: false,
        timestamp: input.timestamp,
        createdAt: Date.now(),
      };
      const response = await handleSelfCommand(tempMsg, {
        store: this.store,
        gemini: this.gemini,
        reminders: this.reminders,
        selfJid: this.selfJid || input.chatJid,
        generateSummary: async ({ chatFilter, hours }) => {
          const summary = await this.generateAndSaveSummary({
            hours: hours || 24,
            scope: chatFilter ? 'chat' : 'all',
            chatFilter,
            deliver: false,
          });
          return [
            `📝 *${summary.title}*`,
            summary.content,
            summary.highlights.length ? `\n*Öne çıkanlar:*\n${summary.highlights.map((h) => `• ${h}`).join('\n')}` : '',
            summary.actionItems.length ? `\n*Yapılacaklar:*\n${summary.actionItems.map((a) => `• ${a}`).join('\n')}` : '',
          ]
            .filter(Boolean)
            .join('\n');
        },
      });
      if (response) {
        if (replySender) {
          await replySender(input.chatJid, response);
        } else {
          await this.notifications.sendSelfChat(response);
        }
      }
      return;
    }

    if (settings.paused) return;

    // 2. Privacy filter check for archiving
    if (!shouldArchiveChat(settings, input.chatJid, input.altChatJid)) return;

    const existingChat = await this.store.getChat(input.chatJid);
    const messageRecord: MessageRecord = {
      id: input.id,
      chatJid: input.chatJid,
      chatName: input.chatName || existingChat?.name || input.chatJid,
      senderJid: input.senderJid,
      senderName: input.senderName || input.senderJid,
      isGroup: input.isGroup,
      fromMe: input.fromMe,
      kind: input.kind,
      text: input.text,
      caption: input.caption,
      quotedMessageId: input.quotedMessageId,
      quotedText: input.quotedText,
      mediaMimeType: input.mediaMimeType,
      mediaFileName: input.mediaFileName,
      durationSec: input.durationSec,
      isDeleted: false,
      isEdited: false,
      editCount: 0,
      isAiProcessed: false,
      timestamp: input.timestamp,
      createdAt: Date.now(),
    };

    const aiAllowed = shouldSendToAi(settings, input.chatJid, input.altChatJid);

    // 3. Archive media (Firebase Storage or local disk)
    if (
      settings.archiveMedia &&
      input.mediaBuffer &&
      input.mediaBuffer.length > 0 &&
      input.mediaBuffer.length <= this.config.maxMediaBytes
    ) {
      const mediaId = makeId('media');
      const mimeType = input.mediaMimeType || 'application/octet-stream';
      const uploaded = await this.storage.saveMedia(
        mediaId,
        input.mediaBuffer,
        mimeType,
        input.mediaFileName
      );
      messageRecord.mediaId = mediaId;
      messageRecord.mediaUrl = uploaded.url;

      const mediaRecord: MediaRecord = {
        id: mediaId,
        messageId: messageRecord.id,
        chatJid: messageRecord.chatJid,
        chatName: messageRecord.chatName,
        senderName: messageRecord.senderName,
        kind: messageRecord.kind,
        mimeType,
        fileName: input.mediaFileName || `${mediaId}`,
        sizeBytes: uploaded.sizeBytes,
        storageProvider: uploaded.storageProvider,
        storagePath: uploaded.storagePath,
        url: uploaded.url,
        createdAt: Date.now(),
      };

      // 4. Voice note automatic transcription (Gemini free tier)
      if (
        (input.kind === 'voice' || input.kind === 'audio') &&
        settings.autoTranscribeVoice &&
        aiAllowed
      ) {
        try {
          const trResult = await this.gemini.transcribeAudio(
            input.mediaBuffer,
            mimeType,
            settings.geminiModel
          );
          const trId = makeId('tr');
          const transcript: TranscriptRecord = {
            id: trId,
            messageId: messageRecord.id,
            chatJid: messageRecord.chatJid,
            chatName: messageRecord.chatName,
            senderName: messageRecord.senderName,
            mediaId,
            audioUrl: uploaded.url,
            durationSec: input.durationSec,
            transcript: trResult.transcript,
            summary: trResult.summary,
            actionItems: trResult.actionItems,
            language: trResult.language,
            provider: trResult.provider,
            model: trResult.model,
            createdAt: Date.now(),
          };
          await this.store.saveTranscript(transcript);
          this.bus.publish('transcript', transcript);
          messageRecord.transcriptId = trId;
          messageRecord.transcriptText = trResult.transcript;
          messageRecord.isAiProcessed = trResult.provider === 'gemini';

          if (trResult.provider === 'gemini' && settings.notifySelfChat && !input.fromMe) {
            await this.notifications.sendSelfChat(
              `🎙 *Sesli Mesaj Çözüldü*\n• Kimden: ${messageRecord.senderName} (${messageRecord.chatName})\n• Özet: ${trResult.summary}\n• Metin: ${trResult.transcript.slice(0, 600)}`
            );
          }

          if (settings.autoExtractTasks && trResult.actionItems.length > 0) {
            for (const item of trResult.actionItems.slice(0, 3)) {
              const now = Date.now();
              const task: TaskRecord = {
                id: makeId('task'),
                title: item,
                priority: 'medium',
                status: 'open',
                sourceMessageId: messageRecord.id,
                sourceChatJid: messageRecord.chatJid,
                sourceChatName: messageRecord.chatName,
                sourceSenderName: messageRecord.senderName,
                createdBy: 'ai',
                createdAt: now,
                updatedAt: now,
              };
              await this.store.saveTask(task);
              this.bus.publish('task', task);
            }
          }
        } catch (err) {
          this.logger.warn({ err, messageId: messageRecord.id }, 'Sesli mesaj işlenemedi');
        }
      } else if (
        (input.kind === 'image' || input.kind === 'document') &&
        settings.autoAnalyzeMedia &&
        aiAllowed &&
        this.gemini.configured
      ) {
        try {
          const analysis = await this.gemini.analyzeMedia(
            input.mediaBuffer,
            mimeType,
            input.caption,
            settings.geminiModel
          );
          if (analysis) {
            mediaRecord.aiAnalysis = analysis;
            messageRecord.mediaAnalysis = analysis;
            messageRecord.isAiProcessed = true;
          }
        } catch (err) {
          this.logger.warn({ err, messageId: messageRecord.id }, 'Medya analizi başarısız');
        }
      }

      await this.store.saveMedia(mediaRecord);
      this.bus.publish('media', mediaRecord);
    }

    // 5. Save message & update chat metadata
    await this.store.saveMessage(messageRecord);
    const chatRecord: ChatRecord = {
      jid: messageRecord.chatJid,
      altJid: input.altChatJid || existingChat?.altJid,
      name: messageRecord.chatName,
      isGroup: messageRecord.isGroup,
      isSelf: input.isSelf,
      unreadCount: input.fromMe ? 0 : (existingChat?.unreadCount || 0) + 1,
      lastMessageText: (
        messageRecord.transcriptText ||
        messageRecord.text ||
        messageRecord.caption ||
        `[${messageRecord.kind}]`
      ).slice(0, 140),
      lastMessageAt: messageRecord.timestamp,
      lastSenderName: messageRecord.senderName,
      messageCount: (existingChat?.messageCount || 0) + 1,
      updatedAt: Date.now(),
    };
    await this.store.upsertChat(chatRecord);
    this.bus.publish('message', messageRecord);
    this.bus.publish('chat', chatRecord);

    // Do not run alerts / auto-reply on own outgoing messages
    if (input.fromMe) return;

    // 6. Rule Engine Alerts
    const rules = await this.store.listRules();
    const matches = matchRules(rules, messageRecord);
    if (matches.length > 0) {
      const matchedIds: string[] = [];
      for (const m of matches) {
        matchedIds.push(m.rule.id);
        const alertText = [
          `🚨 *Uyarı: ${m.rule.name}* (${m.rule.severity.toUpperCase()})`,
          `• Sohbet: ${messageRecord.chatName}`,
          `• Gönderen: ${messageRecord.senderName}`,
          `• Eşleşen: \`${m.matchedValue}\``,
          `• Mesaj: ${(messageRecord.transcriptText || messageRecord.text || messageRecord.caption || '').slice(0, 300)}`,
        ].join('\n');

        const delivered = await this.notifications.dispatch(
          settings,
          {
            selfChat: m.rule.notifySelfChat,
            telegram: m.rule.notifyTelegram,
            webhook: m.rule.notifyWebhook,
          },
          'rule_alert',
          alertText,
          {
            ruleName: m.rule.name,
            severity: m.rule.severity,
            chatName: messageRecord.chatName,
            senderName: messageRecord.senderName,
            matchedValue: m.matchedValue,
            text: messageRecord.transcriptText || messageRecord.text,
          }
        );

        const alert = buildAlertFromMatch(m, messageRecord, delivered);
        await this.store.saveAlert(alert);
        await this.store.updateRule(m.rule.id, { hitCount: (m.rule.hitCount || 0) + 1 });
        this.bus.publish('alert', alert);

        if (m.rule.createTask) {
          const now = Date.now();
          const task: TaskRecord = {
            id: makeId('task'),
            title: `[${m.rule.name}] ${(messageRecord.transcriptText || messageRecord.text).slice(0, 90)}`,
            priority: m.rule.severity === 'urgent' || m.rule.severity === 'high' ? 'high' : 'medium',
            status: 'open',
            sourceMessageId: messageRecord.id,
            sourceChatJid: messageRecord.chatJid,
            sourceChatName: messageRecord.chatName,
            sourceSenderName: messageRecord.senderName,
            createdBy: 'rule',
            createdAt: now,
            updatedAt: now,
          };
          await this.store.saveTask(task);
          this.bus.publish('task', task);
        }
      }
      await this.store.updateMessage(messageRecord.id, { matchedRuleIds: matchedIds });
    }

    // 7. Automatic task extraction (rule-based fallback + optional Gemini)
    if (settings.autoExtractTasks && (messageRecord.text || '').length >= 10) {
      const candidate = extractRuleBasedTask(messageRecord.text);
      if (candidate && matches.every((m) => !m.rule.createTask)) {
        const now = Date.now();
        const task: TaskRecord = {
          id: makeId('task'),
          title: candidate.title,
          dueDate: candidate.dueDate,
          priority: candidate.priority,
          status: 'open',
          sourceMessageId: messageRecord.id,
          sourceChatJid: messageRecord.chatJid,
          sourceChatName: messageRecord.chatName,
          sourceSenderName: messageRecord.senderName,
          createdBy: 'rule',
          createdAt: now,
          updatedAt: now,
        };
        await this.store.saveTask(task);
        this.bus.publish('task', task);
      }
    }

    // 8. Controlled Draft / Auto Reply (OFF by default: read_only)
    if (
      settings.replyMode !== 'read_only' &&
      !input.isGroup &&
      aiAllowed &&
      this.gemini.configured &&
      (messageRecord.text || messageRecord.transcriptText)
    ) {
      const history = await this.store.listMessages({ chatJid: messageRecord.chatJid, limit: 12 });
      try {
        const suggestion = await this.gemini.generateReply(
          settings.autoReplyPrompt,
          history,
          messageRecord,
          settings.geminiFastModel
        );
        if (suggestion) {
          const updated = await this.store.updateMessage(messageRecord.id, {
            draftReply: suggestion,
            isAiProcessed: true,
          });
          if (updated) this.bus.publish('message_update', updated);

          if (settings.replyMode === 'draft' && settings.notifySelfChat) {
            await this.notifications.sendSelfChat(
              `✍️ *Yanıt Taslağı (${messageRecord.chatName})*\nGelen: ${(messageRecord.text || '').slice(0, 140)}\n\nÖnerilen: ${suggestion}`
            );
          } else if (settings.replyMode === 'auto' && replySender) {
            if (!isWithinQuietHours(settings.quietHours, new Date(), this.config.timezone)) {
              const last = this.lastAutoReplyAt.get(messageRecord.chatJid) || 0;
              if (Date.now() - last >= settings.autoReplyCooldownSec * 1000) {
                await replySender(messageRecord.chatJid, suggestion);
                this.lastAutoReplyAt.set(messageRecord.chatJid, Date.now());
                await this.log('info', 'auto-reply', `Otomatik yanıt gönderildi → ${messageRecord.chatName}`);
              }
            }
          }
        }
      } catch (err) {
        this.logger.warn({ err }, 'Yanıt taslağı/otomatik yanıt üretilemedi');
      }
    }
  }

  async handleMessageEdit(messageId: string, newText: string, editedAt = Date.now()): Promise<void> {
    const existing = await this.store.getMessage(messageId);
    if (!existing) return;
    if (existing.text === newText) return;

    const rev: MessageRevision = {
      id: makeId('rev'),
      messageId,
      chatJid: existing.chatJid,
      previousText: existing.text,
      newText,
      changeType: 'edit',
      changedAt: editedAt,
    };
    await this.store.saveRevision(rev);

    const updated = await this.store.updateMessage(messageId, {
      text: newText,
      isEdited: true,
      editedAt,
      editCount: (existing.editCount || 0) + 1,
    });
    if (updated) this.bus.publish('message_update', updated);
    await this.log('info', 'anti-edit', `Mesaj düzenlendi (${existing.chatName} / ${existing.senderName})`);
  }

  async handleMessageDelete(messageId: string, deletedAt = Date.now()): Promise<void> {
    const existing = await this.store.getMessage(messageId);
    if (!existing || existing.isDeleted) return;

    const rev: MessageRevision = {
      id: makeId('rev'),
      messageId,
      chatJid: existing.chatJid,
      previousText: existing.text || existing.caption || `[${existing.kind}]`,
      changeType: 'delete',
      changedAt: deletedAt,
    };
    await this.store.saveRevision(rev);

    const updated = await this.store.updateMessage(messageId, {
      isDeleted: true,
      deletedAt,
    });
    if (updated) this.bus.publish('message_update', updated);

    const settings = await this.store.getSettings();
    if (settings.notifySelfChat) {
      await this.notifications.sendSelfChat(
        `🗑 *Silinen Mesaj Yakalandı*\n• Sohbet: ${existing.chatName}\n• Gönderen: ${existing.senderName}\n• İçerik: ${(existing.text || existing.caption || `[${existing.kind}]`).slice(0, 400)}`
      );
    }
    await this.log('warn', 'anti-delete', `Silinen mesaj korundu (${existing.chatName} / ${existing.senderName})`);
  }

  async generateAndSaveSummary(opts: {
    hours?: number;
    scope?: 'all' | 'chat' | 'group';
    chatJid?: string;
    chatFilter?: string;
    deliver?: boolean;
  }): Promise<SummaryRecord> {
    const hours = opts.hours ?? 24;
    const periodEnd = Date.now();
    const periodStart = periodEnd - hours * 60 * 60 * 1000;

    let targetChatJid = opts.chatJid;
    let targetChatName = '';

    if (!targetChatJid && opts.chatFilter) {
      const chats = await this.store.listChats(100);
      const q = opts.chatFilter.toLowerCase();
      const matched = chats.find(
        (c) => c.name.toLowerCase().includes(q) || c.jid.toLowerCase().includes(q)
      );
      if (matched) {
        targetChatJid = matched.jid;
        targetChatName = matched.name;
      }
    } else if (targetChatJid) {
      const c = await this.store.getChat(targetChatJid);
      targetChatName = c?.name || targetChatJid;
    }

    let messages = await this.store.listMessages({
      chatJid: targetChatJid,
      since: periodStart,
      limit: 200,
    });
    if (opts.scope === 'group' && !targetChatJid) {
      messages = messages.filter((m) => m.isGroup);
    }

    const scopeLabel = targetChatName
      ? `${targetChatName} (Son ${hours} saat)`
      : opts.scope === 'group'
        ? `Grup Mesajları (Son ${hours} saat)`
        : `Günlük Genel (Son ${hours} saat)`;

    const settings = await this.store.getSettings();
    const filteredForAi = messages.filter((m) => shouldSendToAi(settings, m.chatJid));
    const result = await this.gemini.summarizeMessages(
      filteredForAi,
      scopeLabel,
      settings.geminiModel
    );

    let deliveredTo: string[] = [];
    if (opts.deliver) {
      const digest = [
        `📋 *${result.title}*`,
        result.content,
        result.highlights.length ? `\n*Öne Çıkanlar:*\n${result.highlights.map((h) => `• ${h}`).join('\n')}` : '',
        result.actionItems.length ? `\n*Yapılacaklar:*\n${result.actionItems.map((a) => `• ${a}`).join('\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      deliveredTo = await this.notifications.dispatch(
        settings,
        { selfChat: true, telegram: true, webhook: true },
        'daily_summary',
        digest,
        { title: result.title, content: result.content, messageCount: filteredForAi.length }
      );
    }

    const summary: SummaryRecord = {
      id: makeId('sum'),
      scope: targetChatJid ? 'chat' : opts.scope || 'all',
      chatJid: targetChatJid,
      chatName: targetChatName || undefined,
      title: result.title,
      content: result.content,
      highlights: result.highlights,
      actionItems: result.actionItems,
      messageCount: filteredForAi.length,
      periodStart,
      periodEnd,
      provider: result.provider,
      model: result.model,
      deliveredTo,
      createdAt: Date.now(),
    };

    await this.store.saveSummary(summary);
    this.bus.publish('summary', summary);
    await this.log('info', 'summary', `Özet oluşturuldu: ${summary.title} (${summary.messageCount} mesaj)`);
    return summary;
  }

  async seedDemoData(): Promise<void> {
    const existing = await this.store.listMessages({ limit: 1 });
    if (existing.length > 0) return;

    const now = Date.now();
    const min = 60_000;
    const hour = 60 * min;

    const chats: ChatRecord[] = [
      {
        jid: '905551112233@s.whatsapp.net',
        name: 'Ahmet Yılmaz',
        isGroup: false,
        unreadCount: 2,
        lastMessageText: 'Faturayı yarın 14:00’e kadar gönderir misin?',
        lastMessageAt: now - 12 * min,
        lastSenderName: 'Ahmet Yılmaz',
        messageCount: 3,
        updatedAt: now,
      },
      {
        jid: '1203630421889900@g.us',
        name: 'Proje Ekibi',
        isGroup: true,
        unreadCount: 5,
        lastMessageText: 'Toplantı linki paylaşıldı, 16:30’da Meet’teyiz.',
        lastMessageAt: now - 35 * min,
        lastSenderName: 'Zeynep Kaya',
        messageCount: 4,
        updatedAt: now,
      },
      {
        jid: '905339998877@s.whatsapp.net',
        name: 'Selin Demir',
        isGroup: false,
        unreadCount: 1,
        lastMessageText: '[Sesli Mesaj] Müşteri sunumuyla ilgili iki küçük değişiklik var...',
        lastMessageAt: now - 2 * hour,
        lastSenderName: 'Selin Demir',
        messageCount: 2,
        updatedAt: now,
      },
    ];
    for (const c of chats) await this.store.upsertChat(c);

    const m1: MessageRecord = {
      id: 'demo_msg_1',
      chatJid: chats[0].jid,
      chatName: chats[0].name,
      senderJid: chats[0].jid,
      senderName: 'Ahmet Yılmaz',
      isGroup: false,
      fromMe: false,
      kind: 'text',
      text: 'Selam, bu ayki sunucu faturasını ve IBAN bilgisini yarın 14:00’e kadar gönderebilir misin? Acil muhasebe bekliyor.',
      isDeleted: false,
      isEdited: false,
      editCount: 0,
      isAiProcessed: true,
      timestamp: now - 12 * min,
      createdAt: now - 12 * min,
    };
    const m2: MessageRecord = {
      id: 'demo_msg_2',
      chatJid: chats[0].jid,
      chatName: chats[0].name,
      senderJid: chats[0].jid,
      senderName: 'Ahmet Yılmaz',
      isGroup: false,
      fromMe: false,
      kind: 'text',
      text: 'Fiyat 12.500 TL olarak güncellendi.',
      isDeleted: false,
      isEdited: true,
      editedAt: now - 18 * min,
      editCount: 1,
      isAiProcessed: false,
      timestamp: now - 25 * min,
      createdAt: now - 25 * min,
    };
    const m3: MessageRecord = {
      id: 'demo_msg_3',
      chatJid: chats[1].jid,
      chatName: chats[1].name,
      senderJid: '905441234567@s.whatsapp.net',
      senderName: 'Murat Ak',
      isGroup: true,
      fromMe: false,
      kind: 'text',
      text: 'Test ortamının şifresini yanlışlıkla buraya yazmıştım, hemen siliyorum.',
      isDeleted: true,
      deletedAt: now - 40 * min,
      isEdited: false,
      editCount: 0,
      isAiProcessed: false,
      timestamp: now - 42 * min,
      createdAt: now - 42 * min,
    };
    const m4: MessageRecord = {
      id: 'demo_msg_4',
      chatJid: chats[1].jid,
      chatName: chats[1].name,
      senderJid: '905321110022@s.whatsapp.net',
      senderName: 'Zeynep Kaya',
      isGroup: true,
      fromMe: false,
      kind: 'text',
      text: 'Arkadaşlar bugünkü sprint toplantısı 16:30’da başlayacak, herkes kendi demo ekranını hazırlasın lütfen.',
      isDeleted: false,
      isEdited: false,
      editCount: 0,
      isAiProcessed: true,
      timestamp: now - 35 * min,
      createdAt: now - 35 * min,
    };
    const m5: MessageRecord = {
      id: 'demo_msg_5',
      chatJid: chats[2].jid,
      chatName: chats[2].name,
      senderJid: chats[2].jid,
      senderName: 'Selin Demir',
      isGroup: false,
      fromMe: false,
      kind: 'voice',
      text: '',
      durationSec: 47,
      transcriptId: 'tr_demo_1',
      transcriptText:
        'Merhaba, yarınki müşteri sunumunda fiyat tablosunu biraz sadeleştirirsek çok iyi olur. Ayrıca kargo takip numarasını da akşam beşten önce paylaşabilir misin?',
      mediaMimeType: 'audio/ogg',
      isDeleted: false,
      isEdited: false,
      editCount: 0,
      isAiProcessed: true,
      timestamp: now - 2 * hour,
      createdAt: now - 2 * hour,
    };

    for (const m of [m1, m2, m3, m4, m5]) await this.store.saveMessage(m);

    await this.store.saveRevision({
      id: 'rev_demo_1',
      messageId: m2.id,
      chatJid: m2.chatJid,
      previousText: 'Fiyat 10.800 TL olarak görünüyor.',
      newText: m2.text,
      changeType: 'edit',
      changedAt: now - 18 * min,
    });
    await this.store.saveRevision({
      id: 'rev_demo_2',
      messageId: m3.id,
      chatJid: m3.chatJid,
      previousText: m3.text,
      changeType: 'delete',
      changedAt: now - 40 * min,
    });

    await this.store.saveTranscript({
      id: 'tr_demo_1',
      messageId: m5.id,
      chatJid: m5.chatJid,
      chatName: m5.chatName,
      senderName: m5.senderName,
      durationSec: 47,
      transcript: m5.transcriptText!,
      summary: 'Müşteri sunumundaki fiyat tablosunun sadeleştirilmesi ve 17:00 öncesi kargo takip numarasının paylaşılması isteniyor.',
      actionItems: [
        'Müşteri sunumundaki fiyat tablosunu sadeleştir',
        '17:00 öncesi kargo takip numarasını Selin’e gönder',
      ],
      language: 'tr',
      provider: 'gemini',
      model: this.config.geminiModel,
      createdAt: now - 2 * hour,
    });

    await this.store.saveSummary({
      id: 'sum_demo_1',
      scope: 'all',
      title: 'Günlük Örnek Özet',
      content:
        'Bugün 3 aktif sohbette toplam 5 önemli mesaj kaydedildi. Ahmet muhasebe için sunucu faturası ve IBAN bilgisi bekliyor, Proje Ekibi saat 16:30’da toplanıyor, Selin ise sesli mesajla sunum ve kargo takip no rica etti.',
      highlights: [
        'Ahmet Yılmaz fiyat bilgisini 10.800 TL’den 12.500 TL’ye düzenledi.',
        'Proje Ekibi grubunda 1 silinen mesaj anti-delete ile korundu.',
        'Selin Demir’in 47 saniyelik sesli mesajı yazıya çevrildi.',
      ],
      actionItems: [
        'Sunucu faturası ve IBAN bilgisini yarın 14:00’e kadar Ahmet’e gönder',
        '16:30 sprint toplantısına demo ekranıyla katıl',
        'Kargo takip numarasını Selin’e ilet',
      ],
      messageCount: 5,
      periodStart: now - 24 * hour,
      periodEnd: now,
      provider: 'gemini',
      model: this.config.geminiModel,
      deliveredTo: ['self_chat'],
      createdAt: now - 10 * min,
    });

    await this.store.saveTask({
      id: 'task_demo_1',
      title: 'Sunucu faturası ve IBAN bilgisini Ahmet Yılmaz’a gönder',
      dueDate: 'Yarın 14:00',
      priority: 'high',
      status: 'open',
      sourceMessageId: m1.id,
      sourceChatJid: m1.chatJid,
      sourceChatName: m1.chatName,
      sourceSenderName: m1.senderName,
      createdBy: 'ai',
      createdAt: now - 12 * min,
      updatedAt: now - 12 * min,
    });
    await this.store.saveTask({
      id: 'task_demo_2',
      title: 'Müşteri sunumu fiyat tablosunu sadeleştir',
      dueDate: 'Bugün',
      priority: 'medium',
      status: 'open',
      sourceMessageId: m5.id,
      sourceChatJid: m5.chatJid,
      sourceChatName: m5.chatName,
      sourceSenderName: m5.senderName,
      createdBy: 'ai',
      createdAt: now - 110 * min,
      updatedAt: now - 110 * min,
    });

    await this.store.saveReminder({
      id: 'rem_demo_1',
      recipientJid: chats[0].jid,
      recipientName: 'Ahmet Yılmaz',
      message: 'Merhaba Ahmet, sunucu faturası ve IBAN bilgisini e-posta ile ilettim, kontrol edebilir misin?',
      scheduledFor: now + 3 * hour,
      recurrence: 'none',
      status: 'pending',
      attempts: 0,
      createdBy: 'user',
      createdAt: now - 15 * min,
      updatedAt: now - 15 * min,
    });
    await this.store.saveReminder({
      id: 'rem_demo_2',
      recipientJid: chats[1].jid,
      recipientName: 'Proje Ekibi',
      message: '⏰ Hatırlatma: Günlük stand-up toplantımız 15 dakika sonra başlıyor!',
      scheduledFor: now + 20 * hour,
      recurrence: 'daily',
      status: 'pending',
      attempts: 0,
      createdBy: 'user',
      createdAt: now - 1 * hour,
      updatedAt: now - 1 * hour,
    });

    await this.store.saveAlert({
      id: 'alert_demo_1',
      ruleName: 'Fatura / Ödeme / IBAN',
      severity: 'high',
      messageId: m1.id,
      chatJid: m1.chatJid,
      chatName: m1.chatName,
      senderName: m1.senderName,
      excerpt: m1.text,
      matchedValue: 'fatura',
      acknowledged: false,
      deliveredTo: ['self_chat', 'webhook'],
      createdAt: now - 12 * min,
    });

    await this.log('info', 'demo', 'Örnek demo verileri yüklendi (mesajlar, sesli transkript, anti-delete, özet, görevler ve zamanlanmış hatırlatmalar)');
  }
}
