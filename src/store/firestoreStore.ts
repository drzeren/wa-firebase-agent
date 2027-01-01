import type { Firestore } from 'firebase-admin/firestore';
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
import { safeDocId } from '../utils/id.js';
import {
  createDefaultSettings,
  createStarterRules,
  type DataStore,
  type MessageQuery,
} from './dataStore.js';

export class FirestoreStore implements DataStore {
  readonly mode = 'firestore' as const;
  private prefix: string;

  constructor(
    private db: Firestore,
    private config: AppConfig
  ) {
    this.prefix = config.firestorePrefix;
  }

  private col(name: string) {
    return this.db.collection(`${this.prefix}_${name}`);
  }

  async init(): Promise<void> {
    const settingsRef = this.col('config').doc('settings');
    const snap = await settingsRef.get();
    if (!snap.exists) {
      await settingsRef.set(createDefaultSettings(this.config));
    }

    const rulesSnap = await this.col('rules').limit(1).get();
    if (rulesSnap.empty) {
      const batch = this.db.batch();
      for (const rule of createStarterRules()) {
        batch.set(this.col('rules').doc(rule.id), rule);
      }
      await batch.commit();
    }
  }

  async getSettings(): Promise<AgentSettings> {
    const snap = await this.col('config').doc('settings').get();
    if (!snap.exists) {
      const defaults = createDefaultSettings(this.config);
      await this.col('config').doc('settings').set(defaults);
      return defaults;
    }
    return { ...createDefaultSettings(this.config), ...(snap.data() as Partial<AgentSettings>) };
  }

  async updateSettings(patch: Partial<AgentSettings>): Promise<AgentSettings> {
    const current = await this.getSettings();
    const updated: AgentSettings = {
      ...current,
      ...patch,
      updatedAt: Date.now(),
    };
    await this.col('config').doc('settings').set(updated);
    return updated;
  }

  async getConnectionState(): Promise<AgentConnectionState> {
    const snap = await this.col('state').doc('connection').get();
    if (snap.exists) return snap.data() as AgentConnectionState;
    return {
      status: 'disconnected',
      storeMode: 'firestore',
      authStoreMode: 'firestore',
      storageMode: this.config.firebaseStorageBucket ? 'firebase' : 'local',
      geminiConfigured: Boolean(this.config.geminiApiKey),
      firebaseConfigured: true,
      demoMode: false,
      updatedAt: Date.now(),
    };
  }

  async saveConnectionState(state: AgentConnectionState): Promise<void> {
    await this.col('state').doc('connection').set(state);
  }

  async getStats(): Promise<DashboardStats> {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    const [chatsSnap, msgsSnap, mediaSnap, trSnap, sumSnap, taskSnap, remSnap, alertSnap, ruleSnap] =
      await Promise.all([
        this.col('chats').get(),
        this.col('messages').select('timestamp', 'isDeleted', 'isEdited').get(),
        this.col('media').count().get(),
        this.col('transcripts').count().get(),
        this.col('summaries').count().get(),
        this.col('tasks').where('status', '==', 'open').count().get(),
        this.col('reminders').where('status', '==', 'pending').count().get(),
        this.col('alerts').where('acknowledged', '==', false).count().get(),
        this.col('rules').where('enabled', '==', true).count().get(),
      ]);

    let totalGroups = 0;
    for (const d of chatsSnap.docs) {
      if (d.data().isGroup) totalGroups++;
    }

    let todayMessages = 0;
    let deletedMessages = 0;
    let editedMessages = 0;
    for (const d of msgsSnap.docs) {
      const m = d.data();
      if ((m.timestamp || 0) >= startOfDay.getTime()) todayMessages++;
      if (m.isDeleted) deletedMessages++;
      if (m.isEdited) editedMessages++;
    }

    return {
      totalChats: chatsSnap.size,
      totalGroups,
      totalMessages: msgsSnap.size,
      todayMessages,
      deletedMessages,
      editedMessages,
      totalMedia: mediaSnap.data().count,
      totalTranscripts: trSnap.data().count,
      totalSummaries: sumSnap.data().count,
      openTasks: taskSnap.data().count,
      pendingReminders: remSnap.data().count,
      unreadAlerts: alertSnap.data().count,
      activeRules: ruleSnap.data().count,
    };
  }

  async upsertChat(chat: ChatRecord): Promise<void> {
    await this.col('chats').doc(safeDocId(chat.jid)).set(chat, { merge: true });
  }

  async getChat(jid: string): Promise<ChatRecord | null> {
    const snap = await this.col('chats').doc(safeDocId(jid)).get();
    return snap.exists ? (snap.data() as ChatRecord) : null;
  }

  async listChats(limit = 100): Promise<ChatRecord[]> {
    const snap = await this.col('chats').orderBy('lastMessageAt', 'desc').limit(limit).get();
    return snap.docs.map((d) => d.data() as ChatRecord);
  }

  async saveMessage(msg: MessageRecord): Promise<void> {
    await this.col('messages').doc(safeDocId(msg.id)).set(msg, { merge: true });
  }

  async updateMessage(id: string, patch: Partial<MessageRecord>): Promise<MessageRecord | null> {
    const ref = this.col('messages').doc(safeDocId(id));
    const snap = await ref.get();
    if (!snap.exists) return null;
    const merged = { ...(snap.data() as MessageRecord), ...patch };
    await ref.set(merged);
    return merged;
  }

  async getMessage(id: string): Promise<MessageRecord | null> {
    const snap = await this.col('messages').doc(safeDocId(id)).get();
    return snap.exists ? (snap.data() as MessageRecord) : null;
  }

  async listMessages(query: MessageQuery = {}): Promise<MessageRecord[]> {
    const limit = query.limit ?? 100;
    // Fetch a reasonable window ordered by timestamp and filter client-side to avoid missing composite index errors
    const fetchLimit = query.search || query.onlyDeleted || query.onlyEdited || query.kind ? Math.max(limit * 4, 300) : limit;

    let ref = this.col('messages').orderBy('timestamp', 'desc');
    if (query.chatJid) {
      ref = this.col('messages').where('chatJid', '==', query.chatJid).orderBy('timestamp', 'desc');
    }

    const snap = await ref.limit(fetchLimit).get();
    let list = snap.docs.map((d) => d.data() as MessageRecord);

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

    return list.slice(0, limit);
  }

  async saveRevision(rev: MessageRevision): Promise<void> {
    await this.col('message_revisions').doc(rev.id).set(rev);
  }

  async listRevisions(messageId?: string, limit = 100): Promise<MessageRevision[]> {
    let q = this.col('message_revisions').orderBy('changedAt', 'desc');
    if (messageId) {
      q = this.col('message_revisions').where('messageId', '==', messageId).orderBy('changedAt', 'desc');
    }
    const snap = await q.limit(limit).get();
    return snap.docs.map((d) => d.data() as MessageRevision);
  }

  async saveMedia(media: MediaRecord): Promise<void> {
    await this.col('media').doc(media.id).set(media);
  }

  async listMedia(kind?: string, limit = 100): Promise<MediaRecord[]> {
    const snap = await this.col('media').orderBy('createdAt', 'desc').limit(limit * 2).get();
    let list = snap.docs.map((d) => d.data() as MediaRecord);
    if (kind && kind !== 'all') list = list.filter((m) => m.kind === kind);
    return list.slice(0, limit);
  }

  async saveTranscript(tr: TranscriptRecord): Promise<void> {
    await this.col('transcripts').doc(tr.id).set(tr);
  }

  async listTranscripts(limit = 100): Promise<TranscriptRecord[]> {
    const snap = await this.col('transcripts').orderBy('createdAt', 'desc').limit(limit).get();
    return snap.docs.map((d) => d.data() as TranscriptRecord);
  }

  async saveSummary(summary: SummaryRecord): Promise<void> {
    await this.col('summaries').doc(summary.id).set(summary);
  }

  async listSummaries(limit = 50): Promise<SummaryRecord[]> {
    const snap = await this.col('summaries').orderBy('createdAt', 'desc').limit(limit).get();
    return snap.docs.map((d) => d.data() as SummaryRecord);
  }

  async saveTask(task: TaskRecord): Promise<void> {
    await this.col('tasks').doc(task.id).set(task);
  }

  async updateTask(id: string, patch: Partial<TaskRecord>): Promise<TaskRecord | null> {
    const ref = this.col('tasks').doc(id);
    const snap = await ref.get();
    if (!snap.exists) return null;
    const merged: TaskRecord = { ...(snap.data() as TaskRecord), ...patch, updatedAt: Date.now() };
    await ref.set(merged);
    return merged;
  }

  async deleteTask(id: string): Promise<boolean> {
    const ref = this.col('tasks').doc(id);
    const snap = await ref.get();
    if (!snap.exists) return false;
    await ref.delete();
    return true;
  }

  async listTasks(status: 'open' | 'done' | 'all' = 'all', limit = 100): Promise<TaskRecord[]> {
    const snap = await this.col('tasks').orderBy('createdAt', 'desc').limit(limit * 2).get();
    let list = snap.docs.map((d) => d.data() as TaskRecord);
    if (status !== 'all') list = list.filter((t) => t.status === status);
    return list.slice(0, limit);
  }

  async saveReminder(reminder: ScheduledMessageRecord): Promise<void> {
    await this.col('reminders').doc(reminder.id).set(reminder);
  }

  async getReminder(id: string): Promise<ScheduledMessageRecord | null> {
    const snap = await this.col('reminders').doc(id).get();
    return snap.exists ? (snap.data() as ScheduledMessageRecord) : null;
  }

  async updateReminder(
    id: string,
    patch: Partial<ScheduledMessageRecord>
  ): Promise<ScheduledMessageRecord | null> {
    const ref = this.col('reminders').doc(id);
    const snap = await ref.get();
    if (!snap.exists) return null;
    const merged: ScheduledMessageRecord = {
      ...(snap.data() as ScheduledMessageRecord),
      ...patch,
      updatedAt: Date.now(),
    };
    await ref.set(merged);
    return merged;
  }

  async deleteReminder(id: string): Promise<boolean> {
    const ref = this.col('reminders').doc(id);
    const snap = await ref.get();
    if (!snap.exists) return false;
    await ref.delete();
    return true;
  }

  async listReminders(status = 'all', limit = 100): Promise<ScheduledMessageRecord[]> {
    const snap = await this.col('reminders').orderBy('scheduledFor', 'asc').limit(limit * 2).get();
    let list = snap.docs.map((d) => d.data() as ScheduledMessageRecord);
    if (status && status !== 'all') list = list.filter((r) => r.status === status);
    return list.slice(0, limit);
  }

  async getDueReminders(now: number): Promise<ScheduledMessageRecord[]> {
    const snap = await this.col('reminders')
      .where('status', '==', 'pending')
      .where('scheduledFor', '<=', now)
      .get();
    return snap.docs
      .map((d) => d.data() as ScheduledMessageRecord)
      .sort((a, b) => a.scheduledFor - b.scheduledFor);
  }

  async saveRule(rule: RuleRecord): Promise<void> {
    await this.col('rules').doc(rule.id).set(rule);
  }

  async updateRule(id: string, patch: Partial<RuleRecord>): Promise<RuleRecord | null> {
    const ref = this.col('rules').doc(id);
    const snap = await ref.get();
    if (!snap.exists) return null;
    const merged: RuleRecord = { ...(snap.data() as RuleRecord), ...patch, updatedAt: Date.now() };
    await ref.set(merged);
    return merged;
  }

  async deleteRule(id: string): Promise<boolean> {
    const ref = this.col('rules').doc(id);
    const snap = await ref.get();
    if (!snap.exists) return false;
    await ref.delete();
    return true;
  }

  async listRules(): Promise<RuleRecord[]> {
    const snap = await this.col('rules').orderBy('createdAt', 'asc').get();
    return snap.docs.map((d) => d.data() as RuleRecord);
  }

  async saveAlert(alert: AlertRecord): Promise<void> {
    await this.col('alerts').doc(alert.id).set(alert);
  }

  async updateAlert(id: string, patch: Partial<AlertRecord>): Promise<AlertRecord | null> {
    const ref = this.col('alerts').doc(id);
    const snap = await ref.get();
    if (!snap.exists) return null;
    const merged: AlertRecord = { ...(snap.data() as AlertRecord), ...patch };
    await ref.set(merged);
    return merged;
  }

  async listAlerts(onlyUnread = false, limit = 100): Promise<AlertRecord[]> {
    const snap = await this.col('alerts').orderBy('createdAt', 'desc').limit(limit * 2).get();
    let list = snap.docs.map((d) => d.data() as AlertRecord);
    if (onlyUnread) list = list.filter((a) => !a.acknowledged);
    return list.slice(0, limit);
  }

  async addLog(entry: AgentLogEntry): Promise<void> {
    await this.col('logs').doc(entry.id).set(entry);
  }

  async listLogs(limit = 100): Promise<AgentLogEntry[]> {
    const snap = await this.col('logs').orderBy('createdAt', 'desc').limit(limit).get();
    return snap.docs.map((d) => d.data() as AgentLogEntry);
  }
}
