export type MessageKind =
  | 'text'
  | 'image'
  | 'video'
  | 'audio'
  | 'voice'
  | 'document'
  | 'sticker'
  | 'location'
  | 'contact'
  | 'poll'
  | 'reaction'
  | 'system'
  | 'unknown';

export type ReplyMode = 'read_only' | 'draft' | 'auto';
export type FilterMode = 'all' | 'whitelist' | 'blacklist';
export type RuleMatchType = 'contains' | 'regex' | 'sender' | 'exact';
export type AlertSeverity = 'low' | 'medium' | 'high' | 'urgent';

export interface MessageRevision {
  id: string;
  messageId: string;
  chatJid: string;
  previousText: string;
  newText?: string;
  changeType: 'edit' | 'delete';
  changedAt: number;
}

export interface ChatRecord {
  jid: string;
  altJid?: string;
  name: string;
  isGroup: boolean;
  isSelf?: boolean;
  unreadCount: number;
  lastMessageText: string;
  lastMessageAt: number;
  lastSenderName?: string;
  messageCount: number;
  updatedAt: number;
}

export interface MessageRecord {
  id: string;
  chatJid: string;
  chatName: string;
  senderJid: string;
  senderName: string;
  isGroup: boolean;
  fromMe: boolean;
  kind: MessageKind;
  text: string;
  caption?: string;
  quotedMessageId?: string;
  quotedText?: string;
  mediaId?: string;
  mediaUrl?: string;
  mediaMimeType?: string;
  mediaFileName?: string;
  durationSec?: number;
  transcriptId?: string;
  transcriptText?: string;
  mediaAnalysis?: string;
  draftReply?: string;
  isDeleted: boolean;
  deletedAt?: number;
  isEdited: boolean;
  editedAt?: number;
  editCount: number;
  isAiProcessed: boolean;
  matchedRuleIds?: string[];
  timestamp: number;
  createdAt: number;
}

export interface MediaRecord {
  id: string;
  messageId: string;
  chatJid: string;
  chatName: string;
  senderName: string;
  kind: MessageKind;
  mimeType: string;
  fileName: string;
  sizeBytes: number;
  storageProvider: 'firebase' | 'local';
  storagePath: string;
  url: string;
  aiAnalysis?: string;
  createdAt: number;
}

export interface TranscriptRecord {
  id: string;
  messageId: string;
  chatJid: string;
  chatName: string;
  senderName: string;
  mediaId?: string;
  audioUrl?: string;
  durationSec?: number;
  transcript: string;
  summary: string;
  actionItems: string[];
  language: string;
  provider: 'gemini' | 'fallback';
  model: string;
  createdAt: number;
}

export interface SummaryRecord {
  id: string;
  scope: 'all' | 'chat' | 'group';
  chatJid?: string;
  chatName?: string;
  title: string;
  content: string;
  highlights: string[];
  actionItems: string[];
  messageCount: number;
  periodStart: number;
  periodEnd: number;
  provider: 'gemini' | 'fallback';
  model: string;
  deliveredTo: string[];
  createdAt: number;
}

export interface TaskRecord {
  id: string;
  title: string;
  notes?: string;
  dueDate?: string;
  priority: 'low' | 'medium' | 'high';
  status: 'open' | 'done';
  sourceMessageId?: string;
  sourceChatJid?: string;
  sourceChatName?: string;
  sourceSenderName?: string;
  createdBy: 'ai' | 'rule' | 'command' | 'user';
  createdAt: number;
  updatedAt: number;
}

export interface RuleRecord {
  id: string;
  name: string;
  enabled: boolean;
  matchType: RuleMatchType;
  pattern: string;
  chatFilter?: string;
  severity: AlertSeverity;
  notifySelfChat: boolean;
  notifyTelegram: boolean;
  notifyWebhook: boolean;
  createTask: boolean;
  hitCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface AlertRecord {
  id: string;
  ruleId?: string;
  ruleName: string;
  severity: AlertSeverity;
  messageId: string;
  chatJid: string;
  chatName: string;
  senderName: string;
  excerpt: string;
  matchedValue: string;
  acknowledged: boolean;
  deliveredTo: string[];
  createdAt: number;
}

export type ReminderRecurrence = 'none' | 'daily' | 'weekly';
export type ReminderStatus = 'pending' | 'sent' | 'failed' | 'cancelled';

export interface ScheduledMessageRecord {
  id: string;
  recipientJid: string;
  recipientName: string;
  message: string;
  scheduledFor: number;
  recurrence: ReminderRecurrence;
  status: ReminderStatus;
  attempts: number;
  lastError?: string;
  sentAt?: number;
  sourceTaskId?: string;
  createdBy: 'user' | 'command' | 'ai';
  createdAt: number;
  updatedAt: number;
}

export interface AgentSettings {
  paused: boolean;
  replyMode: ReplyMode;
  archiveFilterMode: FilterMode;
  archiveWhitelist: string[];
  archiveBlacklist: string[];
  aiFilterMode: FilterMode;
  aiWhitelist: string[];
  aiBlacklist: string[];
  autoTranscribeVoice: boolean;
  autoAnalyzeMedia: boolean;
  autoExtractTasks: boolean;
  archiveMedia: boolean;
  notifySelfChat: boolean;
  remindersEnabled: boolean;
  dailySummaryEnabled: boolean;
  dailySummaryCron: string;
  quietHours: string;
  autoReplyCooldownSec: number;
  autoReplyPrompt: string;
  geminiModel: string;
  geminiFastModel: string;
  telegramEnabled: boolean;
  webhookEnabled: boolean;
  webhookUrl: string;
  updatedAt: number;
}

export type ConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'qr'
  | 'connected'
  | 'logged_out'
  | 'demo'
  | 'error';

export interface AgentConnectionState {
  status: ConnectionStatus;
  phoneNumber?: string;
  displayName?: string;
  qrDataUrl?: string;
  qrRaw?: string;
  lastConnectedAt?: number;
  lastError?: string;
  storeMode: 'firestore' | 'local';
  authStoreMode: 'firestore' | 'file' | 'both' | 'demo';
  storageMode: 'firebase' | 'local';
  geminiConfigured: boolean;
  firebaseConfigured: boolean;
  demoMode: boolean;
  updatedAt: number;
}

export interface AgentLogEntry {
  id: string;
  level: 'info' | 'warn' | 'error';
  scope: string;
  message: string;
  meta?: Record<string, unknown>;
  createdAt: number;
}

export interface DashboardStats {
  totalChats: number;
  totalGroups: number;
  totalMessages: number;
  todayMessages: number;
  deletedMessages: number;
  editedMessages: number;
  totalMedia: number;
  totalTranscripts: number;
  totalSummaries: number;
  openTasks: number;
  pendingReminders: number;
  unreadAlerts: number;
  activeRules: number;
}

export interface StoredFile {
  buffer: Buffer;
  mimeType: string;
  fileName: string;
}

export type RealtimeEventType =
  | 'state'
  | 'message'
  | 'message_update'
  | 'chat'
  | 'transcript'
  | 'summary'
  | 'task'
  | 'reminder'
  | 'alert'
  | 'rule'
  | 'media'
  | 'settings'
  | 'log';

export interface RealtimeEvent<T = unknown> {
  type: RealtimeEventType;
  payload: T;
  timestamp: number;
}
