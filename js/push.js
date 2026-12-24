// Notifiche push "vere" tramite ntfy (https://ntfy.sh): la camera pubblica un messaggio su un
// topic con un semplice POST; l'app ntfy (Android/iPhone) iscritta al topic lo mostra come
// notifica di sistema anche con il browser chiuso. Nessun server nostro. Il nome del topic è il
// segreto: lungo e casuale.

export const DEFAULT_NTFY_SERVER = 'https://ntfy.sh';
const TOPIC_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'; // senza caratteri ambigui

export function randomTopic(length = 20) {
  const bytes = new Uint8Array(length);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < length; i++) bytes[i] = Math.floor(Math.random() * 256);
  let out = 'bm-';
  for (let i = 0; i < length; i++) out += TOPIC_ALPHABET[bytes[i] % TOPIC_ALPHABET.length];
  return out;
}

export function normalizeServer(url) {
  const s = String(url || '').trim().replace(/\/+$/, '');
  if (!s) return DEFAULT_NTFY_SERVER;
  return /^https?:\/\//i.test(s) ? s : `https://${s}`;
}

export function isValidTopic(topic) {
  return /^[A-Za-z0-9_-]{1,64}$/.test(String(topic || ''));
}

export function normalizePush(input) {
  const p = input && typeof input === 'object' ? input : {};
  const lvl = (v, d) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(3, Math.max(1, n)) : d;
  };
  return {
    enabled: p.enabled === true,
    server: normalizeServer(p.server),
    topic: isValidTopic(p.topic) ? p.topic : '',
    motionLevel: lvl(p.motionLevel, 2),
    cryLevel: lvl(p.cryLevel, 2),
    battery: p.battery !== false,
  };
}

export function subscribeLink(cfg) {
  const p = normalizePush(cfg);
  return p.topic ? `${p.server}/${p.topic}` : '';
}

/** URL di pubblicazione con i metadati in query string (niente intestazioni custom = niente preflight). */
export function publishUrl(cfg, { title, priority, tags, click } = {}) {
  const p = normalizePush(cfg);
  const params = new URLSearchParams();
  if (title) params.set('title', title);
  if (priority) params.set('priority', String(priority));
  if (tags?.length) params.set('tags', tags.join(','));
  if (click) params.set('click', click);
  const q = params.toString();
  return `${p.server}/${p.topic}${q ? `?${q}` : ''}`;
}

/** Testo, priorità (1..5) e tag ntfy per un avviso. */
export function pushMessageFor(type, level, cameraName = 'Camera', extra = {}) {
  const name = cameraName || 'Camera';
  if (type === 'cry') {
    const labels = ['', 'Rumore', 'Lamento', 'Pianto'];
    return { title: `${labels[level] || 'Pianto'} · ${name}`, message: level >= 3 ? 'Il bambino sta piangendo.' : 'Si sente il bambino.', priority: level >= 3 ? 5 : 4, tags: ['sob'] };
  }
  if (type === 'motion') {
    const labels = ['', 'Movimento leggero', 'Movimento', 'Movimento intenso'];
    return { title: `${labels[level] || 'Movimento'} · ${name}`, message: level >= 3 ? 'Il bambino si muove molto.' : 'Il bambino si sta muovendo.', priority: level >= 3 ? 4 : 3, tags: ['running'] };
  }
  if (type === 'battery') {
    return { title: `Batteria camera al ${extra.level ?? '?'}%`, message: `${name}: mettila in carica.`, priority: 4, tags: ['battery'] };
  }
  if (type === 'stopped') {
    return { title: `Monitoraggio fermato · ${name}`, message: 'La camera non sta più sorvegliando.', priority: 3, tags: ['octagonal_sign'] };
  }
  return { title: `Baby Monitor · ${name}`, message: extra.message || 'Notifica di prova: funziona!', priority: 3, tags: ['white_check_mark'] };
}

/** Invia il messaggio. Restituisce true se il server ha accettato. */
export async function sendNtfy(cfg, { title, message, priority = 3, tags = [], click } = {}) {
  const p = normalizePush(cfg);
  if (!p.topic) throw new Error('Topic ntfy mancante');
  const res = await fetch(publishUrl(p, { title, priority, tags, click }), {
    method: 'POST',
    body: message || title || 'Baby Monitor',
    // text/plain: richiesta "semplice", nessun preflight CORS
    headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
  });
  if (!res.ok) throw new Error(`ntfy ha risposto ${res.status}`);
  return true;
}

/** URL del visualizzatore da aprire toccando la notifica. */
export function viewerClickUrl() {
  if (typeof location === 'undefined') return '';
  return `${location.origin}${location.pathname}#/viewer`;
}
