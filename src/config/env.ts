import dotenv from 'dotenv';
import path from 'node:path';
import type { FilterMode, ReplyMode } from '../types/models.js';

dotenv.config();

function parseCsv(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'evet', 'on'].includes(value.toLowerCase());
}

function parseNumber(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function parseReplyMode(value: string | undefined): ReplyMode {
  if (value === 'draft' || value === 'auto' || value === 'read_only') return value;
  return 'read_only';
}

function parseFilterMode(value: string | undefined): FilterMode {
  if (value === 'whitelist' || value === 'blacklist' || value === 'all') return value;
  return 'all';
}

export interface AppConfig {
  demoMode: boolean;
  storeMode: 'auto' | 'firestore' | 'local';
  authStoreMode: 'auto' | 'firestore' | 'file' | 'both';
  logLevel: string;
  timezone: string;
  port: number;
  dashboardToken: string;
  corsOrigin: string;
  firebaseServiceAccountPath: string;
  firebaseServiceAccountJson: string;
  firebaseProjectId: string;
  firebaseStorageBucket: string;
  firestorePrefix: string;
  geminiApiKey: string;
  geminiModel: string;
  geminiFastModel: string;
  geminiMaxRpm: number;
  replyMode: ReplyMode;
  archiveFilterMode: FilterMode;
  archiveWhitelist: string[];
  archiveBlacklist: string[];
  aiFilterMode: FilterMode;
  aiWhitelist: string[];
  aiBlacklist: string[];
  dailySummaryCron: string;
  autoTranscribeVoice: boolean;
  autoAnalyzeMedia: boolean;
  archiveMedia: boolean;
  maxMediaBytes: number;
  quietHours: string;
  autoReplyCooldownSec: number;
  notifySelfChat: boolean;
  telegramBotToken: string;
  telegramChatId: string;
  webhookUrl: string;
  webhookSecret: string;
  authDir: string;
  dataDir: string;
  mediaDir: string;
}

export function loadConfig(): AppConfig {
  const dataDir = path.resolve(process.env.DATA_DIR || './data');
  const authDir = path.resolve(process.env.AUTH_DIR || './auth');

  return {
    demoMode: parseBool(process.env.DEMO_MODE, false),
    storeMode: (process.env.STORE_MODE as AppConfig['storeMode']) || 'auto',
    authStoreMode: (process.env.AUTH_STORE as AppConfig['authStoreMode']) || 'auto',
    logLevel: process.env.LOG_LEVEL || 'info',
    timezone: process.env.TIMEZONE || 'Europe/Istanbul',
    port: parseNumber(process.env.PORT, 3000),
    dashboardToken: process.env.DASHBOARD_TOKEN || '',
    corsOrigin: process.env.CORS_ORIGIN || '*',
    firebaseServiceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT_PATH || './service-account.json',
    firebaseServiceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '',
    firebaseProjectId: process.env.FIREBASE_PROJECT_ID || '',
    firebaseStorageBucket: process.env.FIREBASE_STORAGE_BUCKET || '',
    firestorePrefix: (process.env.FIRESTORE_PREFIX || 'wa_agent').replace(/[^a-zA-Z0-9_]/g, '_'),
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    geminiModel: process.env.GEMINI_MODEL || 'gemini-4-hydrogen',
    geminiFastModel: process.env.GEMINI_FAST_MODEL || 'gemini-3.5-flash-lite',
    geminiMaxRpm: parseNumber(process.env.GEMINI_MAX_RPM, 10),
    replyMode: parseReplyMode(process.env.REPLY_MODE),
    archiveFilterMode: parseFilterMode(process.env.ARCHIVE_FILTER_MODE),
    archiveWhitelist: parseCsv(process.env.ARCHIVE_WHITELIST),
    archiveBlacklist: parseCsv(process.env.ARCHIVE_BLACKLIST),
    aiFilterMode: parseFilterMode(process.env.AI_FILTER_MODE),
    aiWhitelist: parseCsv(process.env.AI_WHITELIST),
    aiBlacklist: parseCsv(process.env.AI_BLACKLIST),
    dailySummaryCron: process.env.DAILY_SUMMARY_CRON || '0 21 * * *',
    autoTranscribeVoice: parseBool(process.env.AUTO_TRANSCRIBE_VOICE, true),
    autoAnalyzeMedia: parseBool(process.env.AUTO_ANALYZE_MEDIA, false),
    archiveMedia: parseBool(process.env.ARCHIVE_MEDIA, true),
    maxMediaBytes: parseNumber(process.env.MAX_MEDIA_MB, 15) * 1024 * 1024,
    quietHours: process.env.QUIET_HOURS || '23:00-08:00',
    autoReplyCooldownSec: parseNumber(process.env.AUTO_REPLY_COOLDOWN_SEC, 120),
    notifySelfChat: parseBool(process.env.NOTIFY_SELF_CHAT, true),
    telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || '',
    telegramChatId: process.env.TELEGRAM_CHAT_ID || '',
    webhookUrl: process.env.WEBHOOK_URL || '',
    webhookSecret: process.env.WEBHOOK_SECRET || '',
    authDir,
    dataDir,
    mediaDir: path.join(dataDir, 'media'),
  };
}
