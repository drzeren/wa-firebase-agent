import crypto from 'node:crypto';

export function makeId(prefix = ''): string {
  const raw = crypto.randomBytes(8).toString('hex');
  return prefix ? `${prefix}_${raw}` : raw;
}

export function safeDocId(input: string): string {
  return encodeURIComponent(input).replace(/%/g, '_');
}

export function normalizeJid(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.includes('@')) return trimmed;
  let digits = trimmed.replace(/\D/g, '');
  if (!digits) return '';
  // Turkish local mobile format: 05xxxxxxxxx -> 905xxxxxxxxx
  if (digits.length === 11 && digits.startsWith('05')) {
    digits = `9${digits}`;
  } else if (digits.length === 10 && digits.startsWith('5')) {
    digits = `90${digits}`;
  }
  return `${digits}@s.whatsapp.net`;
}

export function displayPhoneFromJid(jid: string): string {
  if (!jid) return '';
  const user = jid.split('@')[0]?.split(':')[0] || jid;
  if (jid.endsWith('@g.us')) return `Grup (${user.slice(-6)})`;
  if (jid.endsWith('@lid')) return `LID:${user.slice(-6)}`;
  return `+${user}`;
}
