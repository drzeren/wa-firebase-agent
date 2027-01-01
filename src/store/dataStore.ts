import type { AppConfig } from '../config/env.js';
import type {
  AgentConnectionState,
  AgentLogEntry,
  AgentSettings,
  AlertRecord,
  ChatRecord,
  DashboardStats,
  MediaRecord,
  MessageRecord,
  MessageRevision,
  RuleRecord,
  ScheduledMessageRecord,
  SummaryRecord,
  TaskRecord,
  TranscriptRecord,
} from '../types/models.js';
import { makeId } from '../utils/id.js';

export interface MessageQuery {
  chatJid?: string;
  search?: string;
  onlyDeleted?: boolean;
  onlyEdited?: boolean;
  kind?: string;
  since?: number;
  limit?: number;
}

export interface DataStore {
  readonly mode: 'firestore' | 'local';
  init(): Promise<void>;

  // State & settings
  getSettings(): Promise<AgentSettings>;
  updateSettings(patch: Partial<AgentSettings>): Promise<AgentSettings>;
  getConnectionState(): Promise<AgentConnectionState>;
  saveConnectionState(state: AgentConnectionState): Promise<void>;
  getStats(): Promise<DashboardStats>;

  // Chats
  upsertChat(chat: ChatRecord): Promise<void>;
  getChat(jid: string): Promise<ChatRecord | null>;
  listChats(limit?: number): Promise<ChatRecord[]>;

  // Messages & revisions
  saveMessage(msg: MessageRecord): Promise<void>;
  updateMessage(id: string, patch: Partial<MessageRecord>): Promise<MessageRecord | null>;
  getMessage(id: string): Promise<MessageRecord | null>;
  listMessages(query?: MessageQuery): Promise<MessageRecord[]>;
  saveRevision(rev: MessageRevision): Promise<void>;
  listRevisions(messageId?: string, limit?: number): Promise<MessageRevision[]>;

  // Media
  saveMedia(media: MediaRecord): Promise<void>;
  listMedia(kind?: string, limit?: number): Promise<MediaRecord[]>;

  // Transcripts
  saveTranscript(tr: TranscriptRecord): Promise<void>;
  listTranscripts(limit?: number): Promise<TranscriptRecord[]>;

  // Summaries
  saveSummary(summary: SummaryRecord): Promise<void>;
  listSummaries(limit?: number): Promise<SummaryRecord[]>;

  // Tasks
  saveTask(task: TaskRecord): Promise<void>;
  updateTask(id: string, patch: Partial<TaskRecord>): Promise<TaskRecord | null>;
  deleteTask(id: string): Promise<boolean>;
  listTasks(status?: 'open' | 'done' | 'all', limit?: number): Promise<TaskRecord[]>;

  // Scheduled Reminders
  saveReminder(reminder: ScheduledMessageRecord): Promise<void>;
  getReminder(id: string): Promise<ScheduledMessageRecord | null>;
  updateReminder(id: string, patch: Partial<ScheduledMessageRecord>): Promise<ScheduledMessageRecord | null>;
  deleteReminder(id: string): Promise<boolean>;
  listReminders(status?: string, limit?: number): Promise<ScheduledMessageRecord[]>;
  getDueReminders(now: number): Promise<ScheduledMessageRecord[]>;

  // Rules & Alerts
  saveRule(rule: RuleRecord): Promise<void>;
  updateRule(id: string, patch: Partial<RuleRecord>): Promise<RuleRecord | null>;
  deleteRule(id: string): Promise<boolean>;
  listRules(): Promise<RuleRecord[]>;
  saveAlert(alert: AlertRecord): Promise<void>;
  updateAlert(id: string, patch: Partial<AlertRecord>): Promise<AlertRecord | null>;
  listAlerts(onlyUnread?: boolean, limit?: number): Promise<AlertRecord[]>;

  // Logs
  addLog(entry: AgentLogEntry): Promise<void>;
  listLogs(limit?: number): Promise<AgentLogEntry[]>;
}

export function createDefaultSettings(config: AppConfig): AgentSettings {
  return {
    paused: false,
    replyMode: config.replyMode,
    archiveFilterMode: config.archiveFilterMode,
    archiveWhitelist: config.archiveWhitelist,
    archiveBlacklist: config.archiveBlacklist,
    aiFilterMode: config.aiFilterMode,
    aiWhitelist: config.aiWhitelist,
    aiBlacklist: config.aiBlacklist,
    autoTranscribeVoice: config.autoTranscribeVoice,
    autoAnalyzeMedia: config.autoAnalyzeMedia,
    autoExtractTasks: true,
    archiveMedia: config.archiveMedia,
    notifySelfChat: config.notifySelfChat,
    remindersEnabled: true,
    dailySummaryEnabled: true,
    dailySummaryCron: config.dailySummaryCron,
    quietHours: config.quietHours,
    autoReplyCooldownSec: config.autoReplyCooldownSec,
    autoReplyPrompt:
      'Sen kullanıcının kişisel WhatsApp asistanısın. Kısa, kibar ve Türkçe yanıt ver. Bilmediğin veya söz gerektiren konularda "Şu an müsait değilim, en kısa sürede dönüş yapacağım." şeklinde yanıt ver.',
    geminiModel: config.geminiModel,
    geminiFastModel: config.geminiFastModel,
    telegramEnabled: Boolean(config.telegramBotToken && config.telegramChatId),
    webhookEnabled: Boolean(config.webhookUrl),
    webhookUrl: config.webhookUrl,
    updatedAt: Date.now(),
  };
}

export function createStarterRules(): RuleRecord[] {
  const now = Date.now();
  return [
    {
      id: makeId('rule'),
      name: 'Acil Mesaj Uyarısı',
      enabled: true,
      matchType: 'regex',
      pattern: '\\b(acil|hemen ara|çok önemli|kritik)\\b',
      severity: 'urgent',
      notifySelfChat: true,
      notifyTelegram: true,
      notifyWebhook: true,
      createTask: true,
      hitCount: 0,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: makeId('rule'),
      name: 'Fatura / Ödeme / IBAN',
      enabled: true,
      matchType: 'regex',
      pattern: '\\b(fatura|iban|ödeme|dekont|havale|eft|son ödeme)\\b',
      severity: 'high',
      notifySelfChat: true,
      notifyTelegram: false,
      notifyWebhook: true,
      createTask: true,
      hitCount: 0,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: makeId('rule'),
      name: 'Kargo / Teslimat Takibi',
      enabled: true,
      matchType: 'regex',
      pattern: '\\b(kargo|teslimat|kurye|şube|takip no|dağıtımda)\\b',
      severity: 'medium',
      notifySelfChat: true,
      notifyTelegram: false,
      notifyWebhook: false,
      createTask: false,
      hitCount: 0,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: makeId('rule'),
      name: 'Toplantı / Randevu',
      enabled: true,
      matchType: 'regex',
      pattern: '\\b(toplantı|randevu|zoom|meet|görüşme)\\b',
      severity: 'medium',
      notifySelfChat: false,
      notifyTelegram: false,
      notifyWebhook: false,
      createTask: true,
      hitCount: 0,
      createdAt: now,
      updatedAt: now,
    },
  ];
}
