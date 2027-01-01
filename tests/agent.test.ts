import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadConfig } from '../src/config/env.js';
import { MediaStorageService } from '../src/firebase/storage.js';
import { AgentEngine } from '../src/services/agentEngine.js';
import { handleSelfCommand } from '../src/services/commandHandler.js';
import { GeminiService } from '../src/services/geminiService.js';
import { NotificationService } from '../src/services/notificationService.js';
import { ReminderService } from '../src/services/reminderService.js';
import { matchRules } from '../src/services/ruleEngine.js';
import { createDefaultSettings, createStarterRules } from '../src/store/dataStore.js';
import { LocalJsonStore } from '../src/store/localStore.js';
import type { MessageRecord } from '../src/types/models.js';
import { RealtimeBus } from '../src/utils/events.js';
import { normalizeJid } from '../src/utils/id.js';
import { createLogger } from '../src/utils/logger.js';
import { isWithinQuietHours, shouldArchiveChat, shouldSendToAi } from '../src/utils/privacyFilter.js';
import { extractRuleBasedTask, parseReminderCommand, parseTurkishTimeSpec } from '../src/utils/turkishParser.js';

function createTestEnv() {
  const config = loadConfig();
  config.demoMode = false;
  config.geminiApiKey = '';
  const logger = createLogger('silent');
  const bus = new RealtimeBus();
  const store = new LocalJsonStore(config, false);
  const storage = new MediaStorageService(config, { configured: false, storageConfigured: false }, logger);
  const gemini = new GeminiService(config, logger);
  const notifications = new NotificationService(config, logger);
  const reminders = new ReminderService(store, notifications, bus, logger, false);
  const engine = new AgentEngine(config, store, storage, gemini, notifications, reminders, bus, logger);
  return { config, logger, bus, store, gemini, notifications, reminders, engine };
}

describe('JID ve Gizlilik Filtreleri', () => {
  it('Türkiye telefon numaralarını WhatsApp JID formatına normalize eder', () => {
    assert.equal(normalizeJid('0555 111 22 33'), '905551112233@s.whatsapp.net');
    assert.equal(normalizeJid('5551112233'), '905551112233@s.whatsapp.net');
    assert.equal(normalizeJid('905551112233'), '905551112233@s.whatsapp.net');
    assert.equal(normalizeJid('1203630001@g.us'), '1203630001@g.us');
  });

  it('whitelist ve blacklist filtrelerini doğru uygular', () => {
    const config = loadConfig();
    const settings = createDefaultSettings(config);

    settings.archiveFilterMode = 'blacklist';
    settings.archiveBlacklist = ['905559990000'];
    assert.equal(shouldArchiveChat(settings, '905559990000@s.whatsapp.net'), false);
    assert.equal(shouldArchiveChat(settings, '905551112233@s.whatsapp.net'), true);

    settings.aiFilterMode = 'whitelist';
    settings.aiWhitelist = ['1203630421889900@g.us'];
    assert.equal(shouldSendToAi(settings, '1203630421889900@g.us'), true);
    assert.equal(shouldSendToAi(settings, '905551112233@s.whatsapp.net'), false);
  });

  it('gece yarısını aşan sessiz saatleri hesaplar', () => {
    const lateNight = new Date('2027-01-01T20:30:00Z'); // 23:30 Europe/Istanbul
    const afternoon = new Date('2027-01-01T11:00:00Z'); // 14:00 Europe/Istanbul
    assert.equal(isWithinQuietHours('23:00-08:00', lateNight, 'Europe/Istanbul'), true);
    assert.equal(isWithinQuietHours('23:00-08:00', afternoon, 'Europe/Istanbul'), false);
  });
});

describe('Türkçe Zaman, Görev ve Hatırlatma Ayrıştırıcı', () => {
  it('göreli ve tekrarlı zaman ifadelerini ayrıştırır', () => {
    const base = new Date('2027-01-01T10:00:00Z').getTime();
    const plus30 = parseTurkishTimeSpec('+30dk', base);
    assert.ok(plus30);
    assert.equal(plus30.timestamp, base + 30 * 60_000);
    assert.equal(plus30.recurrence, 'none');

    const daily = parseTurkishTimeSpec('hergün 09:00', base);
    assert.ok(daily);
    assert.equal(daily.recurrence, 'daily');
  });

  it('kendine ve kişiye !hatırlat komutlarını ayrıştırır', () => {
    const selfJid = '905000000000@s.whatsapp.net';
    const base = new Date('2027-01-01T10:00:00Z').getTime();

    const selfRem = parseReminderCommand('+15dk | Suyu içmeyi unutma', selfJid, base);
    assert.ok(selfRem);
    assert.equal(selfRem.recipientJid, selfJid);
    assert.equal(selfRem.message, 'Suyu içmeyi unutma');

    const contactRem = parseReminderCommand('05551112233 | 2027-01-02 14:30 | Toplantı başlıyor', selfJid, base);
    assert.ok(contactRem);
    assert.equal(contactRem.recipientJid, '905551112233@s.whatsapp.net');
    assert.equal(contactRem.message, 'Toplantı başlıyor');
  });

  it('mesajdan kural tabanlı görev çıkarır', () => {
    const task = extractRuleBasedTask('Yarın 15:00 öncesi sunucu faturasını ödemeyi unutma lütfen');
    assert.ok(task);
    assert.equal(task.priority, 'medium');
    assert.ok(task.dueDate?.includes('15:00'));
  });
});

describe('Kural Motoru', () => {
  it('fatura ve acil mesaj kurallarını eşleştirir', () => {
    const rules = createStarterRules();
    const msg: MessageRecord = {
      id: 'm1',
      chatJid: '905551112233@s.whatsapp.net',
      chatName: 'Ahmet',
      senderJid: '905551112233@s.whatsapp.net',
      senderName: 'Ahmet',
      isGroup: false,
      fromMe: false,
      kind: 'text',
      text: 'Acil fatura dekontu lazım',
      isDeleted: false,
      isEdited: false,
      editCount: 0,
      isAiProcessed: false,
      timestamp: Date.now(),
      createdAt: Date.now(),
    };
    const matches = matchRules(rules, msg);
    assert.ok(matches.length >= 2);
  });
});

describe('Zamanlanmış Hatırlatma Servisi', () => {
  it('zamanı gelen mesajı gönderir ve günlük tekrarlı ise bir sonrakini planlar', async () => {
    const { store, reminders } = createTestEnv();
    const sent: Array<{ jid: string; text: string }> = [];
    reminders.setSender(async (jid, text) => {
      sent.push({ jid, text });
    });

    const pastTime = Date.now() - 5_000;
    const rem = await reminders.createReminder({
      recipientJid: '05552223344',
      recipientName: 'Mehmet',
      message: 'Günaydın toplantı hatırlatması',
      scheduledFor: pastTime,
      recurrence: 'daily',
      createdBy: 'user',
    });

    const count = await reminders.tick(Date.now());
    assert.equal(count, 1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].jid, '905552223344@s.whatsapp.net');

    const originalAfter = await store.getReminder(rem.id);
    assert.equal(originalAfter?.status, 'sent');

    const pending = await store.listReminders('pending');
    assert.equal(pending.length, 1);
    assert.equal(pending[0].scheduledFor, pastTime + 24 * 60 * 60 * 1000);
  });
});

describe('AgentEngine Anti-Delete, Anti-Edit ve Komutlar', () => {
  it('düzenlenen ve silinen mesajların önceki sürümlerini korur', async () => {
    const { store, engine } = createTestEnv();
    await engine.handleIncomingMessage({
      id: 'msg_edit_test',
      chatJid: '905551112233@s.whatsapp.net',
      chatName: 'Ahmet',
      senderJid: '905551112233@s.whatsapp.net',
      senderName: 'Ahmet',
      isGroup: false,
      isSelf: false,
      fromMe: false,
      kind: 'text',
      text: 'İlk fiyat 1000 TL',
      timestamp: Date.now(),
    });

    await engine.handleMessageEdit('msg_edit_test', 'Yeni fiyat 1500 TL');
    await engine.handleMessageDelete('msg_edit_test');

    const msg = await store.getMessage('msg_edit_test');
    assert.equal(msg?.isEdited, true);
    assert.equal(msg?.editCount, 1);
    assert.equal(msg?.isDeleted, true);
    assert.equal(msg?.text, 'Yeni fiyat 1500 TL');

    const revs = await store.listRevisions('msg_edit_test');
    assert.equal(revs.length, 2);
    assert.ok(revs.some((r) => r.changeType === 'edit' && r.previousText === 'İlk fiyat 1000 TL'));
    assert.ok(revs.some((r) => r.changeType === 'delete' && r.previousText === 'Yeni fiyat 1500 TL'));
  });

  it('self-chat komutları ile hatırlatma planlar, listeler ve iptal eder', async () => {
    const { store, gemini, reminders } = createTestEnv();
    const selfJid = '905000000000@s.whatsapp.net';
    const ctx = {
      store,
      gemini,
      reminders,
      selfJid,
      generateSummary: async () => 'Test Özeti',
    };

    const createRes = await handleSelfCommand(
      {
        id: 'cmd1',
        chatJid: selfJid,
        chatName: 'Kendine Not',
        senderJid: selfJid,
        senderName: 'Ben',
        isGroup: false,
        fromMe: true,
        kind: 'text',
        text: '!hatırlat 05551234567 | +60dk | Teklif dosyasını kontrol et',
        isDeleted: false,
        isEdited: false,
        editCount: 0,
        isAiProcessed: false,
        timestamp: Date.now(),
        createdAt: Date.now(),
      },
      ctx
    );
    assert.ok(createRes?.includes('Hatırlatma planlandı'));

    const pending = await store.listReminders('pending');
    assert.equal(pending.length, 1);

    const cancelRes = await handleSelfCommand(
      {
        id: 'cmd2',
        chatJid: selfJid,
        chatName: 'Kendine Not',
        senderJid: selfJid,
        senderName: 'Ben',
        isGroup: false,
        fromMe: true,
        kind: 'text',
        text: `!hatırlat-iptal ${pending[0].id}`,
        isDeleted: false,
        isEdited: false,
        editCount: 0,
        isAiProcessed: false,
        timestamp: Date.now(),
        createdAt: Date.now(),
      },
      ctx
    );
    assert.ok(cancelRes?.includes('iptal edildi'));
    assert.equal((await store.getReminder(pending[0].id))?.status, 'cancelled');
  });
});
