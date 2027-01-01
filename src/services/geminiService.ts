import { GoogleGenAI } from '@google/genai';
import type { AppConfig } from '../config/env.js';
import type { MessageRecord } from '../types/models.js';
import type { Logger } from '../utils/logger.js';

export interface VoiceTranscriptionResult {
  transcript: string;
  summary: string;
  actionItems: string[];
  language: string;
  provider: 'gemini' | 'fallback';
  model: string;
}

export interface SummaryResult {
  title: string;
  content: string;
  highlights: string[];
  actionItems: string[];
  provider: 'gemini' | 'fallback';
  model: string;
}

export interface ExtractedTaskResult {
  title: string;
  dueDate?: string;
  priority: 'low' | 'medium' | 'high';
}

function stripJsonFence(text: string): string {
  return text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

export class GeminiService {
  private ai: GoogleGenAI | null = null;
  private callTimestamps: number[] = [];

  constructor(
    private config: AppConfig,
    private logger: Logger
  ) {
    if (config.geminiApiKey.trim()) {
      this.ai = new GoogleGenAI({ apiKey: config.geminiApiKey.trim() });
    }
  }

  get configured(): boolean {
    return this.ai !== null;
  }

  private async waitForRateLimit(): Promise<void> {
    const windowMs = 60_000;
    const now = Date.now();
    this.callTimestamps = this.callTimestamps.filter((ts) => now - ts < windowMs);
    if (this.callTimestamps.length >= this.config.geminiMaxRpm) {
      const oldest = this.callTimestamps[0];
      const waitMs = Math.max(250, windowMs - (now - oldest) + 50);
      this.logger.warn({ waitMs, maxRpm: this.config.geminiMaxRpm }, 'Gemini ücretsiz kota koruması: bekleniyor');
      await new Promise((r) => setTimeout(r, waitMs));
    }
    this.callTimestamps.push(Date.now());
  }

  private async generateText(model: string, contents: unknown): Promise<string> {
    if (!this.ai) {
      throw new Error('GEMINI_API_KEY tanımlı değil');
    }
    await this.waitForRateLimit();
    const res = await this.ai.models.generateContent({
      model,
      contents: contents as Parameters<typeof this.ai.models.generateContent>[0]['contents'],
    });
    return (res.text || '').trim();
  }

  async transcribeAudio(
    buffer: Buffer,
    mimeType: string,
    model = this.config.geminiModel
  ): Promise<VoiceTranscriptionResult> {
    if (!this.ai) {
      return {
        transcript: '[Gemini API anahtarı eklenmediği için sesli mesaj yazıya çevrilemedi]',
        summary: 'Ses kaydını otomatik yazıya çevirmek için .env dosyasına GEMINI_API_KEY ekleyin.',
        actionItems: [],
        language: 'tr',
        provider: 'fallback',
        model: 'none',
      };
    }

    const base64 = buffer.toString('base64');
    const cleanMime = mimeType.split(';')[0].trim() || 'audio/ogg';
    const prompt =
      'Bu WhatsApp sesli mesajını kelimesi kelimesine yazıya çevir, ardından Türkçe kısa bir özet ve varsa yapılacak işleri (actionItems) çıkar. ' +
      'SADECE şu JSON formatında yanıt ver:\n' +
      '{"transcript":"...","summary":"...","actionItems":["..."],"language":"tr"}';

    try {
      const raw = await this.generateText(model, [
        { text: prompt },
        { inlineData: { mimeType: cleanMime, data: base64 } },
      ]);
      const parsed = JSON.parse(stripJsonFence(raw)) as Partial<VoiceTranscriptionResult>;
      return {
        transcript: parsed.transcript || raw,
        summary: parsed.summary || (parsed.transcript || raw).slice(0, 180),
        actionItems: Array.isArray(parsed.actionItems) ? parsed.actionItems.map(String) : [],
        language: parsed.language || 'tr',
        provider: 'gemini',
        model,
      };
    } catch (err) {
      this.logger.error({ err, model }, 'Sesli mesaj Gemini transkripsiyonu başarısız');
      throw err;
    }
  }

  async analyzeMedia(
    buffer: Buffer,
    mimeType: string,
    caption: string | undefined,
    model = this.config.geminiModel
  ): Promise<string> {
    if (!this.ai) return '';
    const base64 = buffer.toString('base64');
    const cleanMime = mimeType.split(';')[0].trim();
    const prompt =
      `Bu WhatsApp medyasını (${cleanMime}) Türkçe olarak kısaca analiz et. ` +
      'Fatura/fiş/belgeyse tarih, tutar, gönderici gibi önemli bilgileri maddelerle çıkar.' +
      (caption ? `\nKullanıcı açıklaması: ${caption}` : '');

    return this.generateText(model, [
      { text: prompt },
      { inlineData: { mimeType: cleanMime, data: base64 } },
    ]);
  }

  async summarizeMessages(
    messages: MessageRecord[],
    scopeLabel: string,
    model = this.config.geminiModel
  ): Promise<SummaryResult> {
    const ordered = [...messages].sort((a, b) => a.timestamp - b.timestamp);

    if (!this.ai || ordered.length === 0) {
      const highlights = ordered.slice(-5).map((m) => {
        const t = m.transcriptText || m.text || m.caption || `[${m.kind}]`;
        return `${m.senderName}: ${t.slice(0, 100)}`;
      });
      return {
        title: `${scopeLabel} Özeti`,
        content:
          ordered.length === 0
            ? 'Bu dönemde özetlenecek mesaj bulunamadı.'
            : `${ordered.length} mesaj arşivlendi. (Gemini API anahtarı eklenmediği için temel liste özeti gösteriliyor.)`,
        highlights,
        actionItems: [],
        provider: 'fallback',
        model: 'rule-based',
      };
    }

    const lines = ordered.slice(-120).map((m) => {
      const time = new Date(m.timestamp).toLocaleString('tr-TR', {
        hour: '2-digit',
        minute: '2-digit',
        day: '2-digit',
        month: '2-digit',
      });
      const body = m.transcriptText
        ? `[Sesli Mesaj]: ${m.transcriptText}`
        : m.text || m.caption || `[${m.kind}]`;
      const flags = [m.isDeleted ? 'SİLİNDİ' : '', m.isEdited ? 'DÜZENLENDİ' : '']
        .filter(Boolean)
        .join(',');
      return `[${time}] ${m.chatName} / ${m.senderName}${flags ? ` (${flags})` : ''}: ${body}`;
    });

    const prompt =
      `Aşağıdaki WhatsApp mesajlarını (${scopeLabel}) analiz et ve Türkçe, net bir özet çıkar.\n` +
      'SADECE şu JSON formatında yanıt ver:\n' +
      '{"title":"Kısa başlık","content":"2-4 cümlelik genel özet","highlights":["Önemli nokta 1"],"actionItems":["Yapılacak iş 1"]}\n\n' +
      `MESAJLAR:\n${lines.join('\n')}`;

    try {
      const raw = await this.generateText(model, prompt);
      const parsed = JSON.parse(stripJsonFence(raw)) as Partial<SummaryResult>;
      return {
        title: parsed.title || `${scopeLabel} Özeti`,
        content: parsed.content || raw,
        highlights: Array.isArray(parsed.highlights) ? parsed.highlights.map(String) : [],
        actionItems: Array.isArray(parsed.actionItems) ? parsed.actionItems.map(String) : [],
        provider: 'gemini',
        model,
      };
    } catch (err) {
      this.logger.warn({ err }, 'Gemini JSON özet ayrıştırılamadı, düz metin dönülüyor');
      return {
        title: `${scopeLabel} Özeti`,
        content: `${ordered.length} mesaj özetlendi ancak JSON biçimi okunamadı.`,
        highlights: ordered.slice(-3).map((m) => `${m.senderName}: ${(m.text || '').slice(0, 80)}`),
        actionItems: [],
        provider: 'fallback',
        model,
      };
    }
  }

  async answerQuestion(
    question: string,
    messages: MessageRecord[],
    model = this.config.geminiModel
  ): Promise<string> {
    if (!this.ai) {
      const q = question.toLowerCase();
      const hits = messages
        .filter((m) => (m.text || m.transcriptText || '').toLowerCase().includes(q.split(' ')[0] || ''))
        .slice(0, 5);
      if (hits.length === 0) {
        return 'Gemini API anahtarı tanımlı değil ve basit kelime aramasında eşleşme bulunamadı.';
      }
      return (
        'Gemini API anahtarı olmadan bulunan ilgili mesajlar:\n' +
        hits.map((h) => `• ${h.chatName} / ${h.senderName}: ${(h.transcriptText || h.text).slice(0, 120)}`).join('\n')
      );
    }

    const context = messages
      .slice(0, 100)
      .reverse()
      .map((m) => {
        const dt = new Date(m.timestamp).toLocaleString('tr-TR');
        const body = m.transcriptText ? `[Ses] ${m.transcriptText}` : m.text || m.caption || `[${m.kind}]`;
        return `[${dt}] ${m.chatName} | ${m.senderName}: ${body}`;
      })
      .join('\n');

    const prompt =
      'Sen kullanıcının kişisel WhatsApp arşiv asistanısın. Soruyu yalnızca aşağıdaki mesaj kayıtlarına dayanarak Türkçe ve özlü yanıtla. Bilgi kayıtlarda yoksa bunu açıkça belirt.\n\n' +
      `MESAJ KAYITLARI:\n${context}\n\nSORU: ${question}`;

    return this.generateText(model, prompt);
  }

  async extractTasks(
    text: string,
    senderName: string,
    chatName: string,
    model = this.config.geminiFastModel
  ): Promise<ExtractedTaskResult[]> {
    if (!this.ai) return [];
    const today = new Date().toISOString().slice(0, 10);
    const prompt =
      `Bugünün tarihi: ${today}. Aşağıdaki WhatsApp mesajında açık bir görev, yapılacak iş, ödeme veya randevu varsa çıkar. Yoksa boş dizi döndür.\n` +
      'SADECE JSON dizisi döndür: [{"title":"...","dueDate":"YYYY-MM-DD HH:mm veya boş","priority":"low|medium|high"}]\n' +
      `Sohbet: ${chatName} | Gönderen: ${senderName} | Mesaj: ${text}`;

    try {
      const raw = await this.generateText(model, prompt);
      const parsed = JSON.parse(stripJsonFence(raw));
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((item) => item && typeof item.title === 'string' && item.title.trim().length > 0)
        .slice(0, 3)
        .map((item) => ({
          title: String(item.title).trim(),
          dueDate: item.dueDate ? String(item.dueDate).trim() : undefined,
          priority:
            item.priority === 'high' || item.priority === 'medium' || item.priority === 'low'
              ? item.priority
              : 'medium',
        }));
    } catch {
      return [];
    }
  }

  async generateReply(
    systemPrompt: string,
    recentHistory: MessageRecord[],
    incoming: MessageRecord,
    model = this.config.geminiFastModel
  ): Promise<string> {
    if (!this.ai) return '';
    const historyText = recentHistory
      .slice(0, 10)
      .reverse()
      .map((m) => `${m.fromMe ? 'Ben' : m.senderName}: ${m.transcriptText || m.text || m.caption || `[${m.kind}]`}`)
      .join('\n');

    const prompt =
      `${systemPrompt}\n\n` +
      `Son konuşma geçmişi:\n${historyText}\n\n` +
      `Yanıtlanacak yeni mesaj (${incoming.senderName}): ${incoming.transcriptText || incoming.text}\n\n` +
      'Sadece gönderilecek kısa Türkçe yanıt metnini döndür:';

    return this.generateText(model, prompt);
  }
}
