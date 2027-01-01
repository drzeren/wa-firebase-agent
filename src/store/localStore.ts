import fs from 'node:fs/promises';
import path from 'node:path';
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
import {
  createDefaultSettings,
  createStarterRules,
  type DataStore,
  type MessageQuery,
} from './dataStore.js';

interface LocalSnapshot {
  settings: AgentSettings;
  connectionState: AgentConnectionState;
  chats: Record<string, ChatRecord>;
  messages: Record<string, MessageRecord>;
  revisions: MessageRevision[];
  media: MediaRecord[];
  transcripts: TranscriptRecord[];
  summaries: SummaryRecord[];
  tasks: Record<string, TaskRecord>;
  reminders: Record<string, ScheduledMessageRecord>;
  rules: Record<string, RuleRecord>;
  alerts: Record<string, AlertRecord>;
  logs: AgentLogEntry[];
}

export class LocalJsonStore implements DataStore {
  readonly mode = 'local' as const;
  private filePath: string;
  private state: LocalSnapshot;
  private saveTimer: NodeJS.Timeout | null = null;
  private persistEnabled: boolean;

  constructor(
    private config: AppConfig,
    persistEnabled = true
  ) {
    this.persistEnabled = persistEnabled;
    this.filePath = path.join(config.dataDir, 'local-db.json');
    const rulesObj: Record<string, RuleRecord> = {};
    for (const r of createStarterRules()) {
      rulesObj[r.id] = r;
    }
    this.state = {
      settings: createDefaultSettings(config),
      connectionState: {
        status: config.demoMode ? 'demo' : 'disconnected',
        storeMode: 'local',
        authStoreMode: config.demoMode ? 'demo' : 'file',
        storageMode: 'local',
        geminiConfigured: Boolean(config.geminiApiKey),
        firebaseConfigured: false,
        demoMode: config.demoMode,
        updatedAt: Date.now(),
      },
      chats: {},
      messages: {},
      revisions: [],
      media: [],
      transcripts: [],
      summaries: [],
      tasks: {},
      reminders: {},
      rules: rulesObj,
      alerts: {},
      logs: [],
    };
  }

  async init(): Promise<void> {
    if (!this.persistEnabled) return;
    await fs.mkdir(this.config.dataDir, { recursive: true });
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<LocalSnapshot>;
      this.state = {
        ...this.state,
        ...parsed,
        settings: { ...createDefaultSettings(this.config), ...(parsed.settings || {}) },
        reminders: parsed.reminders || {},
        rules: parsed.rules && Object.keys(parsed.rules).length > 0 ? parsed.rules : this.state.rules,
      };
    } catch {
      await this.flush();
    }
  }

  private scheduleFlush(): void {
    if (!this.persistEnabled) return;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.flush();
    }, 200);
  }

  async flush(): Promise<void> {
    if (!this.persistEnabled) return;
    await fs.mkdir(this.config.dataDir, { recursive: true });
    await fs.writeFile(this.filePath, JSON.stringify(this.state, null, 2), 'utf8');
  }

  async getSettings(): Promise<AgentSettings> {
    return { ...this.state.settings };
  }

  async updateSettings(patch: Partial<AgentSettings>): Promise<AgentSettings> {
    this.state.settings = { ...this.state.settings, ...patch, updatedAt: Date.now() };
    this.scheduleFlush();
    return { ...this.state.settings };
  }

  async getConnectionState(): Promise<AgentConnectionState> {
    return { ...this.state.connectionState };
  }

  async saveConnectionState(state: AgentConnectionState): Promise<void> {
    this.state.connectionState = { ...state };
    this.scheduleFlush();
  }

  async getStats(): Promise<DashboardStats> {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const chats = Object.values(this.state.chats);
    const msgs = Object.values(this.state.messages);
    return {
      totalChats: chats.length,
      totalGroups: chats.filter((c) => c.isGroup).length,
      totalMessages: msgs.length,
      todayMessages: msgs.filter((m) => m.timestamp >= startOfDay.getTime()).length,
      deletedMessages: msgs.filter((m) => m.isDeleted).length,
      editedMessages: msgs.filter((m) => m.isEdited).length,
      totalMedia: this.state.media.length,
      totalTranscripts: this.state.transcripts.length,
      totalSummaries: this.state.summaries.length,
      openTasks: Object.values(this.state.tasks).filter((t) => t.status === 'open').length,
      pendingReminders: Object.values(this.state.reminders).filter((r) => r.status === 'pending').length,
      unreadAlerts: Object.values(this.state.alerts).filter((a) => !a.acknowledged).length,
      activeRules: Object.values(this.state.rules).filter((r) => r.enabled).length,
    };
  }

  async upsertChat(chat: ChatRecord): Promise<void> {
    const prev = this.state.chats[chat.jid];
    this.state.chats[chat.jid] = prev ? { ...prev, ...chat } : { ...chat };
    this.scheduleFlush();
  }

  async getChat(jid: string): Promise<ChatRecord | null> {
    return this.state.chats[jid] ? { ...this.state.chats[jid] } : null;
  }

  async listChats(limit = 100): Promise<ChatRecord[]> {
    return Object.values(this.state.chats)
      .sort((a, b) => b.lastMessageAt - a.lastMessageAt)
      .slice(0, limit);
  }

  async saveMessage(msg: MessageRecord): Promise<void> {
    this.state.messages[msg.id] = { ...msg };
    this.scheduleFlush();
  }

  async updateMessage(id: string, patch: Partial<MessageRecord>): Promise<MessageRecord | null> {
    const existing = this.state.messages[id];
    if (!existing) return null;
    const merged = { ...existing, ...patch };
    this.state.messages[id] = merged;
    this.scheduleFlush();
    return { ...merged };
  }

  async getMessage(id: string): Promise<MessageRecord | null> {
    return this.state.messages[id] ? { ...this.state.messages[id] } : null;
  }

  async listMessages(query: MessageQuery = {}): Promise<MessageRecord[]> {
    let list = Object.values(this.state.messages);
    if (query.chatJid) list = list.filter((m) => m.chatJid === query.chatJid);
    if (query.since) list = list.filter((m) => m.timestamp >= query.since!);
    if (query.onlyDeleted) list = list.filter((m) => m.isDeleted);
    if (query.onlyEdited) list = list.filter((m) => m.isEdited);
    if (query.kind && query.kind !== 'all') list = list.filter((m) => m.kind === query.kind);
    if (query.search) {
      const q = query.search.toLowerCase();
      list = list.filter(
        (m) =>
          (m.text || '').toLowerCase().includes(q) ||
          (m.caption || '').toLowerCase().includes(q) ||
          (m.transcriptText || '').toLowerCase().includes(q) ||
          (m.senderName || '').toLowerCase().includes(q) ||
          (m.chatName || '').toLowerCase().includes(q)
      );
    }
    return list.sort((a, b) => b.timestamp - a.timestamp).slice(0, query.limit ?? 100);
  }

  async saveRevision(rev: MessageRevision): Promise<void> {
    this.state.revisions.unshift(rev);
    if (this.state.revisions.length > 500) this.state.revisions.length = 500;
    this.scheduleFlush();
  }

  async listRevisions(messageId?: string, limit = 100): Promise<MessageRevision[]> {
    let list = this.state.revisions;
    if (messageId) list = list.filter((r) => r.messageId === messageId);
    return list.slice(0, limit);
  }

  async saveMedia(media: MediaRecord): Promise<void> {
    this.state.media.unshift(media);
    this.scheduleFlush();
  }

  async listMedia(kind?: string, limit = 100): Promise<MediaRecord[]> {
    let list = this.state.media;
    if (kind && kind !== 'all') list = list.filter((m) => m.kind === kind);
    return list.slice(0, limit);
  }

  async saveTranscript(tr: TranscriptRecord): Promise<void> {
    this.state.transcripts.unshift(tr);
    this.scheduleFlush();
  }

  async listTranscripts(limit = 100): Promise<TranscriptRecord[]> {
    return this.state.transcripts.slice(0, limit);
  }

  async saveSummary(summary: SummaryRecord): Promise<void> {
    this.state.summaries.unshift(summary);
    this.scheduleFlush();
  }

  async listSummaries(limit = 50): Promise<SummaryRecord[]> {
    return this.state.summaries.slice(0, limit);
  }

  async saveTask(task: TaskRecord): Promise<void> {
    this.state.tasks[task.id] = { ...task };
    this.scheduleFlush();
  }

  async updateTask(id: string, patch: Partial<TaskRecord>): Promise<TaskRecord | null> {
    const existing = this.state.tasks[id];
    if (!existing) return null;
    const merged: TaskRecord = { ...existing, ...patch, updatedAt: Date.now() };
    this.state.tasks[id] = merged;
    this.scheduleFlush();
    return { ...merged };
  }

  async deleteTask(id: string): Promise<boolean> {
    if (!this.state.tasks[id]) return false;
    delete this.state.tasks[id];
    this.scheduleFlush();
    return true;
  }

  async listTasks(status: 'open' | 'done' | 'all' = 'all', limit = 100): Promise<TaskRecord[]> {
    let list = Object.values(this.state.tasks);
    if (status !== 'all') list = list.filter((t) => t.status === status);
    return list.sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
  }

  async saveReminder(reminder: ScheduledMessageRecord): Promise<void> {
    this.state.reminders[reminder.id] = { ...reminder };
    this.scheduleFlush();
  }

  async getReminder(id: string): Promise<ScheduledMessageRecord | null> {
    return this.state.reminders[id] ? { ...this.state.reminders[id] } : null;
  }

  async updateReminder(
    id: string,
    patch: Partial<ScheduledMessageRecord>
  ): Promise<ScheduledMessageRecord | null> {
    const existing = this.state.reminders[id];
    if (!existing) return null;
    const merged: ScheduledMessageRecord = { ...existing, ...patch, updatedAt: Date.now() };
    this.state.reminders[id] = merged;
    this.scheduleFlush();
    return { ...merged };
  }

  async deleteReminder(id: string): Promise<boolean> {
    if (!this.state.reminders[id]) return false;
    delete this.state.reminders[id];
    this.scheduleFlush();
    return true;
  }

  async listReminders(status = 'all', limit = 100): Promise<ScheduledMessageRecord[]> {
    let list = Object.values(this.state.reminders);
    if (status && status !== 'all') list = list.filter((r) => r.status === status);
    return list.sort((a, b) => a.scheduledFor - b.scheduledFor).slice(0, limit);
  }

  async getDueReminders(now: number): Promise<ScheduledMessageRecord[]> {
    return Object.values(this.state.reminders)
      .filter((r) => r.status === 'pending' && r.scheduledFor <= now)
      .sort((a, b) => a.scheduledFor - b.scheduledFor);
  }

  async saveRule(rule: RuleRecord): Promise<void> {
    this.state.rules[rule.id] = { ...rule };
    this.scheduleFlush();
  }

  async updateRule(id: string, patch: Partial<RuleRecord>): Promise<RuleRecord | null> {
    const existing = this.state.rules[id];
    if (!existing) return null;
    const merged: RuleRecord = { ...existing, ...patch, updatedAt: Date.now() };
    this.state.rules[id] = merged;
    this.scheduleFlush();
    return { ...merged };
  }

  async deleteRule(id: string): Promise<boolean> {
    if (!this.state.rules[id]) return false;
    delete this.state.rules[id];
    this.scheduleFlush();
    return true;
  }

  async listRules(): Promise<RuleRecord[]> {
    return Object.values(this.state.rules).sort((a, b) => a.createdAt - b.createdAt);
  }

  async saveAlert(alert: AlertRecord): Promise<void> {
    this.state.alerts[alert.id] = { ...alert };
    this.scheduleFlush();
  }

  async updateAlert(id: string, patch: Partial<AlertRecord>): Promise<AlertRecord | null> {
    const existing = this.state.alerts[id];
    if (!existing) return null;
    const merged: AlertRecord = { ...existing, ...patch };
    this.state.alerts[id] = merged;
    this.scheduleFlush();
    return { ...merged };
  }

  async listAlerts(onlyUnread = false, limit = 100): Promise<AlertRecord[]> {
    let list = Object.values(this.state.alerts);
    if (onlyUnread) list = list.filter((a) => !a.acknowledged);
    return list.sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
  }

  async addLog(entry: AgentLogEntry): Promise<void> {
    this.state.logs.unshift(entry);
    if (this.state.logs.length > 300) this.state.logs.length = 300;
    this.scheduleFlush();
  }

  async listLogs(limit = 100): Promise<AgentLogEntry[]> {
    return this.state.logs.slice(0, limit);
  }
}
