import cors from 'cors';
import express, { type Request, type Response, type NextFunction } from 'express';
import path from 'node:path';
import { z } from 'zod';
import type { AppConfig } from '../config/env.js';
import type { MediaStorageService } from '../firebase/storage.js';
import type { AgentEngine } from '../services/agentEngine.js';
import type { GeminiService } from '../services/geminiService.js';
import type { ReminderService } from '../services/reminderService.js';
import type { DataStore } from '../store/dataStore.js';
import type { RuleRecord, TaskRecord } from '../types/models.js';
import type { RealtimeBus } from '../utils/events.js';
import { makeId } from '../utils/id.js';
import type { Logger } from '../utils/logger.js';

export interface ApiDeps {
  config: AppConfig;
  store: DataStore;
  storage: MediaStorageService;
  gemini: GeminiService;
  reminders: ReminderService;
  engine: AgentEngine;
  bus: RealtimeBus;
  logger: Logger;
  sendDirectMessage?: (jid: string, text: string) => Promise<void>;
}

const createTaskSchema = z.object({
  title: z.string().min(1).max(240),
  notes: z.string().max(1000).optional(),
  dueDate: z.string().max(64).optional(),
  priority: z.enum(['low', 'medium', 'high']).optional(),
});

const createReminderSchema = z.object({
  recipientJid: z.string().min(3),
  recipientName: z.string().max(120).optional(),
  message: z.string().min(1).max(2000),
  scheduledFor: z.union([z.number(), z.string()]),
  recurrence: z.enum(['none', 'daily', 'weekly']).optional(),
  sourceTaskId: z.string().optional(),
});

const createRuleSchema = z.object({
  name: z.string().min(1).max(120),
  enabled: z.boolean().optional(),
  matchType: z.enum(['contains', 'regex', 'sender', 'exact']),
  pattern: z.string().min(1).max(300),
  chatFilter: z.string().max(120).optional(),
  severity: z.enum(['low', 'medium', 'high', 'urgent']),
  notifySelfChat: z.boolean().optional(),
  notifyTelegram: z.boolean().optional(),
  notifyWebhook: z.boolean().optional(),
  createTask: z.boolean().optional(),
});

function routeParam(val: string | string[] | undefined): string {
  return Array.isArray(val) ? val[0] || '' : val || '';
}

export function createApiApp(deps: ApiDeps) {
  const { config, store, storage, gemini, reminders, engine, bus, logger } = deps;
  const app = express();

  const corsOrigin = config.corsOrigin === '*' ? true : config.corsOrigin.split(',').map((s) => s.trim());
  app.use(cors({ origin: corsOrigin }));
  app.use(express.json({ limit: '2mb' }));

  const publicDir = path.resolve(process.cwd(), 'public');
  app.use(express.static(publicDir));

  // Public health check
  app.get('/api/health', async (_req, res) => {
    const state = await store.getConnectionState();
    res.json({ ok: true, status: state.status, storeMode: store.mode, demoMode: config.demoMode, timestamp: Date.now() });
  });

  // Optional token auth for all /api/* routes when DASHBOARD_TOKEN is set
  const requireAuth = (req: Request, res: Response, next: NextFunction) => {
    if (!config.dashboardToken) return next();
    const authHeader = req.headers.authorization || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const queryToken = typeof req.query.token === 'string' ? req.query.token : '';
    if (bearer === config.dashboardToken || queryToken === config.dashboardToken) {
      return next();
    }
    res.status(401).json({ error: 'Yetkisiz erişim. Geçerli DASHBOARD_TOKEN gerekli.' });
  };

  app.use('/api', requireAuth);

  // Realtime SSE stream
  app.get('/api/stream', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(`data: ${JSON.stringify({ type: 'ping', timestamp: Date.now() })}\n\n`);

    const unsubscribe = bus.subscribe((event) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    });
    const heartbeat = setInterval(() => {
      res.write(`: heartbeat ${Date.now()}\n\n`);
    }, 25_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  app.get('/api/status', async (_req, res) => {
    const [state, stats, settings] = await Promise.all([
      store.getConnectionState(),
      store.getStats(),
      store.getSettings(),
    ]);
    res.json({ state, stats, settings });
  });

  app.get('/api/chats', async (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 100, 300);
    res.json(await store.listChats(limit));
  });

  app.get('/api/messages', async (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 100, 500);
    const messages = await store.listMessages({
      chatJid: typeof req.query.chatJid === 'string' && req.query.chatJid ? req.query.chatJid : undefined,
      search: typeof req.query.search === 'string' && req.query.search ? req.query.search : undefined,
      onlyDeleted: req.query.onlyDeleted === 'true',
      onlyEdited: req.query.onlyEdited === 'true',
      kind: typeof req.query.kind === 'string' ? req.query.kind : undefined,
      limit,
    });
    res.json(messages);
  });

  app.get('/api/messages/:id/revisions', async (req, res) => {
    const revs = await store.listRevisions(routeParam(req.params.id), 50);
    res.json(revs);
  });

  app.get('/api/transcripts', async (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 100, 300);
    res.json(await store.listTranscripts(limit));
  });

  app.get('/api/media', async (req, res) => {
    const kind = typeof req.query.kind === 'string' ? req.query.kind : undefined;
    const limit = Math.min(Number(req.query.limit) || 100, 300);
    res.json(await store.listMedia(kind, limit));
  });

  app.get('/api/media-file/:relPath', async (req, res) => {
    const filePath = await storage.resolveLocalFile(routeParam(req.params.relPath));
    if (!filePath) return res.status(404).json({ error: 'Dosya bulunamadı' });
    res.sendFile(filePath);
  });

  app.get('/api/summaries', async (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 30, 100);
    res.json(await store.listSummaries(limit));
  });

  app.post('/api/summarize', async (req, res) => {
    try {
      const hours = Math.min(Math.max(Number(req.body?.hours) || 24, 1), 168);
      const scope =
        req.body?.scope === 'group' || req.body?.scope === 'chat' ? req.body.scope : 'all';
      const summary = await engine.generateAndSaveSummary({
        hours,
        scope,
        chatJid: typeof req.body?.chatJid === 'string' ? req.body.chatJid : undefined,
        deliver: Boolean(req.body?.deliver),
      });
      res.status(201).json(summary);
    } catch (err) {
      logger.error({ err }, 'Özet oluşturma hatası');
      res.status(500).json({ error: err instanceof Error ? err.message : 'Özet oluşturulamadı' });
    }
  });

  app.post('/api/ask', async (req, res) => {
    const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
    if (!question) return res.status(400).json({ error: 'Soru metni gerekli' });
    try {
      const chatJid = typeof req.body?.chatJid === 'string' && req.body.chatJid ? req.body.chatJid : undefined;
      const messages = await store.listMessages({ chatJid, limit: 100 });
      const settings = await store.getSettings();
      const answer = await gemini.answerQuestion(question, messages, settings.geminiModel);
      res.json({ question, answer, messageCount: messages.length });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Yanıt üretilemedi' });
    }
  });

  // Tasks
  app.get('/api/tasks', async (req, res) => {
    const status = req.query.status === 'open' || req.query.status === 'done' ? req.query.status : 'all';
    res.json(await store.listTasks(status, 150));
  });

  app.post('/api/tasks', async (req, res) => {
    const parsed = createTaskSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    const now = Date.now();
    const task: TaskRecord = {
      id: makeId('task'),
      title: parsed.data.title,
      notes: parsed.data.notes,
      dueDate: parsed.data.dueDate,
      priority: parsed.data.priority || 'medium',
      status: 'open',
      createdBy: 'user',
      createdAt: now,
      updatedAt: now,
    };
    await store.saveTask(task);
    bus.publish('task', task);
    res.status(201).json(task);
  });

  app.patch('/api/tasks/:id', async (req, res) => {
    const updated = await store.updateTask(routeParam(req.params.id), req.body);
    if (!updated) return res.status(404).json({ error: 'Görev bulunamadı' });
    bus.publish('task', updated);
    res.json(updated);
  });

  app.delete('/api/tasks/:id', async (req, res) => {
    const ok = await store.deleteTask(routeParam(req.params.id));
    if (!ok) return res.status(404).json({ error: 'Görev bulunamadı' });
    res.json({ ok: true });
  });

  // Scheduled Reminders
  app.get('/api/reminders', async (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : 'all';
    res.json(await store.listReminders(status, 150));
  });

  app.post('/api/reminders', async (req, res) => {
    const parsed = createReminderSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

    const scheduledFor =
      typeof parsed.data.scheduledFor === 'number'
        ? parsed.data.scheduledFor
        : Date.parse(parsed.data.scheduledFor);
    if (!Number.isFinite(scheduledFor) || Number.isNaN(scheduledFor)) {
      return res.status(400).json({ error: 'Geçersiz tarih/saat değeri' });
    }

    try {
      const reminder = await reminders.createReminder({
        recipientJid: parsed.data.recipientJid,
        recipientName: parsed.data.recipientName,
        message: parsed.data.message,
        scheduledFor,
        recurrence: parsed.data.recurrence,
        sourceTaskId: parsed.data.sourceTaskId,
        createdBy: 'user',
      });
      res.status(201).json(reminder);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Hatırlatma oluşturulamadı' });
    }
  });

  app.patch('/api/reminders/:id', async (req, res) => {
    const patch = { ...req.body };
    if (typeof patch.scheduledFor === 'string') {
      const ts = Date.parse(patch.scheduledFor);
      if (!Number.isNaN(ts)) patch.scheduledFor = ts;
    }
    const updated = await store.updateReminder(routeParam(req.params.id), patch);
    if (!updated) return res.status(404).json({ error: 'Hatırlatma bulunamadı' });
    bus.publish('reminder', updated);
    res.json(updated);
  });

  app.post('/api/reminders/:id/send-now', async (req, res) => {
    const updated = await reminders.sendNow(routeParam(req.params.id));
    if (!updated) return res.status(404).json({ error: 'Hatırlatma bulunamadı' });
    res.json(updated);
  });

  app.delete('/api/reminders/:id', async (req, res) => {
    const ok = await store.deleteReminder(routeParam(req.params.id));
    if (!ok) return res.status(404).json({ error: 'Hatırlatma bulunamadı' });
    res.json({ ok: true });
  });

  // Rules & Alerts
  app.get('/api/rules', async (_req, res) => {
    res.json(await store.listRules());
  });

  app.post('/api/rules', async (req, res) => {
    const parsed = createRuleSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    const now = Date.now();
    const rule: RuleRecord = {
      id: makeId('rule'),
      name: parsed.data.name,
      enabled: parsed.data.enabled ?? true,
      matchType: parsed.data.matchType,
      pattern: parsed.data.pattern,
      chatFilter: parsed.data.chatFilter,
      severity: parsed.data.severity,
      notifySelfChat: parsed.data.notifySelfChat ?? true,
      notifyTelegram: parsed.data.notifyTelegram ?? false,
      notifyWebhook: parsed.data.notifyWebhook ?? false,
      createTask: parsed.data.createTask ?? false,
      hitCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    await store.saveRule(rule);
    bus.publish('rule', rule);
    res.status(201).json(rule);
  });

  app.patch('/api/rules/:id', async (req, res) => {
    const updated = await store.updateRule(routeParam(req.params.id), req.body);
    if (!updated) return res.status(404).json({ error: 'Kural bulunamadı' });
    bus.publish('rule', updated);
    res.json(updated);
  });

  app.delete('/api/rules/:id', async (req, res) => {
    const ok = await store.deleteRule(routeParam(req.params.id));
    if (!ok) return res.status(404).json({ error: 'Kural bulunamadı' });
    res.json({ ok: true });
  });

  app.get('/api/alerts', async (req, res) => {
    const onlyUnread = req.query.onlyUnread === 'true';
    res.json(await store.listAlerts(onlyUnread, 100));
  });

  app.patch('/api/alerts/:id', async (req, res) => {
    const updated = await store.updateAlert(routeParam(req.params.id), {
      acknowledged: Boolean(req.body?.acknowledged ?? true),
    });
    if (!updated) return res.status(404).json({ error: 'Uyarı bulunamadı' });
    bus.publish('alert', updated);
    res.json(updated);
  });

  // Settings & Logs
  app.get('/api/settings', async (_req, res) => {
    res.json(await store.getSettings());
  });

  app.patch('/api/settings', async (req, res) => {
    const prev = await store.getSettings();
    const updated = await store.updateSettings(req.body);
    if (updated.dailySummaryCron !== prev.dailySummaryCron) {
      engine.startScheduler(updated.dailySummaryCron);
    }
    bus.publish('settings', updated);
    res.json(updated);
  });

  app.get('/api/logs', async (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 100, 300);
    res.json(await store.listLogs(limit));
  });

  // SPA fallback for Hosting/Dashboard routes
  app.use((req, res) => {
    if (req.path.startsWith('/api/')) {
      res.status(404).json({ error: 'API uç noktası bulunamadı' });
      return;
    }
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  return app;
}
