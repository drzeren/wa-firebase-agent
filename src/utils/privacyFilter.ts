import type { AgentSettings, FilterMode } from '../types/models.js';

function matchesEntry(jid: string, altJid: string | undefined, entry: string): boolean {
  const e = entry.trim().toLowerCase();
  if (!e) return false;
  const targets = [jid.toLowerCase(), (altJid || '').toLowerCase()].filter(Boolean);
  const entryDigits = e.replace(/\D/g, '');

  for (const t of targets) {
    if (t === e) return true;
    if (t.includes(e)) return true;
    if (entryDigits.length >= 6) {
      const targetUser = (t.split('@')[0] || '').replace(/\D/g, '');
      if (targetUser && (targetUser === entryDigits || targetUser.endsWith(entryDigits))) {
        return true;
      }
    }
  }
  return false;
}

export function checkFilter(
  mode: FilterMode,
  whitelist: string[],
  blacklist: string[],
  jid: string,
  altJid?: string
): boolean {
  if (mode === 'whitelist') {
    if (whitelist.length === 0) return false;
    return whitelist.some((entry) => matchesEntry(jid, altJid, entry));
  }
  if (mode === 'blacklist') {
    return !blacklist.some((entry) => matchesEntry(jid, altJid, entry));
  }
  return true;
}

export function shouldArchiveChat(settings: AgentSettings, jid: string, altJid?: string): boolean {
  if (jid === 'status@broadcast') return false;
  return checkFilter(
    settings.archiveFilterMode,
    settings.archiveWhitelist,
    settings.archiveBlacklist,
    jid,
    altJid
  );
}

export function shouldSendToAi(settings: AgentSettings, jid: string, altJid?: string): boolean {
  return checkFilter(
    settings.aiFilterMode,
    settings.aiWhitelist,
    settings.aiBlacklist,
    jid,
    altJid
  );
}

export function isWithinQuietHours(quietHours: string, now = new Date(), timezone = 'Europe/Istanbul'): boolean {
  const match = quietHours.trim().match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
  if (!match) return false;

  const startMin = Number(match[1]) * 60 + Number(match[2]);
  const endMin = Number(match[3]) * 60 + Number(match[4]);
  if (startMin === endMin) return false;

  const parts = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: timezone,
  }).formatToParts(now);

  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  const curMin = (hour % 24) * 60 + minute;

  if (startMin < endMin) {
    return curMin >= startMin && curMin < endMin;
  }
  // Wraps midnight (e.g. 23:00-08:00)
  return curMin >= startMin || curMin < endMin;
}
