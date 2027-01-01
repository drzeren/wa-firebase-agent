import type { ReminderRecurrence } from '../types/models.js';
import { normalizeJid } from './id.js';

export interface ParsedReminderInput {
  recipientJid: string;
  recipientLabel?: string;
  scheduledFor: number;
  recurrence: ReminderRecurrence;
  message: string;
}

export interface ParsedTaskCandidate {
  title: string;
  dueDate?: string;
  priority: 'low' | 'medium' | 'high';
}

const TASK_HINT_RE =
  /\b(unutma|yapmayı|gönder|öde|ara|almayı|toplantı|randevu|teslim|son gün|yarın|bugün|haftaya|acil|lütfen .* gönder|fatura|iban|kargo|kontrol et)\b/i;

const URGENT_RE = /\b(acil|hemen|kritik|çok önemli|son gün|bugün mutlaka)\b/i;

export function extractRuleBasedTask(text: string): ParsedTaskCandidate | null {
  const clean = text.trim();
  if (clean.length < 10 || clean.length > 500) return null;
  if (!TASK_HINT_RE.test(clean)) return null;

  let dueDate: string | undefined;
  const isoDateMatch = clean.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  const trDateMatch = clean.match(/\b(\d{1,2})[./](\d{1,2})(?:[./](20\d{2}))?\b/);
  const timeMatch = clean.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);

  if (isoDateMatch) {
    dueDate = timeMatch ? `${isoDateMatch[1]} ${timeMatch[0]}` : isoDateMatch[1];
  } else if (/\byarın\b/i.test(clean)) {
    const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    dueDate = timeMatch ? `${yyyy}-${mm}-${dd} ${timeMatch[0]}` : `${yyyy}-${mm}-${dd}`;
  } else if (/\bbugün\b/i.test(clean)) {
    const d = new Date();
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    dueDate = timeMatch ? `${yyyy}-${mm}-${dd} ${timeMatch[0]}` : `${yyyy}-${mm}-${dd}`;
  } else if (trDateMatch) {
    const dd = trDateMatch[1].padStart(2, '0');
    const mm = trDateMatch[2].padStart(2, '0');
    const yyyy = trDateMatch[3] || String(new Date().getFullYear());
    dueDate = timeMatch ? `${yyyy}-${mm}-${dd} ${timeMatch[0]}` : `${yyyy}-${mm}-${dd}`;
  } else if (timeMatch) {
    dueDate = `Bugün ${timeMatch[0]}`;
  }

  const priority: 'low' | 'medium' | 'high' = URGENT_RE.test(clean)
    ? 'high'
    : dueDate
      ? 'medium'
      : 'low';

  const title = clean.length > 120 ? `${clean.slice(0, 117)}...` : clean;
  return { title, dueDate, priority };
}

/**
 * Parses Turkish reminder time expressions:
 * - "+30dk", "+2sa", "+1g"
 * - "15:30" (today or tomorrow if already passed)
 * - "yarın 10:00"
 * - "2027-01-05 09:30" or "05.01.2027 09:30"
 */
export function parseTurkishTimeSpec(rawSpec: string, now = Date.now()): { timestamp: number; recurrence: ReminderRecurrence } | null {
  let spec = rawSpec.trim().toLowerCase();
  let recurrence: ReminderRecurrence = 'none';

  if (spec.startsWith('hergün ') || spec.startsWith('her gün ') || spec.startsWith('gunluk ') || spec.startsWith('günlük ')) {
    recurrence = 'daily';
    spec = spec.replace(/^(hergün|her gün|gunluk|günlük)\s+/, '');
  } else if (spec.startsWith('herhafta ') || spec.startsWith('her hafta ') || spec.startsWith('haftalık ') || spec.startsWith('haftalik ')) {
    recurrence = 'weekly';
    spec = spec.replace(/^(herhafta|her hafta|haftalık|haftalik)\s+/, '');
  }

  // Relative offset: +15dk, +2sa, +1g, +30sn
  const relMatch = spec.match(/^\+\s*(\d+)\s*(sn|s|dk|m|sa|saat|h|g|gün|gun|d)$/);
  if (relMatch) {
    const amount = Number(relMatch[1]);
    const unit = relMatch[2];
    if (!Number.isFinite(amount) || amount <= 0) return null;
    let ms = amount * 60 * 1000;
    if (unit === 'sn' || unit === 's') ms = amount * 1000;
    else if (unit === 'dk' || unit === 'm') ms = amount * 60 * 1000;
    else if (unit === 'sa' || unit === 'saat' || unit === 'h') ms = amount * 60 * 60 * 1000;
    else if (unit === 'g' || unit === 'gün' || unit === 'gun' || unit === 'd') ms = amount * 24 * 60 * 60 * 1000;
    return { timestamp: now + ms, recurrence };
  }

  // Tomorrow + optional time
  const tomorrowMatch = spec.match(/^(yarın|yarin)(?:\s+(\d{1,2}):(\d{2}))?$/);
  if (tomorrowMatch) {
    const d = new Date(now + 24 * 60 * 60 * 1000);
    d.setHours(tomorrowMatch[2] ? Number(tomorrowMatch[2]) : 9, tomorrowMatch[3] ? Number(tomorrowMatch[3]) : 0, 0, 0);
    return { timestamp: d.getTime(), recurrence };
  }

  // ISO date YYYY-MM-DD HH:mm
  const isoMatch = spec.match(/^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{1,2}):(\d{2}))?$/);
  if (isoMatch) {
    const d = new Date(
      Number(isoMatch[1]),
      Number(isoMatch[2]) - 1,
      Number(isoMatch[3]),
      isoMatch[4] ? Number(isoMatch[4]) : 9,
      isoMatch[5] ? Number(isoMatch[5]) : 0,
      0,
      0
    );
    if (Number.isNaN(d.getTime())) return null;
    return { timestamp: d.getTime(), recurrence };
  }

  // Turkish date DD.MM.YYYY HH:mm or DD/MM/YYYY HH:mm
  const trMatch = spec.match(/^(\d{1,2})[./](\d{1,2})(?:[./](\d{4}))?(?:\s+(\d{1,2}):(\d{2}))?$/);
  if (trMatch) {
    const curYear = new Date(now).getFullYear();
    const d = new Date(
      trMatch[3] ? Number(trMatch[3]) : curYear,
      Number(trMatch[2]) - 1,
      Number(trMatch[1]),
      trMatch[4] ? Number(trMatch[4]) : 9,
      trMatch[5] ? Number(trMatch[5]) : 0,
      0,
      0
    );
    if (Number.isNaN(d.getTime())) return null;
    return { timestamp: d.getTime(), recurrence };
  }

  // Time only HH:mm -> today, or tomorrow if passed
  const hmMatch = spec.match(/^(\d{1,2}):(\d{2})$/);
  if (hmMatch) {
    const h = Number(hmMatch[1]);
    const m = Number(hmMatch[2]);
    if (h > 23 || m > 59) return null;
    const d = new Date(now);
    d.setHours(h, m, 0, 0);
    if (d.getTime() <= now) {
      d.setDate(d.getDate() + 1);
    }
    return { timestamp: d.getTime(), recurrence };
  }

  return null;
}

/**
 * Parses self-chat reminder command arguments:
 * - "905551112233 | 15:30 | Toplantı başlıyor"
 * - "hergün 09:00 | 905551112233 | Günaydın"
 * - "+30dk | Su içmeyi unutma" (sends to selfJid)
 * - "yarın 10:00 | Faturayı öde" (sends to selfJid)
 */
export function parseReminderCommand(args: string, selfJid: string, now = Date.now()): ParsedReminderInput | null {
  const parts = args
    .split('|')
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length < 2) return null;

  if (parts.length === 2) {
    const timeParsed = parseTurkishTimeSpec(parts[0], now);
    if (!timeParsed) return null;
    return {
      recipientJid: selfJid,
      recipientLabel: 'Kendine Not',
      scheduledFor: timeParsed.timestamp,
      recurrence: timeParsed.recurrence,
      message: parts[1],
    };
  }

  // 3+ parts: either "recipient | time | message" or "time | recipient | message"
  const firstAsTime = parseTurkishTimeSpec(parts[0], now);
  const secondAsTime = parseTurkishTimeSpec(parts[1], now);

  if (secondAsTime && !firstAsTime) {
    const recipientJid = normalizeJid(parts[0]);
    if (!recipientJid) return null;
    return {
      recipientJid,
      recipientLabel: parts[0],
      scheduledFor: secondAsTime.timestamp,
      recurrence: secondAsTime.recurrence,
      message: parts.slice(2).join(' | '),
    };
  }

  if (firstAsTime) {
    const recipientJid = normalizeJid(parts[1]);
    if (!recipientJid) return null;
    return {
      recipientJid,
      recipientLabel: parts[1],
      scheduledFor: firstAsTime.timestamp,
      recurrence: firstAsTime.recurrence,
      message: parts.slice(2).join(' | '),
    };
  }

  return null;
}

export function nextOccurrence(timestamp: number, recurrence: ReminderRecurrence): number | null {
  if (recurrence === 'daily') return timestamp + 24 * 60 * 60 * 1000;
  if (recurrence === 'weekly') return timestamp + 7 * 24 * 60 * 60 * 1000;
  return null;
}
