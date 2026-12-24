// Piccoli helper DOM senza dipendenze.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

const TOAST_MS = { ok: 2200, info: 3000, error: 5000 };
const TOAST_MAX = 2;

/** Avviso a comparsa: al massimo due visibili (i nuovi scalzano i vecchi), tocco per chiudere. */
export function toast(message, type = 'info', ms) {
  const host = document.getElementById('toasts');
  if (!host) return;
  const duration = ms || TOAST_MS[type] || TOAST_MS.info;
  while (host.children.length >= TOAST_MAX) host.firstElementChild.remove();
  const el = document.createElement('button');
  el.type = 'button';
  el.className = `toast ${type}`;
  el.textContent = message;
  el.setAttribute('aria-label', `${message}. Tocca per chiudere`);
  const close = () => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 300);
  };
  el.addEventListener('click', close);
  host.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(close, duration);
}

/** Throttle con chiamata iniziale immediata e chiamata finale garantita. */
export function throttle(fn, wait) {
  let last = 0;
  let timer = null;
  let pending = null;
  const invoke = () => {
    last = Date.now();
    timer = null;
    const args = pending;
    pending = null;
    fn(...args);
  };
  const wrapped = (...args) => {
    pending = args;
    const remaining = wait - (Date.now() - last);
    if (remaining <= 0) {
      if (timer) clearTimeout(timer);
      invoke();
    } else if (!timer) {
      timer = setTimeout(invoke, remaining);
    }
  };
  wrapped.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    pending = null;
  };
  return wrapped;
}

export function formatTime(ms) {
  if (!ms) return '--:--:--';
  return new Date(ms).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/** Durata in HH:MM:SS (o MM:SS sotto l'ora). */
export function formatDuration(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const two = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${two(m)}:${two(sec)}` : `${two(m)}:${two(sec)}`;
}

/** Durata leggibile: "42 min", "1 h 05 min", "meno di un minuto". */
export function formatDurationWords(ms) {
  const minutes = Math.round((Number(ms) || 0) / 60000);
  if (minutes < 1) return 'meno di un minuto';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return `${h} h ${String(m).padStart(2, '0')} min`;
}

export const EVENT_TYPE_LABELS = { motion: '🏃 Movimento', cry: '🔊 Pianto', nap: '😴 Riposino' };

/** Riga di un evento (camera e visualizzatore condividono il formato). */
export function eventRowHtml(e, at, now = Date.now()) {
  const type = EVENT_TYPE_LABELS[e.type] || e.type;
  const detail = e.type === 'nap' ? escapeHtml(e.label || '') : `${escapeHtml(e.label || '')} (liv. ${e.level})`;
  const ago = now - at;
  const rel = ago >= 0 && ago < 3600000 ? ` <span class="ev-ago">· ${formatAgo(at, now)}</span>` : '';
  return `<li data-level="${e.level || 0}"><span class="ev-time">${formatTime(at)}${rel}</span>
    <span class="ev-type">${type}</span>
    <span class="ev-label">${detail}</span></li>`;
}

/** Etichetta del giorno: "Oggi", "Ieri" o la data. */
export function dayLabel(ms, now = Date.now()) {
  const d = new Date(ms);
  const n = new Date(now);
  const startOf = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOf(n) - startOf(d)) / 86400000);
  if (diffDays === 0) return 'Oggi';
  if (diffDays === 1) return 'Ieri';
  return d.toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' });
}

/** Raggruppa eventi (già ordinati dal più recente) per giorno: [{ label, events }]. */
export function groupEventsByDay(events, getTime, now = Date.now()) {
  const groups = [];
  for (const e of events) {
    const at = getTime(e);
    const label = dayLabel(at, now);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.events.push(e);
    else groups.push({ label, events: [e] });
  }
  return groups;
}

/** Elenco eventi con separatori per giorno. */
export function eventListHtml(events, getTime, now = Date.now()) {
  if (!events.length) return '<li class="muted">Nessun evento.</li>';
  return groupEventsByDay(events, getTime, now).map((g) => (
    `<li class="ev-day">${escapeHtml(g.label)}</li>` + g.events.map((e) => eventRowHtml(e, getTime(e), now)).join('')
  )).join('');
}

export function formatAgo(ms, now = Date.now()) {
  if (!ms) return 'mai';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 5) return 'adesso';
  if (s < 60) return `${s} s fa`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min fa`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h fa`;
  return new Date(ms).toLocaleDateString('it-IT');
}

export function levelBarHtml(id) {
  return `<div class="level-bar" id="${id}" data-level="0" role="meter" aria-valuemin="0" aria-valuemax="3" aria-valuenow="0">
    <span class="seg" data-seg="1"></span><span class="seg" data-seg="2"></span><span class="seg" data-seg="3"></span>
  </div>`;
}

export function setLevel(barEl, labelEl, level, labels) {
  const lv = Math.max(0, Math.min(3, Number(level) || 0));
  if (barEl) {
    barEl.dataset.level = String(lv);
    barEl.setAttribute('aria-valuenow', String(lv));
    $$('.seg', barEl).forEach((seg) => seg.classList.toggle('on', Number(seg.dataset.seg) <= lv));
  }
  if (labelEl) {
    labelEl.textContent = labels[lv];
    labelEl.dataset.level = String(lv);
  }
}

export function setMeter(el, pct) {
  if (!el) return;
  el.style.width = `${Math.max(0, Math.min(100, Number(pct) || 0))}%`;
}

export function levelCardHtml(prefix, title, icon) {
  return `<button type="button" class="panel level-card" id="${prefix}-card" data-level="0" aria-expanded="false" title="Tocca per i dettagli">
    <div class="level-head"><span class="level-icon" aria-hidden="true">${icon}</span><h3>${title}</h3><span class="level-more" aria-hidden="true">ⓘ</span></div>
    <div class="level-label" id="${prefix}-label" data-level="0">—</div>
    ${levelBarHtml(`${prefix}-bar`)}
    <div class="meter"><div class="meter-fill" id="${prefix}-meter"></div></div>
    <small class="muted level-details" id="${prefix}-score">—</small>
  </button>`;
}

/** I dettagli tecnici dei riquadri compaiono solo toccando il riquadro (stato condiviso tra i due). */
export function bindLevelDetails(root) {
  const cards = $$('.level-card', root);
  let open = false;
  try {
    open = localStorage.getItem('babymonitor.levelDetails') === '1';
  } catch {
    /* ignora */
  }
  const apply = () => cards.forEach((c) => {
    c.classList.toggle('details-open', open);
    c.setAttribute('aria-expanded', String(open));
  });
  cards.forEach((c) => c.addEventListener('click', () => {
    open = !open;
    try {
      localStorage.setItem('babymonitor.levelDetails', open ? '1' : '0');
    } catch {
      /* ignora */
    }
    apply();
  }));
  apply();
}

/** Pagina secondaria (eventi, impostazioni) che si apre sopra la vista principale senza smontarla. */
export function subpageHtml(id, title, backHref, bodyHtml) {
  return `<div class="subpage" id="${id}" hidden>
    <div class="subpage-inner">
      <div class="subpage-head">
        <a class="btn small" href="${backHref}">← Indietro</a>
        <h2>${title}</h2>
      </div>
      ${bodyHtml}
    </div>
  </div>`;
}

/** Istruzioni per iscriversi a un topic ntfy, condivise tra camera e visualizzatore. */
export function ntfySubscribeHtml(link, topic, server) {
  return `<ol class="steps small">
    <li>Installa l'app <b>ntfy</b> sul telefono che deve ricevere le notifiche
      (<a href="https://play.google.com/store/apps/details?id=io.heckel.ntfy" target="_blank" rel="noopener">Android</a> ·
      <a href="https://apps.apple.com/app/ntfy/id1625396347" target="_blank" rel="noopener">iPhone</a>).</li>
    <li>Nell'app tocca <b>+ Iscriviti a un topic</b> e inserisci <code class="topic-code">${escapeHtml(topic)}</code>${server !== 'https://ntfy.sh' ? ` sul server <code>${escapeHtml(server)}</code>` : ''},
      oppure apri <a href="${escapeHtml(link)}" target="_blank" rel="noopener">${escapeHtml(link)}</a> dal telefono.</li>
    <li>Nelle impostazioni del topic in ntfy puoi attivare un suono dedicato e la priorità che ignora "Non disturbare".</li>
  </ol>`;
}

/** Scheda Aspetto comune alle pagine Impostazioni: tema. */
export function appearanceCardHtml(theme) {
  const opt = (v, label) => `<option value="${v}" ${theme === v ? 'selected' : ''}>${label}</option>`;
  return `<div class="card" id="appearance-card">
    <h3 class="section-title">🎨 Aspetto</h3>
    <label>Tema
      <select id="theme-select">${opt('auto', 'Automatico (come il sistema)')}${opt('dark', 'Scuro')}${opt('light', 'Chiaro')}</select>
    </label>
    <p class="muted small">Di notte il tema scuro riduce la luce dello schermo.</p>
  </div>`;
}

/** Scheda Account comune alle pagine Impostazioni: email, cambio ruolo, uscita. */
export function accountCardHtml(email) {
  return `<div class="card" id="account-card">
    <h3 class="section-title">👤 Account</h3>
    <p class="muted small">Connesso come <b>${escapeHtml(email || '')}</b>. Lo stesso account va usato su tutti i dispositivi.</p>
    <div class="actions">
      <a class="btn" href="#/home">🔁 Cambia ruolo</a>
      <button id="btn-logout" class="btn">Esci</button>
    </div>
  </div>`;
}

export function showSubpage(root, id) {
  let shown = false;
  $$('.subpage', root).forEach((el) => {
    const on = el.id === id;
    el.hidden = !on;
    if (on) {
      shown = true;
      el.scrollTop = 0;
    }
  });
  document.body.classList.toggle('subpage-open', shown);
}
