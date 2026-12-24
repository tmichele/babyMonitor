// Test end-to-end in Chromium con camera/microfono simulati e Firebase finto (vedi
// fake-firebase.js). Richiede Playwright: `npm i -D playwright` oppure una installazione
// globale (usa PLAYWRIGHT_PATH per indicare la cartella del pacchetto).
//   node test/e2e/run.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FAKE = path.join(ROOT, 'test/e2e/fake-firebase.js');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.json': 'application/json',
};

async function loadPlaywright() {
  const candidates = [process.env.PLAYWRIGHT_PATH, path.join(ROOT, 'node_modules/playwright')];
  try {
    candidates.push(path.join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'playwright'));
  } catch {
    /* npm non disponibile */
  }
  for (const dir of candidates) {
    if (dir && existsSync(path.join(dir, 'index.mjs'))) return import(pathToFileURL(path.join(dir, 'index.mjs')).href);
  }
  throw new Error('Playwright non trovato: npm i -D playwright');
}

function startServer() {
  const server = createServer(async (req, res) => {
    let urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (urlPath === '/') urlPath = '/index.html';
    const file = path.join(ROOT, urlPath);
    if (!file.startsWith(ROOT)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404).end('not found');
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

const SHOTS = process.env.E2E_SCREENSHOTS; // cartella in cui salvare gli screenshot (opzionale)
async function shot(page, name) {
  if (!SHOTS) return;
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}

// Apre (sub = 'settings' | 'events') o chiude (sub = '') la sottopagina della vista `main`.
async function goSub(page, main, sub) {
  await page.evaluate(([m, s]) => { location.hash = s ? `#/${m}/${s}` : `#/${m}`; }, [main, sub]);
  if (sub) await page.waitForSelector(`#sub-${sub}:not([hidden])`);
  else await page.waitForFunction(() => !document.body.classList.contains('subpage-open'));
}

const failures = [];
function check(cond, msg) {
  if (cond) console.log(`  ✓ ${msg}`);
  else {
    console.log(`  ✗ ${msg}`);
    failures.push(msg);
  }
}

async function waitFor(fn, { timeout = 15000, interval = 200, label = 'condizione' } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, interval));
  }
  throw new Error(`Timeout in attesa di: ${label}`);
}

// Audio finto: tono armonico (450 Hz + armoniche) modulato come un pianto, 6 s in loop.
function writeCryWav(file) {
  const sr = 48000;
  const seconds = 6;
  const n = sr * seconds;
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const env = 0.5 + 0.5 * Math.sin(2 * Math.PI * 1.5 * t); // modulazione lenta
    let v = 0;
    for (let h = 1; h <= 5; h++) v += Math.sin(2 * Math.PI * 450 * h * t) / h;
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, 0.5 * env * v)) * 32767), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sr, 24); header.writeUInt32LE(sr * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(data.length, 40);
  writeFileSync(file, Buffer.concat([header, data]));
}
const WAV = path.join(tmpdir(), 'babymonitor-cry.wav');
writeCryWav(WAV);

const { chromium } = await loadPlaywright();
const { server, port } = await startServer();
const base = `http://127.0.0.1:${port}/`;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: [
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${WAV}`,
    '--autoplay-policy=no-user-gesture-required', '--allow-insecure-localhost',
  ],
});
// E2E_VIEWPORT=390x844 per catturare gli screenshot a larghezza telefono.
const vp = /^(\d+)x(\d+)$/.exec(process.env.E2E_VIEWPORT || '');
const context = await browser.newContext({
  permissions: ['camera', 'microphone', 'notifications'],
  ...(vp ? { viewport: { width: Number(vp[1]), height: Number(vp[2]) }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}),
});
await context.route('**/firebasejs/**', (route) => route.fulfill({ path: FAKE, contentType: 'text/javascript' }));
// Ignora la configurazione reale committata: il test verifica anche la schermata di configurazione.
await context.route('**/firebase-config.js', (route) => route.fulfill({ body: '', contentType: 'text/javascript' }));
// ntfy finto: registra le pubblicazioni invece di raggiungere ntfy.sh.
const ntfyRequests = [];
await context.route('https://ntfy.sh/**', async (route) => {
  const req = route.request();
  ntfyRequests.push({ url: req.url(), method: req.method(), body: req.postData(), contentType: req.headers()['content-type'] || '' });
  await route.fulfill({ status: 200, contentType: 'application/json', body: '{"id":"x","event":"message"}' });
});
const consoleErrors = [];
const attach = (page, name) => {
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(`[${name}] ${m.text()} (${m.location()?.url || ''})`);
  });
  page.on('pageerror', (e) => consoleErrors.push(`[${name}] pageerror: ${e.message}`));
};

try {
  console.log('1. Configurazione e accesso');
  const cam = await context.newPage();
  attach(cam, 'camera');
  await cam.goto(base + '#/');
  await cam.waitForSelector('#cfg-input');
  check(true, 'schermata di configurazione mostrata senza config');
  await shot(cam, '01-setup');
  await cam.fill('#cfg-input', 'const firebaseConfig = { apiKey: "k", projectId: "p", appId: "a" };');
  await cam.click('#cfg-save');
  await cam.waitForSelector('#auth-form');
  check(true, 'dopo il salvataggio compare il login');
  await shot(cam, '02-login');
  await cam.fill('#auth-email', 'mamma@example.com');
  await cam.fill('#auth-pass', 'segreta1');
  await cam.click('#auth-register');
  await cam.waitForSelector('.role-card');
  check(true, 'registrazione → schermata ruoli');
  await shot(cam, '03-home');

  console.log('2. Camera');
  await cam.click('a[href="#/camera"]');
  await cam.waitForSelector('#cam-start');
  await cam.click('#nav-settings');
  await cam.waitForSelector('#sub-settings:not([hidden])');
  check(true, 'icona ⚙️ apre la pagina impostazioni della camera');
  await shot(cam, '04a-camera-settings');
  await cam.fill('#cam-name', 'Cameretta');
  await cam.dispatchEvent('#cam-name', 'change');
  await cam.check('#cam-night');
  await cam.check('#push-enabled');
  const topic = await cam.$eval('#push-topic', (e) => e.value);
  check(/^bm-[a-z2-9]{20}$/.test(topic), `attivando le notifiche push viene generato un topic (${topic})`);
  await cam.click('#push-test');
  await waitFor(() => ntfyRequests.length > 0, { label: 'notifica di prova ntfy' });
  check(ntfyRequests[0].method === 'POST' && ntfyRequests[0].url.startsWith(`https://ntfy.sh/${topic}?`) && /text\/plain/.test(ntfyRequests[0].contentType), 'la prova pubblica un POST testuale sul topic');
  await goSub(cam, 'camera', '');
  await cam.click('#cam-start');
  await waitFor(() => cam.$eval('#cam-status', (e) => e.textContent === 'In ascolto'), { label: 'stato In ascolto' });
  check(true, 'monitoraggio avviato');
  const camDoc = await waitFor(() => cam.evaluate(() => {
    const entries = window.__fakeFirestore.list('users/').filter(([p]) => /^users\/[^/]+\/cameras\/[^/]+$/.test(p));
    return entries.length ? entries[0][1] : null;
  }), { label: 'documento camera' });
  check(camDoc.name === 'Cameretta', `documento camera pubblicato con nome (${camDoc.name})`);
  check(camDoc.status === 'online' && camDoc.monitoring === true, 'stato online');
  check(camDoc.settings && camDoc.settings.motionSensitivity === 5, 'impostazioni pubblicate');
  check(typeof camDoc.napStartedAt === 'number', 'timer del riposino avviato e pubblicato');
  check(!(await cam.$eval('#nap-row', (e) => e.hidden)) && /^\d\d:\d\d$/.test(await cam.$eval('#nap-time', (e) => e.textContent)), 'timer del riposino visibile sulla camera');
  const camBattery = await waitFor(() => cam.evaluate(() => {
    const entries = window.__fakeFirestore.list('users/').filter(([p]) => /^users\/[^/]+\/cameras\/[^/]+$/.test(p));
    return entries.length && entries[0][1].battery ? entries[0][1].battery : null;
  }), { label: 'batteria pubblicata' });
  check(Number.isFinite(camBattery.level), `batteria della camera pubblicata (${camBattery.level}%, in carica: ${camBattery.charging})`);
  check(/%/.test(await cam.$eval('#topbar-battery', (e) => e.textContent)), 'batteria locale nella barra in alto');
  await waitFor(() => cam.$eval('#motion-score', (e) => /pixel/.test(e.textContent)), { label: 'punteggio movimento' });
  check(/luce \d+ %/.test(await cam.$eval('#motion-score', (e) => e.textContent)), 'il movimento riporta anche la luminosità della scena');
  const cryPush = await waitFor(() => ntfyRequests.find((r) => /title=Pianto/.test(r.url)) || null, { label: 'push di pianto' });
  const cryUrl = new URL(cryPush.url);
  check(cryUrl.searchParams.get('priority') === '5' && cryUrl.searchParams.get('tags') === 'sob' && /#\/viewer$/.test(cryUrl.searchParams.get('click') || ''), 'l\'avviso di pianto invia una push urgente con link al visualizzatore');
  await goSub(cam, 'camera', 'settings');
  const nightStatus = await cam.$eval('#cam-night-status', (e) => e.textContent);
  check(/Modalità notte attiva/.test(nightStatus), `modalità notte applicata (${nightStatus})`);
  await goSub(cam, 'camera', '');
  await waitFor(() => cam.$eval('#cry-score', (e) => /punteggio/.test(e.textContent)), { label: 'punteggio pianto' });
  check(true, 'rilevatori movimento e pianto attivi');
  check(await cam.$eval('#cry-card', (e) => e.dataset.engine) === 'worklet', 'analisi del pianto su AudioWorklet');
  await waitFor(() => cam.$eval('#cry-label', (e) => Number(e.dataset.level) >= 1), { label: 'livello pianto ≥ 1 con il tono armonico' });
  check(true, 'il tono armonico simulato viene classificato almeno come Rumore');
  const motionText = await cam.$eval('#motion-score', (e) => e.textContent);
  const cryText = await cam.$eval('#cry-score', (e) => e.textContent);
  const cryLabel = await cam.$eval('#cry-label', (e) => e.textContent);
  console.log(`    movimento: ${motionText} | pianto: ${cryLabel} · ${cryText}`);
  await shot(cam, '04-camera');
  await cam.click('#cam-dark');
  await cam.waitForTimeout(300);
  await shot(cam, '04b-camera-dark');
  await cam.click('#dark-screen');

  console.log('3. Visualizzatore');
  const view = await context.newPage();
  attach(view, 'viewer');
  await view.goto(base + '#/viewer');
  await view.waitForSelector('.cam-item');
  check(await view.$eval('.cam-name', (e) => e.textContent) === 'Cameretta', 'camera elencata');
  await waitFor(() => view.$eval('#d-status', (e) => e.textContent === 'online'), { label: 'camera online nel dettaglio' });
  check(true, 'dettaglio camera online (selezione automatica)');
  await waitFor(() => view.$eval('#d-battery', (e) => !e.hidden && /%/.test(e.textContent)), { label: 'batteria remota nel dettaglio' });
  check(/%/.test(await view.$eval('.cam-meta', (e) => e.textContent)), 'batteria remota nell\'elenco camere');
  await waitFor(() => view.$eval('#cry-score', (e) => /punteggio \d+/.test(e.textContent)), { label: 'livelli sincronizzati' });
  check(true, 'livelli ricevuti dal visualizzatore');

  console.log('3b. Riposino dal visualizzatore');
  await waitFor(() => view.$eval('#nap-time', (e) => /^\d\d:\d\d$/.test(e.textContent)), { label: 'timer riposino sul visualizzatore' });
  check(true, 'il visualizzatore mostra il timer del riposino');
  const napBefore = await cam.evaluate(() => window.__fakeFirestore.list('users/').find(([p]) => /\/cameras\/[^/]+$/.test(p))[1].napStartedAt);
  await new Promise((r) => setTimeout(r, 1100));
  await view.click('#nap-restart');
  await waitFor(() => cam.evaluate((prev) => {
    const d = window.__fakeFirestore.list('users/').find(([p]) => /\/cameras\/[^/]+$/.test(p))[1];
    return d.napStartedAt > prev;
  }, napBefore), { label: 'riavvio remoto del riposino' });
  check(true, 'il riavvio dal visualizzatore aggiorna il timer sulla camera');

  console.log('4. Sensibilità remota (pagina impostazioni)');
  await goSub(view, 'viewer', 'settings');
  await view.fill('#r-motion', '8');
  await view.dispatchEvent('#r-motion', 'input');
  await view.click('#r-save');
  await waitFor(() => cam.$eval('#set-motion', (e) => e.value === '8'), { label: 'sensibilità applicata sulla camera' });
  check(true, 'la camera applica la sensibilità inviata dal visualizzatore');
  check(await cam.$eval('#cam-status', (e) => e.textContent === 'In ascolto'), 'la camera continua a monitorare mentre le impostazioni sono aperte');
  await view.click('#p-test');
  // In Chromium headless il permesso notifiche risulta sempre negato: l'esito atteso è "inviata"
  // dove il permesso c'è, "bloccate" qui. In entrambi i casi il service worker deve essere attivo.
  await waitFor(() => view.$$eval('.toast', (ts) => ts.some((t) => /Notifica di sistema inviata|Notifiche bloccate dal browser/.test(t.textContent))), { label: 'esito prova notifica' });
  check(true, '"Prova avviso" riporta l\'esito della notifica di sistema');
  const swActive = await view.evaluate(() => Promise.race([
    navigator.serviceWorker.ready.then((r) => !!r.active),
    new Promise((resolve) => setTimeout(() => resolve(false), 4000)),
  ]));
  check(swActive, 'service worker attivo per le notifiche di sistema');
  check((await view.$eval('#push-info', (e) => e.textContent)).includes(topic), 'il visualizzatore mostra il topic ntfy a cui iscriversi');
  await view.click('#push-test-v');
  await waitFor(() => ntfyRequests.some((r) => /prova/.test(r.body || '') && /white_check_mark/.test(r.url)), { label: 'prova dal visualizzatore' });
  check(true, 'anche il visualizzatore può inviare una notifica di prova al topic');
  await goSub(view, 'viewer', 'events');
  await waitFor(() => view.$$eval('#v-events li[data-level]', (els) => els.length > 0), { label: 'eventi nella pagina eventi' });
  check(true, 'la pagina eventi del visualizzatore elenca gli eventi');
  check((await view.$$eval('#v-events .ev-day', (els) => els.map((e) => e.textContent))).join() === 'Oggi', 'eventi raggruppati sotto "Oggi"');
  check(await view.$eval('#v-events li[data-level] .ev-ago', (e) => /(fa|adesso)$/.test(e.textContent)), 'ora relativa per gli eventi recenti');
  await shot(view, '05a-viewer-events');
  await goSub(view, 'viewer', 'settings');
  await shot(view, '05b-viewer-settings');
  await goSub(view, 'viewer', '');
  await goSub(view, 'viewer', '');

  console.log('5. Video WebRTC');
  const autoStarted = await view.$eval('#v-conn', (e) => e.textContent !== 'Non connesso');
  check(autoStarted, 'il video è partito automaticamente con l\'avviso di pianto');
  if (!autoStarted) await view.click('#v-start');
  await waitFor(() => view.$eval('#v-conn', (e) => e.textContent === 'In diretta'), { timeout: 30000, label: 'video in diretta' });
  check(true, 'connessione WebRTC stabilita');
  const dims = await waitFor(() => view.$eval('#v-video', (v) => (v.videoWidth > 0 ? [v.videoWidth, v.videoHeight] : null)), { label: 'frame video' });
  check(dims[0] > 0, `il visualizzatore riceve video ${dims[0]}x${dims[1]}`);
  check(await view.$eval('#motion-card', (c) => !c.classList.contains('details-open') && getComputedStyle(c.querySelector('.level-details')).display === 'none'), 'dettagli tecnici nascosti di default');
  await view.click('#motion-card');
  check(await view.$eval('#cry-card', (c) => c.classList.contains('details-open')), 'un tocco sul riquadro mostra i dettagli (su entrambi)');
  await view.click('#motion-card');
  check(!(await view.$eval('#v-mute', (b) => b.hidden)) && !(await view.$eval('#night-row', (r) => r.hidden)), 'muto nell\'anteprima e visione notturna visibili con il video attivo');
  await view.click('#v-mute');
  check(await view.$eval('#v-video', (v) => v.muted) && (await view.$eval('#v-mute', (b) => b.textContent)) === '🔇', 'il pulsante muto nell\'anteprima silenzia il video');
  await view.click('#v-mute');
  await view.fill('#n-level', '60');
  await view.dispatchEvent('#n-level', 'input');
  await view.check('#n-gray');
  const filter = await view.$eval('#v-video', (v) => v.style.filter);
  check(/night-gamma/.test(filter) && /brightness\(1\.48\)/.test(filter) && /saturate\(0\)/.test(filter), `visione notturna applicata (${filter})`);
  await view.fill('#n-level', '0');
  await view.dispatchEvent('#n-level', 'input');
  await view.uncheck('#n-gray');
  check((await view.$eval('#v-video', (v) => v.style.filter)) === '', 'visione notturna disattivata');
  await shot(view, '05-viewer-live');
  await view.click('#z-in');
  check((await view.$eval('#v-video', (v) => v.style.transform)).includes('scale(1.5)'), 'zoom + ingrandisce il video');
  await view.dblclick('#v-video');
  await view.waitForTimeout(100);
  check(await view.$eval('#z-level', (e) => e.textContent) === '1×', 'doppio tocco su video ingrandito ripristina lo zoom');
  await view.click('#z-fs');
  await waitFor(() => view.$eval('#v-preview', (e) => e.classList.contains('fs-active') || e.classList.contains('fs-fallback')), { label: 'schermo intero' });
  check(true, 'schermo intero attivato');
  await view.click('#z-fs');
  await waitFor(() => view.$eval('#v-preview', (e) => !e.classList.contains('fs-active') && !e.classList.contains('fs-fallback')), { label: 'uscita schermo intero' });
  check(true, 'uscita da schermo intero');
  await waitFor(() => cam.$eval('#cam-viewers', (e) => !e.hidden && /1 in visione/.test(e.textContent)), { label: 'contatore visualizzatori' });
  check(true, 'la camera conta 1 visualizzatore');
  await view.click('#v-stop');
  await waitFor(() => view.$eval('#v-conn', (e) => e.textContent === 'Non connesso'), { label: 'video fermato' });
  await waitFor(() => cam.evaluate(() => window.__fakeFirestore.list('users/').filter(([p]) => /\/calls\//.test(p)).length === 0), { label: 'pulizia chiamata' });
  check(true, 'chiamata chiusa e documenti di segnalazione rimossi');

  console.log('4b. Modalità solo audio (schermo spento simulato)');
  await cam.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await waitFor(() => view.$eval('#motion-label', (e) => e.textContent === 'Non disponibile'), { label: 'movimento non disponibile sul visualizzatore' });
  check(true, 'con la camera in background il visualizzatore mostra "solo audio"');
  await waitFor(() => view.$eval('#d-status', (e) => /solo audio/.test(e.textContent)), { label: 'stato solo audio' });
  check(await cam.$eval('#cry-label', (e) => Number(e.dataset.level) >= 1), 'la rilevazione del pianto continua in solo audio');
  await cam.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await waitFor(() => view.$eval('#motion-label', (e) => e.textContent !== 'Non disponibile'), { label: 'movimento di nuovo disponibile' });
  check(true, 'tornando in primo piano il movimento riprende');

  console.log('5c. Ascolto (solo audio)');
  await goSub(view, 'viewer', 'settings');
  await view.uncheck('#p-autovideo');
  await goSub(view, 'viewer', '');
  if (!(await view.$eval('#v-stop', (b) => b.hidden))) await view.click('#v-stop'); // un avviso può aver riavviato il video
  await view.click('#v-listen');
  try {
    await waitFor(() => view.$eval('#listen-status', (e) => e.textContent === '🎧 In ascolto'), { timeout: 30000, label: 'ascolto connesso' });
  } catch (err) {
    console.log('    DIAG', JSON.stringify(await view.evaluate(() => ({
      status: document.getElementById('listen-status').textContent,
      rowHidden: document.getElementById('listen-row').hidden,
      unmuteHidden: document.getElementById('listen-unmute').hidden,
      audioMuted: document.getElementById('v-audio').muted,
      audioPaused: document.getElementById('v-audio').paused,
      tracks: document.getElementById('v-audio').srcObject?.getTracks().map((t) => `${t.kind}:${t.readyState}`),
      msg: document.getElementById('v-msg').textContent,
      calls: window.__fakeFirestore.list('users/').filter(([p]) => /\/calls\/[^/]+$/.test(p)).map(([, d]) => `${d.kind}:${d.status}`),
    }))), 'cam:', await cam.$eval('#cam-viewers', (e) => `${e.hidden} ${e.textContent}`));
    throw err;
  }
  const listenTracks = await view.$eval('#v-audio', (a) => ({ audio: a.srcObject?.getAudioTracks().length || 0, video: a.srcObject?.getVideoTracks().length || 0 }));
  check(listenTracks.audio === 1 && listenTracks.video === 0, `l'ascolto riceve solo audio (${JSON.stringify(listenTracks)})`);
  await waitFor(() => cam.$eval('#cam-viewers', (e) => /1 in ascolto/.test(e.textContent)), { label: 'contatore in ascolto sulla camera' });
  check(true, 'la camera conta 1 in ascolto');
  await waitFor(() => view.$eval('#listen-meter', (e) => parseFloat(e.style.width) > 0), { label: 'indicatore audio' });
  check(true, 'l\'indicatore di livello sonoro si muove');
  await view.click('#v-start');
  await waitFor(() => view.$eval('#listen-row', (e) => e.hidden), { label: 'ascolto in pausa durante il video' });
  await waitFor(() => view.$eval('#v-conn', (e) => e.textContent === 'In diretta'), { timeout: 30000, label: 'video dopo ascolto' });
  check(true, 'avviando il video l\'ascolto va in pausa');
  await view.click('#v-stop');
  await waitFor(() => view.$eval('#listen-status', (e) => e.textContent === '🎧 In ascolto'), { timeout: 30000, label: 'ascolto ripreso' });
  check(true, 'fermando il video l\'ascolto riprende da solo');
  await view.click('#v-listen-stop');
  await waitFor(() => view.$eval('#listen-row', (e) => e.hidden), { label: 'ascolto fermato' });
  await waitFor(() => cam.evaluate(() => window.__fakeFirestore.list('users/').filter(([p]) => /\/calls\//.test(p)).length === 0), { label: 'pulizia chiamate ascolto' });
  check(true, 'ascolto fermato e chiamate ripulite');

  console.log('5b. Seconda scheda camera sullo stesso dispositivo');
  const cam2 = await context.newPage();
  attach(cam2, 'camera2');
  await cam2.goto(base + '#/camera');
  await cam2.waitForSelector('#cam-start');
  await cam2.click('#cam-start');
  await waitFor(() => cam2.$eval('#cam-status', (e) => e.textContent === 'In ascolto'), { label: 'seconda scheda in ascolto' });
  await waitFor(() => cam.$eval('#cam-status', (e) => e.textContent === 'Non attiva'), { label: 'prima scheda fermata' });
  check(true, 'la scheda precedente si ferma quando un\'altra avvia il monitoraggio');
  await view.click('#v-start');
  await waitFor(() => view.$eval('#v-conn', (e) => e.textContent === 'In diretta'), { timeout: 30000, label: 'video dalla seconda scheda' });
  check(true, 'il video parte dalla nuova scheda camera');
  await view.click('#v-stop');
  await waitFor(() => view.$eval('#v-conn', (e) => e.textContent === 'Non connesso'), { label: 'video fermato (2)' });
  cam2.once('dialog', (d) => d.accept());
  await cam2.click('#cam-stop');
  await cam2.close();
  await cam.click('#cam-start');
  await waitFor(() => cam.$eval('#cam-status', (e) => e.textContent === 'In ascolto'), { label: 'prima scheda riavviata' });

  console.log('5d. Tema');
  await goSub(view, 'viewer', 'settings');
  await view.selectOption('#theme-select', 'dark');
  check((await view.evaluate(() => document.documentElement.dataset.theme)) === 'dark', 'tema scuro applicato');
  await view.selectOption('#theme-select', 'light');
  check((await view.evaluate(() => document.documentElement.dataset.theme)) === 'light' && (await view.evaluate(() => getComputedStyle(document.body).backgroundColor)) === 'rgb(241, 245, 249)', 'tema chiaro forzato');
  await view.selectOption('#theme-select', 'auto');
  await goSub(view, 'viewer', '');

  console.log('6. Eventi e stop');
  const eventCount = await cam.evaluate(() => window.__fakeFirestore.list('users/').filter(([p]) => /\/events\//.test(p)).length);
  console.log(`    eventi registrati con il video finto: ${eventCount}`);
  cam.once('dialog', (d) => d.accept());
  await cam.click('#cam-stop');
  await waitFor(() => view.$eval('#d-status', (e) => e.textContent === 'offline'), { label: 'camera offline sul visualizzatore' });
  check(true, 'lo stop della camera risulta offline sul visualizzatore');
  check(await view.$eval('#v-start', (b) => b.disabled), 'con camera offline il pulsante video è disabilitato');
  check(!(await view.$eval('#offline-banner', (e) => e.hidden)) && /offline/.test(await view.$eval('#offline-banner', (e) => e.textContent)), 'banner offline persistente visibile');
  check((await view.$eval('#motion-label', (e) => e.textContent)) === '—' && (await view.$eval('#cry-label', (e) => e.textContent)) === '—', 'offline: i livelli non mostrano "Fermo/Silenzio" ma "—"');
  check(await view.$eval('#cry-card', (e) => e.classList.contains('unavailable')), 'offline: riquadri in stato non disponibile');

  console.log('7. Ultimo ruolo ricordato e logout dalle impostazioni');
  // Le due schede del test condividono localStorage: rendi "camera" l'ultimo ruolo in modo esplicito.
  await cam.evaluate(() => { location.hash = '#/home'; });
  await cam.waitForSelector('.role-card');
  await cam.click('a[href="#/camera"]');
  await cam.waitForSelector('#cam-start');
  await cam.evaluate(() => { location.hash = '#/'; });
  await waitFor(() => cam.evaluate(() => location.hash === '#/camera'), { label: 'apertura diretta nell\'ultimo ruolo' });
  check(true, 'il percorso vuoto apre direttamente l\'ultimo ruolo (camera)');
  check(await cam.$eval('.topbar', (t) => !t.querySelector('#btn-logout') && !t.querySelector('.badge.role')), 'barra senza Esci e senza badge ruolo');
  await goSub(cam, 'camera', 'settings');
  await cam.click('#account-card a[href="#/home"]');
  await cam.waitForSelector('.role-card');
  check(true, '"Cambia ruolo" dalle impostazioni porta alla scelta del ruolo');
  await cam.click('a[href="#/camera"]');
  await cam.waitForSelector('#cam-start');
  await goSub(cam, 'camera', 'settings');
  await cam.click('#account-card #btn-logout');
  await cam.waitForSelector('#auth-form');
  check(true, 'logout dalle impostazioni riporta al login');

  console.log('8. SDK non raggiungibile: la configurazione salvata resta');
  const offline = await browser.newContext();
  await offline.route('**/firebasejs/**', (route) => route.abort());
  await offline.route('**/firebase-config.js', (route) => route.fulfill({ body: '', contentType: 'text/javascript' }));
  const off = await offline.newPage();
  await off.goto(base);
  await off.evaluate(() => localStorage.setItem('babymonitor.firebaseConfig', JSON.stringify({ apiKey: 'k', projectId: 'p', appId: 'a' })));
  await off.reload();
  await off.waitForSelector('#cfg-retry');
  check(/"projectId": "p"/.test(await off.$eval('#cfg-input', (e) => e.value)), 'configurazione ancora presente con pulsante Riprova');
  check(await off.evaluate(() => localStorage.getItem('babymonitor.firebaseConfig') !== null), 'localStorage non cancellato');
  await offline.close();
} catch (err) {
  failures.push(err.message);
  console.log(`  ✗ ${err.message}`);
  if (SHOTS) {
    let i = 0;
    for (const p of context.pages()) {
      try {
        await p.screenshot({ path: path.join(SHOTS, `fail-${i++}.png`), fullPage: false });
      } catch {
        /* pagina chiusa */
      }
    }
  }
} finally {
  await browser.close();
  server.close();
}

const ignorable = /stun|ICE|firebase-config\.js|net::ERR|navigator\.vibrate/i;
const realErrors = consoleErrors.filter((e) => !ignorable.test(e));
if (realErrors.length) {
  console.log('Errori console:');
  realErrors.forEach((e) => console.log('  ' + e));
  failures.push('errori in console');
}
console.log(failures.length ? `\nFALLITI: ${failures.length}` : '\nTutti i controlli superati');
process.exit(failures.length ? 1 : 0);
