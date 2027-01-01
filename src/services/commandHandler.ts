import type { DataStore } from '../store/dataStore.js';
import type { MessageRecord, TaskRecord } from '../types/models.js';
import { makeId } from '../utils/id.js';
import { parseReminderCommand } from '../utils/turkishParser.js';
import type { GeminiService } from './geminiService.js';
import type { ReminderService } from './reminderService.js';

export interface CommandContext {
  store: DataStore;
  gemini: GeminiService;
  reminders: ReminderService;
  selfJid: string;
  generateSummary: (opts: { chatFilter?: string; hours?: number }) => Promise<string>;
}

const HELP_TEXT = [
  '🤖 *WhatsApp Kişisel Ajan Komutları*',
  '',
  '• `!durum` — Bağlantı ve istatistik özeti',
  '• `!özet` — Son 24 saatin özeti',
  '• `!özet 6` — Son 6 saatin özeti',
  '• `!özet <sohbet>` — Belirli sohbetin özeti',
  '• `!son [adet]` — Son arşivlenen mesajlar',
  '• `!ara <kelime>` — Mesaj ve ses kayıtlarında ara',
  '• `!silinen` — Son silinen/düzenlenen mesajlar',
  '• `!görev <metin>` — Yeni görev ekle',
  '• `!görevler` — Açık görevleri listele',
  '• `!hatırlat +30dk | <mesaj>` — Kendine hatırlatma',
  '• `!hatırlat 905551112233 | 15:30 | <mesaj>` — Kişiye hatırlatma',
  '• `!hatırlat hergün 09:00 | 905551112233 | <mesaj>` — Tekrarlı',
  '• `!hatırlatmalar` — Bekleyen hatırlatmaları listele',
  '• `!hatırlat-iptal <id>` — Hatırlatmayı iptal et',
  '• `!kurallar` — Aktif uyarı kuralları',
  '• `!sessiz` / `!dinle` — Ajanı duraklat / devam ettir',
  '• `!sor <soru>` — Arşivde Gemini AI ile soru sor',
].join('\n');

export async function handleSelfCommand(
  msg: MessageRecord,
  ctx: CommandContext
): Promise<string | null> {
  const raw = (msg.text || '').trim();
  if (!raw.startsWith('!')) return null;

  const firstSpace = raw.indexOf(' ');
  const cmd = (firstSpace === -1 ? raw : raw.slice(0, firstSpace)).toLowerCase();
  const args = firstSpace === -1 ? '' : raw.slice(firstSpace + 1).trim();

  if (cmd === '!yardım' || cmd === '!yardim' || cmd === '!help') {
    return HELP_TEXT;
  }

  if (cmd === '!durum' || cmd === '!status') {
    const [stats, settings] = await Promise.all([
      ctx.store.getStats(),
      ctx.store.getSettings(),
    ]);
    return [
      '📊 *Ajan Durumu*',
      `• Durum: ${settings.paused ? '⏸ Duraklatıldı' : '🟢 Dinliyor'}`,
      `• Yanıt modu: ${settings.replyMode}`,
      `• Depolama: ${ctx.store.mode === 'firestore' ? 'Firebase Firestore' : 'Yerel JSON'}`,
      `• Gemini AI: ${ctx.gemini.configured ? 'Aktif' : 'Anahtar bekleniyor'}`,
      `• Sohbet / Grup: ${stats.totalChats} / ${stats.totalGroups}`,
      `• Mesaj (Bugün / Toplam): ${stats.todayMessages} / ${stats.totalMessages}`,
      `• Silinen / Düzenlenen: ${stats.deletedMessages} / ${stats.editedMessages}`,
      `• Sesli Transkript: ${stats.totalTranscripts}`,
      `• Açık Görev: ${stats.openTasks}`,
      `• Bekleyen Hatırlatma: ${stats.pendingReminders}`,
      `• Okunmamış Uyarı: ${stats.unreadAlerts}`,
    ].join('\n');
  }

  if (cmd === '!sessiz' || cmd === '!duraklat') {
    await ctx.store.updateSettings({ paused: true });
    return '⏸ Ajan duraklatıldı. Tekrar başlatmak için `!dinle` yazabilirsiniz.';
  }

  if (cmd === '!dinle' || cmd === '!devam') {
    await ctx.store.updateSettings({ paused: false });
    return '🟢 Ajan tekrar aktif ve dinliyor.';
  }

  if (cmd === '!özet' || cmd === '!ozet') {
    const numeric = Number(args);
    if (args && Number.isFinite(numeric) && numeric > 0) {
      return ctx.generateSummary({ hours: Math.min(numeric, 168) });
    }
    return ctx.generateSummary({ chatFilter: args || undefined, hours: 24 });
  }

  if (cmd === '!son') {
    const count = Math.min(Math.max(Number(args) || 5, 1), 15);
    const msgs = await ctx.store.listMessages({ limit: count });
    if (msgs.length === 0) return 'Henüz arşivlenmiş mesaj yok.';
    return (
      `🕘 *Son ${msgs.length} Mesaj*\n` +
      msgs
        .map((m) => {
          const t = new Date(m.timestamp).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
          const body = (m.transcriptText || m.text || m.caption || `[${m.kind}]`).slice(0, 80);
          return `• [${t}] *${m.chatName}* (${m.senderName}): ${body}`;
        })
        .join('\n')
    );
  }

  if (cmd === '!ara' || cmd === '!search') {
    if (!args) return 'Kullanım: `!ara <aranacak kelime>`';
    const hits = await ctx.store.listMessages({ search: args, limit: 8 });
    if (hits.length === 0) return `"${args}" için eşleşme bulunamadı.`;
    return (
      `🔎 *"${args}" için ${hits.length} sonuç*\n` +
      hits
        .map((m) => {
          const d = new Date(m.timestamp).toLocaleDateString('tr-TR');
          const body = (m.transcriptText || m.text || m.caption || '').slice(0, 100);
          return `• [${d}] *${m.chatName}* / ${m.senderName}: ${body}`;
        })
        .join('\n')
    );
  }

  if (cmd === '!silinen') {
    const deleted = await ctx.store.listMessages({ onlyDeleted: true, limit: 5 });
    const edited = await ctx.store.listMessages({ onlyEdited: true, limit: 5 });
    if (deleted.length === 0 && edited.length === 0) {
      return 'Henüz silinen veya düzenlenen mesaj yakalanmadı.';
    }
    const lines = ['🗑 *Silinen / Düzenlenen Mesajlar*'];
    if (deleted.length > 0) {
      lines.push('\n*Silinenler:*');
      for (const m of deleted) {
        lines.push(`• *${m.chatName}* (${m.senderName}): ${m.text.slice(0, 100)}`);
      }
    }
    if (edited.length > 0) {
      lines.push('\n*Düzenlenenler:*');
      for (const m of edited) {
        lines.push(`• *${m.chatName}* (${m.senderName}): ${m.text.slice(0, 100)} (${m.editCount} kez)`);
      }
    }
    return lines.join('\n');
  }

  if (cmd === '!görev' || cmd === '!gorev') {
    if (!args) return 'Kullanım: `!görev <görev metni>`';
    const now = Date.now();
    const task: TaskRecord = {
      id: makeId('task'),
      title: args,
      priority: 'medium',
      status: 'open',
      sourceChatJid: msg.chatJid,
      sourceChatName: msg.chatName,
      createdBy: 'command',
      createdAt: now,
      updatedAt: now,
    };
    await ctx.store.saveTask(task);
    return `✅ Görev eklendi: *${task.title}*`;
  }

  if (cmd === '!görevler' || cmd === '!gorevler') {
    const tasks = await ctx.store.listTasks('open', 10);
    if (tasks.length === 0) return 'Açık görev bulunmuyor.';
    return (
      `📋 *Açık Görevler (${tasks.length})*\n` +
      tasks
        .map((t) => `• ${t.title}${t.dueDate ? ` _(Son: ${t.dueDate})_` : ''}`)
        .join('\n')
    );
  }

  if (cmd === '!hatırlat' || cmd === '!hatirlat') {
    const parsed = parseReminderCommand(args, ctx.selfJid);
    if (!parsed) {
      return [
        'Kullanım örnekleri:',
        '• `!hatırlat +30dk | Su içmeyi unutma`',
        '• `!hatırlat yarın 10:00 | Dişçi randevusu`',
        '• `!hatırlat 905551112233 | 15:30 | Toplantı başlıyor`',
        '• `!hatırlat hergün 09:00 | 905551112233 | Günaydın!`',
      ].join('\n');
    }
    const created = await ctx.reminders.createReminder({
      recipientJid: parsed.recipientJid,
      recipientName: parsed.recipientLabel,
      message: parsed.message,
      scheduledFor: parsed.scheduledFor,
      recurrence: parsed.recurrence,
      createdBy: 'command',
    });
    const when = new Date(created.scheduledFor).toLocaleString('tr-TR');
    const recLabel =
      created.recurrence === 'daily'
        ? ' (Günlük tekrar)'
        : created.recurrence === 'weekly'
          ? ' (Haftalık tekrar)'
          : '';
    return `⏰ Hatırlatma planlandı!\n• ID: \`${created.id}\`\n• Alıcı: *${created.recipientName}*\n• Zaman: *${when}*${recLabel}\n• Mesaj: ${created.message}`;
  }

  if (cmd === '!hatırlatmalar' || cmd === '!hatirlatmalar') {
    const list = await ctx.store.listReminders('pending', 10);
    if (list.length === 0) return 'Bekleyen zamanlanmış hatırlatma yok.';
    return (
      `⏰ *Bekleyen Hatırlatmalar (${list.length})*\n` +
      list
        .map((r) => {
          const when = new Date(r.scheduledFor).toLocaleString('tr-TR', {
            day: '2-digit',
            month: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
          });
          return `• \`${r.id}\` | *${when}* → *${r.recipientName}*: ${r.message.slice(0, 60)}`;
        })
        .join('\n')
    );
  }

  if (cmd === '!hatırlat-iptal' || cmd === '!hatirlat-iptal') {
    if (!args) return 'Kullanım: `!hatırlat-iptal <rem_id>`';
    const cancelled = await ctx.reminders.cancelReminder(args.trim());
    if (!cancelled) return `"${args}" ID'li hatırlatma bulunamadı.`;
    return `🚫 Hatırlatma iptal edildi: \`${cancelled.id}\``;
  }

  if (cmd === '!kurallar') {
    const rules = await ctx.store.listRules();
    if (rules.length === 0) return 'Tanımlı kural yok.';
    return (
      '⚡ *Uyarı Kuralları*\n' +
      rules
        .map((r) => `• ${r.enabled ? '🟢' : '⚪'} *${r.name}* (\`${r.pattern}\`) — ${r.hitCount} eşleşme`)
        .join('\n')
    );
  }

  if (cmd === '!sor' || cmd === '!ask') {
    if (!args) return 'Kullanım: `!sor <sorunuz>`';
    const recent = await ctx.store.listMessages({ limit: 80 });
    return ctx.gemini.answerQuestion(args, recent);
  }

  return `Bilinmeyen komut: \`${cmd}\`. Komut listesi için \`!yardım\` yazın.`;
}
