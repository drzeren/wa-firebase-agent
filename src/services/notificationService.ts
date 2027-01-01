import crypto from 'node:crypto';
import type { AppConfig } from '../config/env.js';
import type { AgentSettings } from '../types/models.js';
import type { Logger } from '../utils/logger.js';

export type SelfChatSender = (text: string) => Promise<boolean>;

export class NotificationService {
  private sendSelfChatFn: SelfChatSender | null = null;

  constructor(
    private config: AppConfig,
    private logger: Logger
  ) {}

  setSelfChatSender(fn: SelfChatSender): void {
    this.sendSelfChatFn = fn;
  }

  async sendSelfChat(text: string): Promise<boolean> {
    if (!this.sendSelfChatFn) return false;
    try {
      return await this.sendSelfChatFn(text);
    } catch (err) {
      this.logger.warn({ err }, 'Kendine Not mesajı gönderilemedi');
      return false;
    }
  }

  async sendTelegram(text: string): Promise<boolean> {
    if (!this.config.telegramBotToken || !this.config.telegramChatId) return false;
    try {
      const url = `https://api.telegram.org/bot${this.config.telegramBotToken}/sendMessage`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: this.config.telegramChatId,
          text: text.slice(0, 4000),
        }),
      });
      return res.ok;
    } catch (err) {
      this.logger.warn({ err }, 'Telegram bildirimi başarısız');
      return false;
    }
  }

  async sendWebhook(
    webhookUrl: string,
    eventType: string,
    payload: Record<string, unknown>
  ): Promise<boolean> {
    const url = webhookUrl || this.config.webhookUrl;
    if (!url) return false;
    try {
      const body = JSON.stringify({
        event: eventType,
        timestamp: Date.now(),
        payload,
      });
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (this.config.webhookSecret) {
        const sig = crypto
          .createHmac('sha256', this.config.webhookSecret)
          .update(body)
          .digest('hex');
        headers['X-WA-Agent-Signature'] = sig;
      }
      const res = await fetch(url, { method: 'POST', headers, body });
      return res.ok;
    } catch (err) {
      this.logger.warn({ err, url }, 'Webhook gönderimi başarısız');
      return false;
    }
  }

  async dispatch(
    settings: AgentSettings,
    channels: { selfChat?: boolean; telegram?: boolean; webhook?: boolean },
    eventType: string,
    text: string,
    payload: Record<string, unknown>
  ): Promise<string[]> {
    const delivered: string[] = [];

    if (channels.selfChat && settings.notifySelfChat) {
      if (await this.sendSelfChat(text)) delivered.push('self_chat');
    }
    if (channels.telegram && settings.telegramEnabled) {
      if (await this.sendTelegram(text)) delivered.push('telegram');
    }
    if (channels.webhook && settings.webhookEnabled && (settings.webhookUrl || this.config.webhookUrl)) {
      if (await this.sendWebhook(settings.webhookUrl, eventType, payload)) delivered.push('webhook');
    }

    return delivered;
  }
}
