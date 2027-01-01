const VIEW_META = {
  overview: ['Genel Bakış', 'Anlık dinleme durumu, özetler ve yaklaşan hatırlatmalar'],
  chats: ['Sohbetler & Arşiv', 'Arşivlenen mesajlar, silinen/düzenlenen kayıtlar ve arama'],
  reminders: ['Zamanlanmış Hatırlatmalar', 'Kişilere, gruplara veya kendinize otomatik hatırlatma mesajları'],
  transcripts: ['Sesli Transkriptler', 'Gemini ile yazıya çevrilen ve özetlenen sesli notlar'],
  summaries: ['AI Özetler & Asistan', 'Günlük/grup özetleri oluşturun ve mesajlarınıza soru sorun'],
  tasks: ['Görevler', 'Mesajlardan çıkarılan veya manuel eklenen yapılacaklar'],
  alerts: ['Uyarılar & Kurallar', 'Anahtar kelime, regex ve VIP kişi bildirim kuralları'],
  media: ['Medya Arşivi', 'Firebase Storage veya yerel diske kaydedilen dosyalar'],
  settings: ['Gizlilik & Ayarlar', 'Filtreler, yanıt modu, Gemini, Telegram, Webhook ve Firebase ayarları'],
};

const state = {
  view: 'overview',
  status: null,
  stats: null,
  settings: null,
  chats: [],
  messages: [],
  selectedChatJid: '',
  msgFilter: 'all',
  msgSearch: '',
  reminders: [],
  reminderFilter: 'pending',
  reminderDraft: { recipientJid: '', message: '' },
  transcripts: [],
  summaries: [],
  tasks: [],
  alerts: [],
  rules: [],
  media: [],
  logs: [],
  lastQa: null,
};

function getApiBase() {
  return (
    localStorage.getItem('wa_api_base') ||
    (window.WA_AGENT_CONFIG && window.WA_AGENT_CONFIG.apiBaseUrl) ||
    ''
  ).replace(/\/$/, '');
}

function getToken() {
  return localStorage.getItem('wa_dashboard_token') || '';
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${getApiBase()}${path}`, { ...options, headers });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(typeof errBody.error === 'string' ? errBody.error : JSON.stringify(errBody.error || errBody));
  }
  return res.json();
}

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtDate(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('tr-TR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function fmtTime(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
}

function toast(msg) {
  const stack = document.getElementById('toast-stack');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

function formatStatusLabel(st) {
  const map = {
    connected: 'Bağlı',
    demo: 'Demo Modu',
    qr: 'QR Kod Bekliyor',
    connecting: 'Bağlanıyor...',
    disconnected: 'Bağlantı Kesildi',
    logged_out: 'Oturum Kapalı',
    error: 'Hata',
  };
  return map[st] || st;
}

function toLocalInputValue(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function renderChrome() {
  const st = state.status;
  const stats = state.stats;
  const settings = state.settings;

  const [title, subtitle] = VIEW_META[state.view] || VIEW_META.overview;
  document.getElementById('page-title').textContent = title;
  document.getElementById('page-subtitle').textContent = subtitle;

  const dot = document.getElementById('conn-dot');
  dot.className = `status-dot ${st?.status || ''}`;
  document.getElementById('conn-label').textContent = settings?.paused
    ? 'Duraklatıldı'
    : formatStatusLabel(st?.status || 'connecting');
  document.getElementById('conn-sub').textContent =
    st?.phoneNumber || st?.displayName || (st?.demoMode ? 'Örnek veriler aktif' : 'QR taraması bekleniyor');

  const storeChip = document.getElementById('chip-store');
  storeChip.textContent = `Depo: ${st?.storeMode === 'firestore' ? 'Firestore' : 'Yerel JSON'}`;
  storeChip.className = `chip ${st?.storeMode === 'firestore' ? 'ok' : ''}`;

  const gemChip = document.getElementById('chip-gemini');
  gemChip.textContent = `Gemini: ${st?.geminiConfigured ? 'Aktif' : 'Anahtar yok'}`;
  gemChip.className = `chip ${st?.geminiConfigured ? 'ok' : ''}`;

  document.getElementById('btn-pause-toggle').textContent = settings?.paused
    ? 'Dinlemeyi Başlat'
    : 'Ajanı Duraklat';

  document.getElementById('badge-messages').textContent = stats?.totalMessages || '';
  document.getElementById('badge-reminders').textContent = stats?.pendingReminders || '';
  document.getElementById('badge-tasks').textContent = stats?.openTasks || '';
  document.getElementById('badge-alerts').textContent = stats?.unreadAlerts || '';

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === state.view);
  });
}

function renderOverview() {
  const s = state.stats || {};
  const st = state.status || {};
  const upcoming = state.reminders.filter((r) => r.status === 'pending').slice(0, 4);
  const unreadAlerts = state.alerts.filter((a) => !a.acknowledged).slice(0, 4);
  const latestTr = state.transcripts.slice(0, 3);

  const qrBlock =
    st.status === 'qr' && st.qrDataUrl
      ? `<div class="card">
          <div class="qr-panel">
            <img class="qr-img" src="${esc(st.qrDataUrl)}" alt="WhatsApp QR Kodu" />
            <div>
              <h2>WhatsApp Hesabınızı Bağlayın</h2>
              <p class="muted" style="margin-top:6px;">Telefonunuzda <strong>WhatsApp → Bağlı Cihazlar → Cihaz Bağla</strong> yolunu izleyin ve bu QR kodu tarayın.</p>
              <p class="row-meta">Oturum anahtarı: <code>${esc(st.authStoreMode)}</code></p>
            </div>
          </div>
        </div>`
      : '';

  return `
    ${qrBlock}
    <section class="stats-grid">
      <div class="stat-card">
        <span class="stat-label">Toplam Mesaj</span>
        <span class="stat-value">${s.totalMessages ?? 0}</span>
        <span class="stat-hint">Bugün: ${s.todayMessages ?? 0} · ${s.totalChats ?? 0} sohbet</span>
      </div>
      <div class="stat-card">
        <span class="stat-label">Yaklaşan Hatırlatma</span>
        <span class="stat-value">${s.pendingReminders ?? 0}</span>
        <span class="stat-hint">Zamanlanmış WhatsApp mesajları</span>
      </div>
      <div class="stat-card">
        <span class="stat-label">Silinen / Düzenlenen</span>
        <span class="stat-value">${(s.deletedMessages ?? 0) + (s.editedMessages ?? 0)}</span>
        <span class="stat-hint">${s.deletedMessages ?? 0} silinen · ${s.editedMessages ?? 0} düzenlenen</span>
      </div>
      <div class="stat-card">
        <span class="stat-label">Sesli Transkript</span>
        <span class="stat-value">${s.totalTranscripts ?? 0}</span>
        <span class="stat-hint">Gemini ile çözümlenen</span>
      </div>
      <div class="stat-card">
        <span class="stat-label">Açık Görev</span>
        <span class="stat-value">${s.openTasks ?? 0}</span>
        <span class="stat-hint">Okunmamış uyarı: ${s.unreadAlerts ?? 0}</span>
      </div>
    </section>

    <div class="grid-2">
      <section class="card">
        <div class="card-head">
          <h2>Yaklaşan Hatırlatmalar</h2>
          <button class="btn sm ghost" data-go="reminders">+ Planla</button>
        </div>
        ${
          upcoming.length === 0
            ? '<div class="empty-state">Bekleyen zamanlanmış hatırlatma yok.</div>'
            : `<div class="list">${upcoming
                .map(
                  (r) => `
                  <div class="row-item">
                    <div class="row-body">
                      <div class="row-title">${esc(r.recipientName)} <span class="tag green">${esc(fmtDate(r.scheduledFor))}</span></div>
                      <div class="row-text">${esc(r.message)}</div>
                    </div>
                  </div>`
                )
                .join('')}</div>`
        }
      </section>

      <section class="card">
        <div class="card-head">
          <h2>Son Uyarılar</h2>
          <button class="btn sm ghost" data-go="alerts">Tümünü Gör</button>
        </div>
        ${
          unreadAlerts.length === 0
            ? '<div class="empty-state">Okunmamış kural uyarısı yok.</div>'
            : `<div class="list">${unreadAlerts
                .map(
                  (a) => `
                  <div class="row-item">
                    <div class="row-body">
                      <div class="row-title">${esc(a.ruleName)} <span class="tag ${a.severity === 'urgent' || a.severity === 'high' ? 'danger' : 'warn'}">${esc(a.severity)}</span></div>
                      <div class="row-text">${esc(a.excerpt)}</div>
                      <div class="row-meta">${esc(a.chatName)} · ${esc(a.senderName)} · ${esc(fmtDate(a.createdAt))}</div>
                    </div>
                  </div>`
                )
                .join('')}</div>`
        }
      </section>
    </div>

    <section class="card">
      <div class="card-head">
        <h2>Son Sesli Mesaj Özetleri</h2>
        <button class="btn sm ghost" data-go="transcripts">Transkriptlere Git</button>
      </div>
      ${
        latestTr.length === 0
          ? '<div class="empty-state">Henüz yazıya çevrilen sesli mesaj yok.</div>'
          : `<div class="list">${latestTr
              .map(
                (t) => `
                <div class="row-item">
                  <div class="row-body">
                    <div class="row-title">${esc(t.senderName)} <span class="tag info">${esc(t.chatName)}</span></div>
                    <div class="row-text">${esc(t.summary)}</div>
                    <div class="row-meta">${t.durationSec ? `${t.durationSec} sn · ` : ''}${esc(fmtDate(t.createdAt))}</div>
                  </div>
                </div>`
              )
              .join('')}</div>`
      }
    </section>
  `;
}

function renderChats() {
  const chatsHtml =
    state.chats.length === 0
      ? '<div class="empty-state">Henüz sohbet yok.</div>'
      : state.chats
          .map(
            (c) => `
            <button class="chat-item ${state.selectedChatJid === c.jid ? 'active' : ''}" data-chat="${esc(c.jid)}">
              <div class="chat-item-top">
                <strong>${esc(c.name)}</strong>
                <span class="muted" style="font-size:11px;">${esc(fmtTime(c.lastMessageAt))}</span>
              </div>
              <div class="chat-preview">${c.isGroup ? 'Grup · ' : ''}${esc(c.lastMessageText)}</div>
            </button>`
          )
          .join('');

  const msgsHtml =
    state.messages.length === 0
      ? '<div class="empty-state">Seçili filtrede mesaj bulunamadı.</div>'
      : state.messages
          .slice()
          .reverse()
          .map(
            (m) => `
            <div class="msg-bubble ${m.fromMe ? 'from-me' : ''} ${m.isDeleted ? 'deleted' : ''}">
              <div class="row-title" style="font-size:12px;">
                <span>${esc(m.senderName)}</span>
                <span class="muted">${esc(m.chatName)} · ${esc(fmtDate(m.timestamp))}</span>
                ${m.isDeleted ? '<span class="tag danger">Silindi (Korundu)</span>' : ''}
                ${m.isEdited ? `<span class="tag warn">Düzenlendi (${m.editCount}x)</span>` : ''}
                ${m.kind === 'voice' ? '<span class="tag info">Sesli Mesaj</span>' : ''}
              </div>
              <div class="row-text">${esc(m.transcriptText ? `🎙 ${m.transcriptText}` : m.text || m.caption || `[${m.kind}]`)}</div>
              ${m.draftReply ? `<div class="msg-rev"><strong>AI Taslak Yanıt:</strong> ${esc(m.draftReply)}</div>` : ''}
              ${
                m.isEdited || m.isDeleted
                  ? `<div style="margin-top:6px;"><button class="btn sm ghost" data-rev="${esc(m.id)}">Geçmiş Sürümleri Göster</button><div id="rev-box-${esc(m.id)}"></div></div>`
                  : ''
              }
            </div>`
          )
          .join('');

  return `
    <div class="split-chats">
      <section class="card" style="padding:14px;">
        <div class="card-head" style="margin-bottom:10px;">
          <h2>Sohbetler</h2>
          <button class="btn sm ghost" id="btn-all-chats">Tümü</button>
        </div>
        <div class="chat-list">${chatsHtml}</div>
      </section>

      <section class="card">
        <div class="toolbar">
          <input type="search" id="msg-search" placeholder="Mesaj, gönderen veya ses kaydı ara..." value="${esc(state.msgSearch)}" style="flex:1; min-width:200px;" />
          <button class="btn sm" id="btn-msg-search">Ara</button>
        </div>
        <div class="toolbar">
          ${[
            ['all', 'Tümü'],
            ['deleted', 'Silinenler'],
            ['edited', 'Düzenlenenler'],
            ['voice', 'Sesli'],
            ['image', 'Görsel'],
            ['document', 'Belgeler'],
          ]
            .map(
              ([id, label]) =>
                `<button class="pill ${state.msgFilter === id ? 'active' : ''}" data-mfilter="${id}">${label}</button>`
            )
            .join('')}
        </div>
        <div class="msg-feed">${msgsHtml}</div>
      </section>
    </div>
  `;
}

function renderReminders() {
  const defaultWhen = toLocalInputValue(Date.now() + 60 * 60 * 1000);
  const filtered =
    state.reminderFilter === 'all'
      ? state.reminders
      : state.reminders.filter((r) => r.status === state.reminderFilter);

  const chatOptions = state.chats
    .map((c) => `<option value="${esc(c.jid)}">${esc(c.name)} (${esc(c.jid)})</option>`)
    .join('');

  return `
    <section class="card">
      <div class="card-head">
        <h2>Yeni Zamanlanmış Hatırlatma Planla</h2>
        <span class="tag green">Otomatik WhatsApp Gönderimi</span>
      </div>
      <form id="reminder-form" class="form-grid">
        <div class="field">
          <label for="rem-chat-pick">Kayıtlı Sohbetten Seç (İsteğe bağlı)</label>
          <select id="rem-chat-pick">
            <option value="">— Manuel numara / JID gir —</option>
            ${chatOptions}
          </select>
        </div>
        <div class="field">
          <label for="rem-recipient">Alıcı Telefon veya JID</label>
          <input type="text" id="rem-recipient" placeholder="905551112233 veya 0555..." value="${esc(state.reminderDraft.recipientJid)}" required />
        </div>
        <div class="field">
          <label for="rem-when">Gönderim Tarihi & Saati</label>
          <input type="datetime-local" id="rem-when" value="${defaultWhen}" required />
        </div>
        <div class="field">
          <label for="rem-recurrence">Tekrarlama</label>
          <select id="rem-recurrence">
            <option value="none">Tek Seferlik</option>
            <option value="daily">Her Gün</option>
            <option value="weekly">Her Hafta</option>
          </select>
        </div>
        <div class="field span-2">
          <label for="rem-message">Hatırlatma Mesajı</label>
          <textarea id="rem-message" placeholder="Örn: Yarınki toplantı 14:00’te başlayacak, sunumu unutmayın!" required>${esc(state.reminderDraft.message)}</textarea>
        </div>
        <div class="field span-2" style="flex-direction:row; justify-content:flex-end;">
          <button type="submit" class="btn primary">Hatırlatmayı Planla</button>
        </div>
      </form>
    </section>

    <section class="card">
      <div class="card-head">
        <h2>Planlanan & Gönderilen Mesajlar</h2>
        <div class="toolbar" style="margin:0;">
          ${[
            ['pending', 'Bekleyenler'],
            ['sent', 'Gönderilenler'],
            ['cancelled', 'İptal'],
            ['all', 'Tümü'],
          ]
            .map(
              ([id, label]) =>
                `<button class="pill ${state.reminderFilter === id ? 'active' : ''}" data-rfilter="${id}">${label}</button>`
            )
            .join('')}
        </div>
      </div>
      ${
        filtered.length === 0
          ? '<div class="empty-state">Bu filtrede hatırlatma mesajı bulunmuyor.</div>'
          : `<div class="list">${filtered
              .map((r) => {
                const badgeClass =
                  r.status === 'pending'
                    ? 'warn'
                    : r.status === 'sent'
                      ? 'green'
                      : r.status === 'failed'
                        ? 'danger'
                        : '';
                const statusLabel = {
                  pending: 'Bekliyor',
                  sent: 'Gönderildi',
                  failed: 'Hata',
                  cancelled: 'İptal',
                }[r.status] || r.status;
                const recLabel =
                  r.recurrence === 'daily'
                    ? 'Günlük'
                    : r.recurrence === 'weekly'
                      ? 'Haftalık'
                      : 'Tek sefer';
                return `
                  <div class="row-item">
                    <div class="row-body">
                      <div class="row-title">
                        ${esc(r.recipientName)}
                        <span class="tag ${badgeClass}">${statusLabel}</span>
                        <span class="tag info">${recLabel}</span>
                      </div>
                      <div class="row-text">${esc(r.message)}</div>
                      <div class="row-meta">Planlanan: ${esc(fmtDate(r.scheduledFor))}${r.sentAt ? ` · Gönderildi: ${esc(fmtDate(r.sentAt))}` : ''} · ID: <span class="mono">${esc(r.id)}</span>${r.lastError ? ` · Hata: ${esc(r.lastError)}` : ''}</div>
                    </div>
                    <div class="row-actions">
                      ${
                        r.status === 'pending'
                          ? `<button class="btn sm primary" data-rem-send="${esc(r.id)}">Şimdi Gönder</button>
                             <button class="btn sm ghost" data-rem-cancel="${esc(r.id)}">İptal</button>`
                          : ''
                      }
                      <button class="btn sm danger" data-rem-del="${esc(r.id)}">Sil</button>
                    </div>
                  </div>`;
              })
              .join('')}</div>`
      }
    </section>
  `;
}

function renderTranscripts() {
  return `
    <section class="card">
      <div class="card-head">
        <h2>Sesli Mesaj Transkriptleri</h2>
        <span class="muted">${state.transcripts.length} kayıt</span>
      </div>
      ${
        state.transcripts.length === 0
          ? '<div class="empty-state">Henüz yazıya çevrilen sesli mesaj yok.</div>'
          : `<div class="list">${state.transcripts
              .map(
                (t) => `
                <div class="row-item" style="flex-direction:column;">
                  <div class="row-title">
                    ${esc(t.senderName)}
                    <span class="tag info">${esc(t.chatName)}</span>
                    ${t.durationSec ? `<span class="tag">${t.durationSec} sn</span>` : ''}
                    <span class="tag green">${esc(t.provider === 'gemini' ? t.model : 'Bekliyor')}</span>
                  </div>
                  <div class="row-text"><strong>Özet:</strong> ${esc(t.summary)}</div>
                  <div class="row-text" style="color:var(--ink-muted);"><strong>Tam Metin:</strong> ${esc(t.transcript)}</div>
                  ${t.actionItems?.length ? `<div class="row-meta"><strong>Yapılacaklar:</strong> ${t.actionItems.map((a) => esc(a)).join(' · ')}</div>` : ''}
                  ${t.audioUrl ? `<audio controls preload="none" src="${esc(t.audioUrl)}" style="margin-top:6px; max-width:340px;"></audio>` : ''}
                </div>`
              )
              .join('')}</div>`
      }
    </section>
  `;
}

function renderSummaries() {
  const chatOptions = state.chats
    .map((c) => `<option value="${esc(c.jid)}">${esc(c.name)}</option>`)
    .join('');

  return `
    <div class="grid-2">
      <section class="card">
        <div class="card-head"><h2>Yeni AI Özeti Oluştur</h2></div>
        <form id="summary-form" class="form-grid">
          <div class="field">
            <label for="sum-scope">Kapsam</label>
            <select id="sum-scope">
              <option value="all">Tüm Mesajlar</option>
              <option value="group">Sadece Gruplar</option>
              <option value="chat">Seçili Sohbet</option>
            </select>
          </div>
          <div class="field">
            <label for="sum-hours">Zaman Aralığı (Saat)</label>
            <input type="number" id="sum-hours" min="1" max="168" value="24" />
          </div>
          <div class="field span-2">
            <label for="sum-chat">Sohbet (Kapsam "Seçili Sohbet" ise)</label>
            <select id="sum-chat">
              <option value="">— Seçiniz —</option>
              ${chatOptions}
            </select>
          </div>
          <div class="field span-2" style="flex-direction:row; justify-content:space-between; align-items:center;">
            <label style="display:flex; align-items:center; gap:6px; font-weight:500;">
              <input type="checkbox" id="sum-deliver" /> Kendine Not / Telegram / Webhook ile gönder
            </label>
            <button type="submit" class="btn primary">Özeti Üret</button>
          </div>
        </form>
      </section>

      <section class="card">
        <div class="card-head"><h2>Mesajlarıma Sor (Gemini AI)</h2></div>
        <form id="ask-form" class="list">
          <textarea id="ask-input" placeholder="Örn: Ahmet son mesajında benden ne istedi? veya Bugün toplantı saat kaçta?" required></textarea>
          <button type="submit" class="btn primary" style="align-self:flex-end;">Sor</button>
        </form>
        ${state.lastQa ? `<div class="ai-answer"><strong>Soru:</strong> ${esc(state.lastQa.question)}\n\n${esc(state.lastQa.answer)}</div>` : ''}
      </section>
    </div>

    <section class="card">
      <div class="card-head"><h2>Oluşturulan Özetler</h2></div>
      ${
        state.summaries.length === 0
          ? '<div class="empty-state">Henüz özet üretilmedi.</div>'
          : `<div class="list">${state.summaries
              .map(
                (s) => `
                <div class="row-item" style="flex-direction:column;">
                  <div class="row-title">${esc(s.title)} <span class="tag green">${s.messageCount} mesaj</span> <span class="tag">${esc(s.provider)}</span></div>
                  <div class="row-text">${esc(s.content)}</div>
                  ${s.highlights?.length ? `<div class="row-meta"><strong>Öne Çıkanlar:</strong> ${s.highlights.map(esc).join(' · ')}</div>` : ''}
                  ${s.actionItems?.length ? `<div class="row-meta"><strong>Yapılacaklar:</strong> ${s.actionItems.map(esc).join(' · ')}</div>` : ''}
                  <div class="row-meta">${esc(fmtDate(s.createdAt))}</div>
                </div>`
              )
              .join('')}</div>`
      }
    </section>
  `;
}

function renderTasks() {
  return `
    <section class="card">
      <div class="card-head"><h2>Yeni Görev Ekle</h2></div>
      <form id="task-form" class="form-grid">
        <div class="field span-2">
          <label for="task-title">Görev</label>
          <input type="text" id="task-title" placeholder="Örn: Faturayı muhasebeye ilet" required />
        </div>
        <div class="field">
          <label for="task-due">Son Tarih (İsteğe bağlı)</label>
          <input type="text" id="task-due" placeholder="Yarın 14:00" />
        </div>
        <div class="field">
          <label for="task-prio">Öncelik</label>
          <select id="task-prio">
            <option value="low">Düşük</option>
            <option value="medium" selected>Orta</option>
            <option value="high">Yüksek</option>
          </select>
        </div>
        <div class="field span-2" style="flex-direction:row; justify-content:flex-end;">
          <button type="submit" class="btn primary">Görev Ekle</button>
        </div>
      </form>
    </section>

    <section class="card">
      <div class="card-head"><h2>Görev Listesi (${state.tasks.length})</h2></div>
      ${
        state.tasks.length === 0
          ? '<div class="empty-state">Görev listesi boş.</div>'
          : `<div class="list">${state.tasks
              .map(
                (t) => `
                <div class="row-item">
                  <div class="row-body">
                    <div class="row-title" style="${t.status === 'done' ? 'text-decoration:line-through;opacity:.65;' : ''}">
                      ${esc(t.title)}
                      <span class="tag ${t.priority === 'high' ? 'danger' : t.priority === 'medium' ? 'warn' : ''}">${esc(t.priority)}</span>
                      <span class="tag">${esc(t.createdBy)}</span>
                    </div>
                    <div class="row-meta">${t.dueDate ? `Son: ${esc(t.dueDate)} · ` : ''}${t.sourceChatName ? `Kaynak: ${esc(t.sourceChatName)}` : 'Manuel'}</div>
                  </div>
                  <div class="row-actions">
                    <button class="btn sm ghost" data-task-rem="${esc(t.id)}">Hatırlatmaya Çevir</button>
                    <button class="btn sm ${t.status === 'done' ? 'ghost' : 'primary'}" data-task-toggle="${esc(t.id)}" data-status="${esc(t.status)}">${t.status === 'done' ? 'Geri Al' : 'Tamamla'}</button>
                    <button class="btn sm danger" data-task-del="${esc(t.id)}">Sil</button>
                  </div>
                </div>`
              )
              .join('')}</div>`
      }
    </section>
  `;
}

function renderAlerts() {
  return `
    <div class="grid-2">
      <section class="card">
        <div class="card-head"><h2>Yakalanan Uyarılar</h2></div>
        ${
          state.alerts.length === 0
            ? '<div class="empty-state">Henüz eşleşen uyarı yok.</div>'
            : `<div class="list">${state.alerts
                .map(
                  (a) => `
                  <div class="row-item">
                    <div class="row-body">
                      <div class="row-title">${esc(a.ruleName)} <span class="tag ${a.severity === 'urgent' || a.severity === 'high' ? 'danger' : 'warn'}">${esc(a.severity)}</span>${a.acknowledged ? ' <span class="tag">Okundu</span>' : ''}</div>
                      <div class="row-text">${esc(a.excerpt)}</div>
                      <div class="row-meta">${esc(a.chatName)} · ${esc(a.senderName)} · Eşleşen: <code>${esc(a.matchedValue)}</code></div>
                    </div>
                    ${a.acknowledged ? '' : `<button class="btn sm ghost" data-alert-ack="${esc(a.id)}">Okundu</button>`}
                  </div>`
                )
                .join('')}</div>`
        }
      </section>

      <section class="card">
        <div class="card-head"><h2>Yeni Kural Ekle</h2></div>
        <form id="rule-form" class="form-grid">
          <div class="field">
            <label for="rule-name">Kural Adı</label>
            <input type="text" id="rule-name" placeholder="Örn: Müşteri Acil" required />
          </div>
          <div class="field">
            <label for="rule-type">Eşleşme Tipi</label>
            <select id="rule-type">
              <option value="contains">İçerir</option>
              <option value="regex">Regex</option>
              <option value="sender">Gönderen</option>
              <option value="exact">Tam Eşleşme</option>
            </select>
          </div>
          <div class="field">
            <label for="rule-pattern">Kelime / Desen</label>
            <input type="text" id="rule-pattern" placeholder="acil|hemen|fatura" required />
          </div>
          <div class="field">
            <label for="rule-sev">Önem</label>
            <select id="rule-sev">
              <option value="medium">Orta</option>
              <option value="high">Yüksek</option>
              <option value="urgent">Acil</option>
              <option value="low">Düşük</option>
            </select>
          </div>
          <div class="field span-2" style="flex-direction:row; gap:14px; flex-wrap:wrap;">
            <label><input type="checkbox" id="rule-self" checked /> Kendine Not</label>
            <label><input type="checkbox" id="rule-tg" /> Telegram</label>
            <label><input type="checkbox" id="rule-wh" /> Webhook</label>
            <label><input type="checkbox" id="rule-task" /> Otomatik Görev</label>
          </div>
          <div class="field span-2" style="flex-direction:row; justify-content:flex-end;">
            <button type="submit" class="btn primary">Kuralı Kaydet</button>
          </div>
        </form>
      </section>
    </div>

    <section class="card">
      <div class="card-head"><h2>Tanımlı Kurallar (${state.rules.length})</h2></div>
      <div class="list">
        ${state.rules
          .map(
            (r) => `
            <div class="row-item">
              <div class="row-body">
                <div class="row-title">${esc(r.name)} <span class="tag ${r.enabled ? 'green' : ''}">${r.enabled ? 'Aktif' : 'Pasif'}</span> <span class="tag">${esc(r.matchType)}</span></div>
                <div class="row-meta">Desen: <code>${esc(r.pattern)}</code> · ${r.hitCount} eşleşme</div>
              </div>
              <div class="row-actions">
                <button class="btn sm ghost" data-rule-toggle="${esc(r.id)}" data-enabled="${r.enabled}">${r.enabled ? 'Pasifleştir' : 'Aktifleştir'}</button>
                <button class="btn sm danger" data-rule-del="${esc(r.id)}">Sil</button>
              </div>
            </div>`
          )
          .join('')}
      </div>
    </section>
  `;
}

function renderMedia() {
  return `
    <section class="card">
      <div class="card-head">
        <h2>Medya Arşivi</h2>
        <span class="muted">${state.media.length} dosya</span>
      </div>
      ${
        state.media.length === 0
          ? '<div class="empty-state">Henüz arşivlenmiş fotoğraf, video, ses veya belge yok.</div>'
          : `<div class="grid-3">${state.media
              .map(
                (m) => `
                <div class="card" style="padding:12px;">
                  <div class="row-title">${esc(m.fileName)} <span class="tag info">${esc(m.kind)}</span></div>
                  <div class="row-meta">${esc(m.chatName)} · ${Math.round((m.sizeBytes || 0) / 1024)} KB · ${esc(m.storageProvider)}</div>
                  ${m.aiAnalysis ? `<p class="row-text" style="font-size:12px;">${esc(m.aiAnalysis)}</p>` : ''}
                  ${m.url ? `<a class="btn sm ghost" href="${esc(m.url)}" target="_blank" rel="noopener" style="margin-top:8px;">Aç / İndir</a>` : ''}
                </div>`
              )
              .join('')}</div>`
      }
    </section>
  `;
}

function renderSettings() {
  const cfg = state.settings || {};
  return `
    <form id="settings-form" class="card">
      <div class="card-head">
        <h2>Ajan, Gizlilik ve Otomasyon Ayarları</h2>
        <button type="submit" class="btn primary">Ayarları Kaydet</button>
      </div>
      <div class="form-grid">
        <div class="field">
          <label for="set-replyMode">Yanıt Modu (Güvenlik)</label>
          <select id="set-replyMode">
            <option value="read_only" ${cfg.replyMode === 'read_only' ? 'selected' : ''}>Salt Okunur (Önerilen — otomatik mesaj atmaz)</option>
            <option value="draft" ${cfg.replyMode === 'draft' ? 'selected' : ''}>Taslak Modu (Sadece Kendine Not’a öneri yazar)</option>
            <option value="auto" ${cfg.replyMode === 'auto' ? 'selected' : ''}>Otomatik Yanıt (Whitelist & sessiz saat kurallı)</option>
          </select>
        </div>
        <div class="field">
          <label for="set-quietHours">Sessiz Saatler</label>
          <input type="text" id="set-quietHours" value="${esc(cfg.quietHours || '23:00-08:00')}" />
        </div>
        <div class="field">
          <label for="set-archiveMode">Arşivleme Filtresi</label>
          <select id="set-archiveMode">
            <option value="all" ${cfg.archiveFilterMode === 'all' ? 'selected' : ''}>Tüm sohbetleri arşivle</option>
            <option value="whitelist" ${cfg.archiveFilterMode === 'whitelist' ? 'selected' : ''}>Sadece listedekileri (Whitelist)</option>
            <option value="blacklist" ${cfg.archiveFilterMode === 'blacklist' ? 'selected' : ''}>Listedekiler hariç (Blacklist)</option>
          </select>
        </div>
        <div class="field">
          <label for="set-aiMode">Gemini AI Gizlilik Filtresi</label>
          <select id="set-aiMode">
            <option value="all" ${cfg.aiFilterMode === 'all' ? 'selected' : ''}>Tüm izinli sohbetler</option>
            <option value="whitelist" ${cfg.aiFilterMode === 'whitelist' ? 'selected' : ''}>Sadece seçili sohbetler (Önerilen)</option>
            <option value="blacklist" ${cfg.aiFilterMode === 'blacklist' ? 'selected' : ''}>Listedekiler hariç</option>
          </select>
        </div>
        <div class="field">
          <label for="set-archiveList">Arşiv Liste (virgülle JID/numara)</label>
          <input type="text" id="set-archiveList" value="${esc((cfg.archiveFilterMode === 'whitelist' ? cfg.archiveWhitelist : cfg.archiveBlacklist || []).join(', '))}" />
        </div>
        <div class="field">
          <label for="set-aiList">AI Gizlilik Liste (virgülle JID/numara)</label>
          <input type="text" id="set-aiList" value="${esc((cfg.aiFilterMode === 'whitelist' ? cfg.aiWhitelist : cfg.aiBlacklist || []).join(', '))}" />
        </div>
        <div class="field">
          <label for="set-model">Gemini Ana Model</label>
          <input type="text" id="set-model" value="${esc(cfg.geminiModel || 'gemini-4-hydrogen')}" />
        </div>
        <div class="field">
          <label for="set-cron">Günlük Özet Cron</label>
          <input type="text" id="set-cron" value="${esc(cfg.dailySummaryCron || '0 21 * * *')}" />
        </div>
        <div class="field span-2">
          <label for="set-webhookUrl">Webhook URL (n8n, Make, Zapier, Discord)</label>
          <input type="url" id="set-webhookUrl" value="${esc(cfg.webhookUrl || '')}" placeholder="https://..." />
        </div>
        <div class="field span-2" style="gap:0;">
          <div class="switch-row">
            <div><strong>Zamanlanmış Hatırlatmalar</strong><div class="muted">Planlanan hatırlatma mesajlarını otomatik gönder</div></div>
            <input type="checkbox" id="set-reminders" ${cfg.remindersEnabled !== false ? 'checked' : ''} />
          </div>
          <div class="switch-row">
            <div><strong>Otomatik Sesli Mesaj Transkripsiyonu</strong><div class="muted">Gemini ücretsiz katmanı ile sesli notları yazıya çevir</div></div>
            <input type="checkbox" id="set-voice" ${cfg.autoTranscribeVoice ? 'checked' : ''} />
          </div>
          <div class="switch-row">
            <div><strong>Otomatik Görsel / PDF Analizi</strong><div class="muted">Gelen fiş/fatura/belgeleri Gemini ile çözümle</div></div>
            <input type="checkbox" id="set-mediaAi" ${cfg.autoAnalyzeMedia ? 'checked' : ''} />
          </div>
          <div class="switch-row">
            <div><strong>Otomatik Görev Çıkarma</strong><div class="muted">Tarih/görev içeren mesajlardan görev oluştur</div></div>
            <input type="checkbox" id="set-tasks" ${cfg.autoExtractTasks ? 'checked' : ''} />
          </div>
          <div class="switch-row">
            <div><strong>Kendine Not Bildirimleri</strong><div class="muted">Özet, uyarı ve silinen mesajları Kendine Not’a gönder</div></div>
            <input type="checkbox" id="set-self" ${cfg.notifySelfChat ? 'checked' : ''} />
          </div>
          <div class="switch-row">
            <div><strong>Günlük Özet Zamanlayıcısı</strong><div class="muted">Belirlenen cron saatinde otomatik özet üret</div></div>
            <input type="checkbox" id="set-daily" ${cfg.dailySummaryEnabled ? 'checked' : ''} />
          </div>
          <div class="switch-row">
            <div><strong>Webhook Bildirimleri</strong><div class="muted">Uyarı ve özetleri webhook URL’sine POST et</div></div>
            <input type="checkbox" id="set-webhook" ${cfg.webhookEnabled ? 'checked' : ''} />
          </div>
        </div>
      </div>
    </form>

    <section class="card">
      <div class="card-head"><h2>Firebase Hosting Uzak Worker Bağlantısı</h2></div>
      <form id="api-conn-form" class="form-grid">
        <div class="field">
          <label for="cfg-api-base">Worker API URL (boş bırakırsanız aynı sunucu kullanılır)</label>
          <input type="text" id="cfg-api-base" value="${esc(getApiBase())}" placeholder="https://wa-agent-xxx.run.app" />
        </div>
        <div class="field">
          <label for="cfg-api-token">DASHBOARD_TOKEN (İsteğe bağlı)</label>
          <input type="password" id="cfg-api-token" value="${esc(getToken())}" placeholder="Token girin..." />
        </div>
        <div class="field span-2" style="flex-direction:row; justify-content:flex-end;">
          <button type="submit" class="btn ghost">Bağlantıyı Güncelle</button>
        </div>
      </form>
    </section>

    <section class="card">
      <div class="card-head"><h2>Kendine Not (Self-Chat) Komut Listesi</h2></div>
      <div class="code-list">
        <div class="code-item"><code>!yardım</code> — Tüm komutları listeler</div>
        <div class="code-item"><code>!durum</code> — Bağlantı ve istatistik özeti</div>
        <div class="code-item"><code>!özet [saat|sohbet]</code> — Anlık AI özeti</div>
        <div class="code-item"><code>!son [adet]</code> — Son arşivlenen mesajlar</div>
        <div class="code-item"><code>!ara &lt;kelime&gt;</code> — Mesaj ve seslerde ara</div>
        <div class="code-item"><code>!silinen</code> — Silinen ve düzenlenen mesajlar</div>
        <div class="code-item"><code>!görev &lt;metin&gt;</code> — Yeni görev ekle</div>
        <div class="code-item"><code>!hatırlat +30dk | mesaj</code> — Kendine hatırlatma</div>
        <div class="code-item"><code>!hatırlat 90555... | 15:30 | mesaj</code> — Kişiye hatırlatma</div>
        <div class="code-item"><code>!hatırlatmalar</code> — Bekleyen hatırlatmaları listele</div>
        <div class="code-item"><code>!hatırlat-iptal &lt;id&gt;</code> — Hatırlatmayı iptal et</div>
        <div class="code-item"><code>!sor &lt;soru&gt;</code> — Arşivde Gemini’ye sor</div>
      </div>
    </section>
  `;
}

function render() {
  renderChrome();
  const root = document.getElementById('view-root');
  const map = {
    overview: renderOverview,
    chats: renderChats,
    reminders: renderReminders,
    transcripts: renderTranscripts,
    summaries: renderSummaries,
    tasks: renderTasks,
    alerts: renderAlerts,
    media: renderMedia,
    settings: renderSettings,
  };
  root.innerHTML = (map[state.view] || renderOverview)();
  bindViewEvents();
}

function bindViewEvents() {
  document.querySelectorAll('[data-go]').forEach((el) => {
    el.addEventListener('click', () => switchView(el.dataset.go));
  });

  // Chats
  document.querySelectorAll('[data-chat]').forEach((el) => {
    el.addEventListener('click', async () => {
      state.selectedChatJid = el.dataset.chat;
      await loadMessages();
      render();
    });
  });
  document.getElementById('btn-all-chats')?.addEventListener('click', async () => {
    state.selectedChatJid = '';
    await loadMessages();
    render();
  });
  document.querySelectorAll('[data-mfilter]').forEach((el) => {
    el.addEventListener('click', async () => {
      state.msgFilter = el.dataset.mfilter;
      await loadMessages();
      render();
    });
  });
  const doSearch = async () => {
    state.msgSearch = document.getElementById('msg-search')?.value || '';
    await loadMessages();
    render();
  };
  document.getElementById('btn-msg-search')?.addEventListener('click', doSearch);
  document.getElementById('msg-search')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') doSearch();
  });
  document.querySelectorAll('[data-rev]').forEach((el) => {
    el.addEventListener('click', async () => {
      const id = el.dataset.rev;
      const revs = await api(`/api/messages/${encodeURIComponent(id)}/revisions`);
      const box = document.getElementById(`rev-box-${id}`);
      if (box) {
        box.innerHTML =
          revs.length === 0
            ? '<div class="msg-rev">Kayıtlı eski sürüm bulunamadı.</div>'
            : revs
                .map(
                  (r) =>
                    `<div class="msg-rev"><strong>${r.changeType === 'delete' ? 'Silinmeden Önce' : 'Önceki Metin'} (${esc(fmtDate(r.changedAt))}):</strong> ${esc(r.previousText)}</div>`
                )
                .join('');
      }
    });
  });

  // Reminders
  document.getElementById('rem-chat-pick')?.addEventListener('change', (e) => {
    const val = e.target.value;
    if (val) document.getElementById('rem-recipient').value = val;
  });
  document.getElementById('reminder-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const recipientJid = document.getElementById('rem-recipient').value.trim();
      const when = document.getElementById('rem-when').value;
      const recurrence = document.getElementById('rem-recurrence').value;
      const message = document.getElementById('rem-message').value.trim();
      await api('/api/reminders', {
        method: 'POST',
        body: JSON.stringify({ recipientJid, scheduledFor: new Date(when).getTime(), recurrence, message }),
      });
      state.reminderDraft = { recipientJid: '', message: '' };
      toast('Hatırlatma mesajı planlandı.');
      await refreshAll();
    } catch (err) {
      toast(`Hata: ${err.message}`);
    }
  });
  document.querySelectorAll('[data-rfilter]').forEach((el) => {
    el.addEventListener('click', () => {
      state.reminderFilter = el.dataset.rfilter;
      render();
    });
  });
  document.querySelectorAll('[data-rem-send]').forEach((el) => {
    el.addEventListener('click', async () => {
      try {
        await api(`/api/reminders/${encodeURIComponent(el.dataset.remSend)}/send-now`, { method: 'POST' });
        toast('Hatırlatma şimdi gönderildi.');
        await refreshAll();
      } catch (err) {
        toast(`Hata: ${err.message}`);
      }
    });
  });
  document.querySelectorAll('[data-rem-cancel]').forEach((el) => {
    el.addEventListener('click', async () => {
      await api(`/api/reminders/${encodeURIComponent(el.dataset.remCancel)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'cancelled' }),
      });
      toast('Hatırlatma iptal edildi.');
      await refreshAll();
    });
  });
  document.querySelectorAll('[data-rem-del]').forEach((el) => {
    el.addEventListener('click', async () => {
      await api(`/api/reminders/${encodeURIComponent(el.dataset.remDel)}`, { method: 'DELETE' });
      toast('Hatırlatma silindi.');
      await refreshAll();
    });
  });

  // Summaries & Q&A
  document.getElementById('summary-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const scope = document.getElementById('sum-scope').value;
      const hours = Number(document.getElementById('sum-hours').value) || 24;
      const chatJid = document.getElementById('sum-chat').value || undefined;
      const deliver = document.getElementById('sum-deliver').checked;
      await api('/api/summarize', { method: 'POST', body: JSON.stringify({ scope, hours, chatJid, deliver }) });
      toast('Özet oluşturuldu.');
      await refreshAll();
    } catch (err) {
      toast(`Hata: ${err.message}`);
    }
  });
  document.getElementById('ask-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const question = document.getElementById('ask-input').value.trim();
      const res = await api('/api/ask', { method: 'POST', body: JSON.stringify({ question }) });
      state.lastQa = res;
      render();
    } catch (err) {
      toast(`Hata: ${err.message}`);
    }
  });

  // Tasks
  document.getElementById('task-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    await api('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({
        title: document.getElementById('task-title').value.trim(),
        dueDate: document.getElementById('task-due').value.trim() || undefined,
        priority: document.getElementById('task-prio').value,
      }),
    });
    toast('Görev eklendi.');
    await refreshAll();
  });
  document.querySelectorAll('[data-task-toggle]').forEach((el) => {
    el.addEventListener('click', async () => {
      const next = el.dataset.status === 'done' ? 'open' : 'done';
      await api(`/api/tasks/${encodeURIComponent(el.dataset.taskToggle)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: next }),
      });
      await refreshAll();
    });
  });
  document.querySelectorAll('[data-task-del]').forEach((el) => {
    el.addEventListener('click', async () => {
      await api(`/api/tasks/${encodeURIComponent(el.dataset.taskDel)}`, { method: 'DELETE' });
      await refreshAll();
    });
  });
  document.querySelectorAll('[data-task-rem]').forEach((el) => {
    el.addEventListener('click', () => {
      const task = state.tasks.find((t) => t.id === el.dataset.taskRem);
      if (!task) return;
      state.reminderDraft = {
        recipientJid: task.sourceChatJid || '',
        message: `⏰ Hatırlatma: ${task.title}`,
      };
      switchView('reminders');
    });
  });

  // Alerts & Rules
  document.querySelectorAll('[data-alert-ack]').forEach((el) => {
    el.addEventListener('click', async () => {
      await api(`/api/alerts/${encodeURIComponent(el.dataset.alertAck)}`, {
        method: 'PATCH',
        body: JSON.stringify({ acknowledged: true }),
      });
      await refreshAll();
    });
  });
  document.getElementById('rule-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    await api('/api/rules', {
      method: 'POST',
      body: JSON.stringify({
        name: document.getElementById('rule-name').value.trim(),
        matchType: document.getElementById('rule-type').value,
        pattern: document.getElementById('rule-pattern').value.trim(),
        severity: document.getElementById('rule-sev').value,
        notifySelfChat: document.getElementById('rule-self').checked,
        notifyTelegram: document.getElementById('rule-tg').checked,
        notifyWebhook: document.getElementById('rule-wh').checked,
        createTask: document.getElementById('rule-task').checked,
      }),
    });
    toast('Uyarı kuralı eklendi.');
    await refreshAll();
  });
  document.querySelectorAll('[data-rule-toggle]').forEach((el) => {
    el.addEventListener('click', async () => {
      await api(`/api/rules/${encodeURIComponent(el.dataset.ruleToggle)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: el.dataset.enabled !== 'true' }),
      });
      await refreshAll();
    });
  });
  document.querySelectorAll('[data-rule-del]').forEach((el) => {
    el.addEventListener('click', async () => {
      await api(`/api/rules/${encodeURIComponent(el.dataset.ruleDel)}`, { method: 'DELETE' });
      await refreshAll();
    });
  });

  // Settings
  document.getElementById('settings-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const archiveMode = document.getElementById('set-archiveMode').value;
    const aiMode = document.getElementById('set-aiMode').value;
    const parseList = (id) =>
      document
        .getElementById(id)
        .value.split(',')
        .map((s) => s.trim())
        .filter(Boolean);

    const patch = {
      replyMode: document.getElementById('set-replyMode').value,
      quietHours: document.getElementById('set-quietHours').value.trim(),
      archiveFilterMode: archiveMode,
      aiFilterMode: aiMode,
      geminiModel: document.getElementById('set-model').value.trim(),
      dailySummaryCron: document.getElementById('set-cron').value.trim(),
      webhookUrl: document.getElementById('set-webhookUrl').value.trim(),
      remindersEnabled: document.getElementById('set-reminders').checked,
      autoTranscribeVoice: document.getElementById('set-voice').checked,
      autoAnalyzeMedia: document.getElementById('set-mediaAi').checked,
      autoExtractTasks: document.getElementById('set-tasks').checked,
      notifySelfChat: document.getElementById('set-self').checked,
      dailySummaryEnabled: document.getElementById('set-daily').checked,
      webhookEnabled: document.getElementById('set-webhook').checked,
    };
    if (archiveMode === 'whitelist') patch.archiveWhitelist = parseList('set-archiveList');
    if (archiveMode === 'blacklist') patch.archiveBlacklist = parseList('set-archiveList');
    if (aiMode === 'whitelist') patch.aiWhitelist = parseList('set-aiList');
    if (aiMode === 'blacklist') patch.aiBlacklist = parseList('set-aiList');

    await api('/api/settings', { method: 'PATCH', body: JSON.stringify(patch) });
    toast('Ayarlar kaydedildi.');
    await refreshAll();
  });

  document.getElementById('api-conn-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    localStorage.setItem('wa_api_base', document.getElementById('cfg-api-base').value.trim());
    localStorage.setItem('wa_dashboard_token', document.getElementById('cfg-api-token').value.trim());
    toast('API bağlantısı güncellendi, yenileniyor...');
    await refreshAll();
  });
}

async function loadMessages() {
  const params = new URLSearchParams({ limit: '100' });
  if (state.selectedChatJid) params.set('chatJid', state.selectedChatJid);
  if (state.msgSearch) params.set('search', state.msgSearch);
  if (state.msgFilter === 'deleted') params.set('onlyDeleted', 'true');
  else if (state.msgFilter === 'edited') params.set('onlyEdited', 'true');
  else if (state.msgFilter !== 'all') params.set('kind', state.msgFilter);
  state.messages = await api(`/api/messages?${params.toString()}`);
}

async function refreshAll() {
  try {
    const [statusRes, chats, transcripts, summaries, tasks, reminders, alerts, rules, media] =
      await Promise.all([
        api('/api/status'),
        api('/api/chats'),
        api('/api/transcripts'),
        api('/api/summaries'),
        api('/api/tasks'),
        api('/api/reminders'),
        api('/api/alerts'),
        api('/api/rules'),
        api('/api/media'),
      ]);
    state.status = statusRes.state;
    state.stats = statusRes.stats;
    state.settings = statusRes.settings;
    state.chats = chats;
    state.transcripts = transcripts;
    state.summaries = summaries;
    state.tasks = tasks;
    state.reminders = reminders;
    state.alerts = alerts;
    state.rules = rules;
    state.media = media;
    await loadMessages();
    render();
  } catch (err) {
    toast(`Veri alınamadı: ${err.message}`);
  }
}

function switchView(view) {
  state.view = view;
  document.getElementById('sidebar').classList.remove('open');
  render();
}

function connectStream() {
  try {
    const token = getToken();
    const url = `${getApiBase()}/api/stream${token ? `?token=${encodeURIComponent(token)}` : ''}`;
    const es = new EventSource(url);
    es.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data.type && data.type !== 'ping') {
          void refreshAll();
        }
      } catch {
        // ignore malformed event
      }
    };
  } catch {
    // ignore SSE init error
  }
}

// Theme init
const savedTheme = localStorage.getItem('wa_theme') || 'light';
document.documentElement.dataset.theme = savedTheme;
const themeBtn = document.getElementById('btn-theme-toggle');
themeBtn.textContent = savedTheme === 'dark' ? 'Açık Tema' : 'Koyu Tema';
themeBtn.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('wa_theme', next);
  themeBtn.textContent = next === 'dark' ? 'Açık Tema' : 'Koyu Tema';
});

document.getElementById('btn-pause-toggle').addEventListener('click', async () => {
  const next = !state.settings?.paused;
  await api('/api/settings', { method: 'PATCH', body: JSON.stringify({ paused: next }) });
  toast(next ? 'Ajan duraklatıldı.' : 'Ajan dinlemeye devam ediyor.');
  await refreshAll();
});

document.getElementById('btn-quick-summary').addEventListener('click', async () => {
  try {
    await api('/api/summarize', { method: 'POST', body: JSON.stringify({ hours: 24, scope: 'all' }) });
    toast('Günlük özet oluşturuldu.');
    await refreshAll();
    switchView('summaries');
  } catch (err) {
    toast(`Hata: ${err.message}`);
  }
});

document.getElementById('mobile-menu-btn').addEventListener('click', () => {
  document.getElementById('sidebar').classList.toggle('open');
});

document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
});

refreshAll();
connectStream();
