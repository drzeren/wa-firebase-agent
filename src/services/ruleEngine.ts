import type { AlertRecord, MessageRecord, RuleRecord } from '../types/models.js';
import { makeId } from '../utils/id.js';

export interface RuleMatchResult {
  rule: RuleRecord;
  matchedValue: string;
}

export function evaluateRule(rule: RuleRecord, msg: MessageRecord): string | null {
  if (!rule.enabled) return null;

  if (rule.chatFilter && rule.chatFilter.trim()) {
    const cf = rule.chatFilter.trim().toLowerCase();
    const matchesChat =
      msg.chatJid.toLowerCase().includes(cf) || msg.chatName.toLowerCase().includes(cf);
    if (!matchesChat) return null;
  }

  const hay = [msg.text, msg.caption, msg.transcriptText].filter(Boolean).join('\n');
  const pattern = rule.pattern.trim();
  if (!pattern) return null;

  if (rule.matchType === 'sender') {
    const target = `${msg.senderJid} ${msg.senderName}`.toLowerCase();
    return target.includes(pattern.toLowerCase()) ? msg.senderName : null;
  }

  if (rule.matchType === 'exact') {
    return hay.trim().toLowerCase() === pattern.toLowerCase() ? pattern : null;
  }

  if (rule.matchType === 'regex') {
    try {
      const re = new RegExp(pattern, 'i');
      const m = hay.match(re);
      return m ? m[0] : null;
    } catch {
      return null;
    }
  }

  // contains
  return hay.toLowerCase().includes(pattern.toLowerCase()) ? pattern : null;
}

export function matchRules(rules: RuleRecord[], msg: MessageRecord): RuleMatchResult[] {
  const results: RuleMatchResult[] = [];
  for (const rule of rules) {
    const matchedValue = evaluateRule(rule, msg);
    if (matchedValue) {
      results.push({ rule, matchedValue });
    }
  }
  return results;
}

export function buildAlertFromMatch(
  match: RuleMatchResult,
  msg: MessageRecord,
  deliveredTo: string[]
): AlertRecord {
  const excerptSource = msg.transcriptText || msg.text || msg.caption || `[${msg.kind}]`;
  return {
    id: makeId('alert'),
    ruleId: match.rule.id,
    ruleName: match.rule.name,
    severity: match.rule.severity,
    messageId: msg.id,
    chatJid: msg.chatJid,
    chatName: msg.chatName,
    senderName: msg.senderName,
    excerpt: excerptSource.slice(0, 260),
    matchedValue: match.matchedValue,
    acknowledged: false,
    deliveredTo,
    createdAt: Date.now(),
  };
}
