// Ruolo visualizzatore: elenco camere, livelli in tempo reale, eventi, video in diretta,
// avvisi locali e regolazione remota della sensibilità.
import { S, auth, camerasCol, cameraDoc, eventsCol, callsCol, tsToMillis } from '../firebase.js';
import { MOTION_LABELS, CRY_LABELS, normalizeSettings, scaledThresholds } from '../detection/levels.js';
import { ViewerStream } from '../rtc.js';
import { getDeviceId, prefs } from '../config.js';
import {
  $, $$, toast, escapeHtml, formatTime, formatAgo, setLevel, setMeter, levelCardHtml, subpageHtml, showSubpage,
  formatDuration, eventListHtml, accountCardHtml, appearanceCardHtml, bindLevelDetails, ntfySubscribeHtml,
} from '../ui.js';
import {
  beep, vibrate, notify, requestNotifications, notificationState, isIOS, isStandalone, unlockAudio, WakeLockKeeper,
} from '../alerts.js';
import { attachZoom, attachFullscreen } from '../zoom.js';
import { normalizeBattery, batteryLabel, isLowBattery, LOW_BATTERY } from '../battery.js';
import { normalizePush, subscribeLink, sendNtfy, pushMessageFor, viewerClickUrl } from '../push.js';

const OFFLINE_AFTER_MS = 90000;

const DEFAULT_PREFS = {
  alertMotionLevel: 2,
  alertCryLevel: 2,
  sound: true,
  vibration: true,
  offlineAlert: true,
  keepAwake: false,
  autoVideo: true,
  batteryAlert: true,
  nightLevel: 0,
  nightGray: false,
  autoListen: false,
};

export function renderViewer(root) {
  const viewerPrefs = { ...DEFAULT_PREFS, ...(prefs.getViewerPrefs() || {}) };

  root.innerHTML = `
  <section class="view viewer-view">
    <div id="cam-detail" hidden>
      <div class="card">
        <div class="detail-head">
          <div>
            <h2 id="d-name">—</h2>
            <p class="muted small" id="d-seen"></p>
          </div>
          <span class="detail-badges">
            <span id="d-battery" class="badge battery" title="Batteria della camera" hidden></span>
            <span id="d-status" class="badge off">offline</span>
          </span>
        </div>
        <div id="offline-banner" class="alert-banner offline" hidden></div>
        <div id="alert-banner" class="alert-banner" hidden></div>
        <div class="nap-row" id="nap-row">
          <span class="nap-label">😴 Riposino</span>
          <span class="nap-time" id="nap-time">--:--</span>
          <button id="nap-restart" class="btn small" title="Riavvia il timer del riposino sulla camera" disabled>↻ Riavvia</button>
        </div>
        <div class="grid-2 levels">
          ${levelCardHtml('motion', 'Movimento', '🏃')}
          ${levelCardHtml('cry', 'Pianto', '🔊')}
        </div>
        <div class="preview" id="v-preview">
          <video id="v-video" autoplay playsinline></video>
          <div id="v-conn" class="badge off">Non connesso</div>
          <div class="zoom-controls">
            <button class="zoom-btn" id="z-out" title="Riduci" aria-label="Riduci zoom">−</button>
            <button class="zoom-btn zoom-level" id="z-level" title="Ripristina zoom" aria-label="Ripristina zoom">1×</button>
            <button class="zoom-btn" id="z-in" title="Ingrandisci" aria-label="Ingrandisci">+</button>
            <button class="zoom-btn" id="z-fs" title="Schermo intero" aria-label="Schermo intero">⛶</button>
          </div>
          <button class="zoom-btn mute-btn" id="v-mute" title="Disattiva audio" aria-label="Disattiva audio" aria-pressed="false" hidden>🔈</button>
        </div>
        <div class="stream-controls">
          <button id="v-listen" class="btn big">🎧 Ascolta</button>
          <button id="v-listen-stop" class="btn danger big" hidden>⏹ Ferma ascolto</button>
          <button id="v-start" class="btn primary big">▶ Video</button>
          <button id="v-stop" class="btn danger big" hidden>■ Ferma video</button>
        </div>
        <div class="listen-row" id="listen-row" hidden>
          <span id="listen-status">🎧 In ascolto</span>
          <div class="meter listen-meter"><div class="meter-fill" id="listen-meter"></div></div>
          <button id="listen-unmute" class="btn small" hidden>🔊 Attiva audio</button>
        </div>
        <audio id="v-audio" autoplay></audio>
        <p class="muted small" id="v-msg" hidden></p>
        <div class="night-row" id="night-row" hidden>
          <label class="range grow">🌙 Visione notturna <span id="n-level-v">off</span>
            <input type="range" id="n-level" min="0" max="100" step="5"></label>
          <label class="check"><input type="checkbox" id="n-gray"> Bianco e nero</label>
        </div>
        <svg class="svg-defs" aria-hidden="true" width="0" height="0">
          <filter id="night-gamma" color-interpolation-filters="sRGB">
            <feComponentTransfer>
              <feFuncR id="ng-r" type="gamma" amplitude="1" exponent="1" offset="0"/>
              <feFuncG id="ng-g" type="gamma" amplitude="1" exponent="1" offset="0"/>
              <feFuncB id="ng-b" type="gamma" amplitude="1" exponent="1" offset="0"/>
            </feComponentTransfer>
          </filter>
        </svg>
        <p class="muted small" id="v-hint" hidden>Pizzica o fai doppio tocco per ingrandire, trascina per spostare.</p>
      </div>
    </div>

    <div class="card">
      <h3 class="section-title">📷 Camere</h3>
      <div id="cam-list" class="cam-list"><p class="muted">Caricamento…</p></div>
    </div>
  </section>

  ${subpageHtml('sub-events', '🕒 Eventi', '#/viewer', `
    <div class="card">
      <p class="muted small" id="v-events-cam"></p>
      <ul id="v-events" class="events"><li class="muted">Nessun evento.</li></ul>
    </div>`)}

  ${subpageHtml('sub-settings', '⚙️ Impostazioni', '#/viewer', `
    <div class="card">
      <h3 class="section-title">🔔 Avvisi su questo dispositivo</h3>
      <div class="row">
        <label class="grow">Movimento da livello
          <select id="p-motion">${levelOptions(MOTION_LABELS)}</select></label>
        <label class="grow">Pianto da livello
          <select id="p-cry">${levelOptions(CRY_LABELS)}</select></label>
      </div>
      <label class="check"><input type="checkbox" id="p-sound"> Suono</label>
      <label class="check"><input type="checkbox" id="p-vibration"> Vibrazione</label>
      <label class="check"><input type="checkbox" id="p-autovideo"> Avvia il video automaticamente quando scatta un avviso</label>
      <label class="check"><input type="checkbox" id="p-autolisten"> Avvia l'ascolto (solo audio) appena la camera è online</label>
      <label class="check"><input type="checkbox" id="p-offline"> Avvisa se la camera va offline</label>
      <label class="check"><input type="checkbox" id="p-battery"> Avvisa se la batteria della camera è sotto il ${LOW_BATTERY}&nbsp;%</label>
      <label class="check"><input type="checkbox" id="p-awake"> Tieni lo schermo acceso</label>
      <div class="actions">
        <button id="p-notify" class="btn">🔔 Abilita notifiche</button>
        <button id="p-test" class="btn">Prova avviso</button>
      </div>
      <p class="muted small" id="p-notify-hint"></p>
    </div>
    <div class="card" id="push-card">
      <h3 class="section-title">📣 Notifiche push sul telefono (ntfy)</h3>
      <div id="push-info"></div>
    </div>
    <div class="card">
      <h3 class="section-title">🎚️ Sensibilità della camera <span class="muted small" id="r-cam-name"></span></h3>
      <label class="range">Movimento <span id="r-motion-v"></span>
        <input type="range" id="r-motion" min="1" max="10" step="1">
        <span class="range-ends"><span>meno sensibile</span><span>più sensibile</span></span></label>
      <label class="range">Pianto <span id="r-cry-v"></span>
        <input type="range" id="r-cry" min="1" max="10" step="1">
        <span class="range-ends"><span>meno sensibile</span><span>più sensibile</span></span></label>
      <label>Registra eventi da livello
        <select id="r-minlevel">
          <option value="1">1 · Leggero / Rumore</option>
          <option value="2">2 · Moderato / Lamento</option>
          <option value="3">3 · Intenso / Pianto</option>
        </select>
      </label>
      <div class="actions"><button id="r-save" class="btn primary">Invia alla camera</button></div>
      <p class="muted small" id="r-thresholds"></p>
    </div>
    ${appearanceCardHtml(prefs.getTheme())}
    ${accountCardHtml(auth?.currentUser?.email)}`)}`;

  const el = {
    list: $('#cam-list', root),
    detail: $('#cam-detail', root),
    banner: $('#alert-banner', root),
    offlineBanner: $('#offline-banner', root),
    name: $('#d-name', root),
    status: $('#d-status', root),
    battery: $('#d-battery', root),
    seen: $('#d-seen', root),
    napTime: $('#nap-time', root),
    napRestart: $('#nap-restart', root),
    video: $('#v-video', root),
    conn: $('#v-conn', root),
    vStart: $('#v-start', root),
    vStop: $('#v-stop', root),
    vMute: $('#v-mute', root),
    nightRow: $('#night-row', root),
    vHint: $('#v-hint', root),
    vListen: $('#v-listen', root),
    vListenStop: $('#v-listen-stop', root),
    listenRow: $('#listen-row', root),
    listenStatus: $('#listen-status', root),
    listenMeter: $('#listen-meter', root),
    listenUnmute: $('#listen-unmute', root),
    audio: $('#v-audio', root),
    vMsg: $('#v-msg', root),
    preview: $('#v-preview', root),
    zOut: $('#z-out', root),
    zIn: $('#z-in', root),
    zLevel: $('#z-level', root),
    zFs: $('#z-fs', root),
    pMotion: $('#p-motion', root),
    pCry: $('#p-cry', root),
    pSound: $('#p-sound', root),
    pVibration: $('#p-vibration', root),
    pOffline: $('#p-offline', root),
    pAutoVideo: $('#p-autovideo', root),
    pAutoListen: $('#p-autolisten', root),
    pBattery: $('#p-battery', root),
    pAwake: $('#p-awake', root),
    pNotify: $('#p-notify', root),
    pTest: $('#p-test', root),
    pNotifyHint: $('#p-notify-hint', root),
    pushInfo: $('#push-info', root),
    rMotion: $('#r-motion', root),
    rMotionV: $('#r-motion-v', root),
    rCry: $('#r-cry', root),
    rCryV: $('#r-cry-v', root),
    rMinLevel: $('#r-minlevel', root),
    rSave: $('#r-save', root),
    rThresholds: $('#r-thresholds', root),
    eventsCam: $('#v-events-cam', root),
    nLevel: $('#n-level', root),
    nLevelV: $('#n-level-v', root),
    nGray: $('#n-gray', root),
    rCamName: $('#r-cam-name', root),
    events: $('#v-events', root),
    motion: { bar: $('#motion-bar', root), label: $('#motion-label', root), meter: $('#motion-meter', root), score: $('#motion-score', root), card: $('#motion-card', root) },
    cry: { bar: $('#cry-bar', root), label: $('#cry-label', root), meter: $('#cry-meter', root), score: $('#cry-score', root), card: $('#cry-card', root) },
  };

  const state = {
    cameras: new Map(),
    selectedId: prefs.getSelectedCamera(),
    unsubList: null,
    unsubDoc: null,
    unsubEvents: null,
    stream: null,
    listen: null,
    resumeListen: false,
    listenMeterTimer: null,
    listenCtx: null,
    autoListenTried: null,
    lastAlert: { motion: 0, cry: 0 },
    wasOnline: null,
    lowBatteryAlerted: false,
    pushKey: null,
    napStartedAt: null,
    napTimer: null,
    staleTimer: null,
    bannerTimer: null,
    remoteSettings: null,
    remoteDirty: false,
    wakeLock: new WakeLockKeeper(),
  };

  // ----- preferenze avvisi -----
  function applyPrefsToUi() {
    el.pMotion.value = String(viewerPrefs.alertMotionLevel);
    el.pCry.value = String(viewerPrefs.alertCryLevel);
    el.pSound.checked = !!viewerPrefs.sound;
    el.pVibration.checked = !!viewerPrefs.vibration;
    el.pOffline.checked = !!viewerPrefs.offlineAlert;
    el.pAutoVideo.checked = !!viewerPrefs.autoVideo;
    el.pAutoListen.checked = !!viewerPrefs.autoListen;
    el.pBattery.checked = !!viewerPrefs.batteryAlert;
    el.pAwake.checked = !!viewerPrefs.keepAwake;
    updateNotifyUi();
    if (viewerPrefs.keepAwake) state.wakeLock.request();
    else state.wakeLock.release();
  }
  function updateNotifyUi() {
    const st = notificationState();
    el.pNotify.hidden = st === 'unsupported';
    el.pNotify.disabled = st === 'granted' || st === 'denied';
    el.pNotify.textContent = st === 'granted' ? '🔔 Notifiche attive'
      : st === 'denied' ? '🔕 Notifiche bloccate' : '🔔 Abilita notifiche';
    let hint = '';
    if (st === 'unsupported') {
      hint = isIOS() && !isStandalone()
        ? 'Su iPhone/iPad le notifiche funzionano solo con l\'app aggiunta alla schermata Home (Condividi → Aggiungi alla schermata Home) e aperta da lì.'
        : 'Questo browser non supporta le notifiche di sistema: restano suono, vibrazione e banner.';
    } else if (st === 'denied') {
      hint = 'Il browser ha bloccato le notifiche per questo sito: riabilitale dalle impostazioni del sito (icona del lucchetto accanto all\'indirizzo).';
    } else if (st === 'default') {
      hint = 'Abilita le notifiche per essere avvisato anche quando l\'app è in secondo piano.';
    } else {
      hint = 'Gli avvisi arrivano anche con l\'app in secondo piano finché la scheda resta aperta. Per la massima affidabilità lascia attivo il video o "Tieni lo schermo acceso".';
    }
    el.pNotifyHint.textContent = hint;
  }

  function savePrefs() {
    viewerPrefs.alertMotionLevel = Number(el.pMotion.value);
    viewerPrefs.alertCryLevel = Number(el.pCry.value);
    viewerPrefs.sound = el.pSound.checked;
    viewerPrefs.vibration = el.pVibration.checked;
    viewerPrefs.offlineAlert = el.pOffline.checked;
    viewerPrefs.autoVideo = el.pAutoVideo.checked;
    viewerPrefs.autoListen = el.pAutoListen.checked;
    viewerPrefs.batteryAlert = el.pBattery.checked;
    viewerPrefs.keepAwake = el.pAwake.checked;
    prefs.setViewerPrefs(viewerPrefs);
    applyPrefsToUi();
  }
  [el.pMotion, el.pCry, el.pSound, el.pVibration, el.pOffline, el.pAutoVideo, el.pAutoListen, el.pBattery, el.pAwake].forEach((i) => i.addEventListener('change', savePrefs));
  el.pNotify.addEventListener('click', async () => {
    const res = await requestNotifications();
    if (res === 'granted') toast('Notifiche abilitate', 'ok');
    else if (res === 'denied') toast('Notifiche bloccate dal browser', 'error', 6000);
    else toast('Notifiche non abilitate', 'error');
    updateNotifyUi();
  });
  const TEST_RESULT = {
    shown: ['Notifica di sistema inviata', 'ok'],
    denied: ['Notifiche bloccate dal browser: nessuna notifica di sistema', 'error'],
    default: ['Premi "Abilita notifiche" per ricevere anche la notifica di sistema', 'info'],
    unsupported: ['Notifiche di sistema non supportate qui: solo suono, vibrazione e banner', 'info'],
    failed: ['Il browser non ha mostrato la notifica di sistema', 'error'],
  };
  el.pTest.addEventListener('click', async () => {
    const res = await fireAlert('cry', 3, 'Prova avviso', true);
    const [msg, kind] = TEST_RESULT[res] || TEST_RESULT.failed;
    toast(msg, kind, 6000);
    updateNotifyUi();
  });
  applyPrefsToUi();

  // ----- avvisi -----
  function fireAlert(type, level, message, force = false) {
    if (!force && level <= state.lastAlert[type]) return Promise.resolve('skipped');
    state.lastAlert[type] = level;
    const title = type === 'cry' ? `Pianto: ${CRY_LABELS[level]}`
      : type === 'motion' ? `Movimento: ${MOTION_LABELS[level]}`
        : type === 'battery' ? 'Batteria camera scarica' : 'Baby Monitor';
    showBanner(`${title} · ${message}`, level >= 3 ? 'danger' : 'warn');
    if (document.body.classList.contains('subpage-open')) toast(`${title} · ${message}`, 'error', 6000);
    if (viewerPrefs.sound) {
      if (type === 'cry') beep({ count: 3, freq: 988, duration: 0.18, gap: 0.09 });
      else if (type === 'motion') beep({ count: 2, freq: 740 });
      else beep({ count: 4, freq: 440, duration: 0.25, gap: 0.12 });
    }
    if (viewerPrefs.vibration) vibrate(type === 'cry' ? [300, 100, 300, 100, 300] : [200, 100, 200]);
    const shown = notify(title, message, { level });
    if (viewerPrefs.autoVideo && (type === 'cry' || type === 'motion') && !state.stream && !el.vStart.disabled) {
      // startStream mette in pausa l'ascolto e lo riprende alla chiusura del video.
      showMsg('Avvio automatico del video per l\'avviso…');
      startStream();
    }
    return shown;
  }

  function showBanner(text, kind) {
    el.banner.textContent = text;
    el.banner.className = `alert-banner ${kind}`;
    el.banner.hidden = false;
    if (state.bannerTimer) clearTimeout(state.bannerTimer);
    state.bannerTimer = setTimeout(() => {
      el.banner.hidden = true;
    }, 15000);
  }

  // ----- elenco camere -----
  function isOnline(data, now = Date.now()) {
    const seen = tsToMillis(data.lastSeen);
    return data.status === 'online' && data.monitoring !== false && seen != null && now - seen < OFFLINE_AFTER_MS;
  }

  function renderList() {
    const cams = Array.from(state.cameras.entries());
    if (!cams.length) {
      el.list.innerHTML = '<p class="muted">Nessuna camera registrata. Apri l\'app su un altro dispositivo con lo stesso account e scegli "Camera".</p>';
      return;
    }
    const now = Date.now();
    el.list.innerHTML = cams.map(([id, d]) => {
      const online = isOnline(d, now);
      return `<button class="cam-item ${id === state.selectedId ? 'selected' : ''}" data-id="${escapeHtml(id)}">
        <span class="cam-dot ${online ? 'on' : 'off'}" aria-hidden="true"></span>
        <span class="cam-name">${escapeHtml(d.name || 'Camera')}</span>
        <span class="cam-meta muted">${batteryLabel(normalizeBattery(d.battery))} · ${online ? 'online' : `offline · ${formatAgo(tsToMillis(d.lastSeen), now)}`}</span>
        <span class="chips">
          ${online
    ? `<span class="chip" data-level="${d.mode !== 'audio-only' ? d.motion?.level || 0 : 0}">🏃 ${d.mode === 'audio-only' ? 'solo audio' : MOTION_LABELS[d.motion?.level || 0]}</span>
          <span class="chip" data-level="${d.cry?.level || 0}">🔊 ${CRY_LABELS[d.cry?.level || 0]}</span>`
    : '<span class="chip chip-off">📵 nessun dato</span>'}
        </span>
      </button>`;
    }).join('');
    $$('.cam-item', el.list).forEach((b) => b.addEventListener('click', () => selectCamera(b.dataset.id, { scroll: true })));
  }

  state.unsubList = S.onSnapshot(camerasCol(), (snap) => {
    state.cameras.clear();
    snap.forEach((d) => state.cameras.set(d.id, d.data()));
    renderList();
    if (state.selectedId && state.cameras.has(state.selectedId)) {
      if (!state.unsubDoc) selectCamera(state.selectedId);
    } else if (!state.selectedId && state.cameras.size === 1) {
      selectCamera(state.cameras.keys().next().value);
    }
  }, (err) => toast(`Errore Firestore: ${err.message}`, 'error', 6000));

  // ----- dettaglio -----
  function selectCamera(id, { scroll = false } = {}) {
    if (state.selectedId !== id) {
      state.resumeListen = false;
      stopListen();
      stopStream();
    }
    if (scroll) window.scrollTo({ top: 0, behavior: 'smooth' });
    state.selectedId = id;
    prefs.setSelectedCamera(id);
    state.lastAlert = { motion: 0, cry: 0 };
    state.wasOnline = null;
    state.remoteDirty = false;
    renderList();
    el.detail.hidden = false;
    state.unsubDoc?.();
    state.unsubEvents?.();
    state.unsubDoc = S.onSnapshot(cameraDoc(id), (snap) => {
      if (!snap.exists()) {
        el.name.textContent = 'Camera rimossa';
        return;
      }
      updateDetail(snap.data());
    });
    state.unsubEvents = S.onSnapshot(
      S.query(eventsCol(id), S.orderBy('tsLocal', 'desc'), S.limit(50)),
      (snap) => renderEvents(snap.docs.map((d) => d.data())),
      (err) => console.error(err),
    );
    if (state.staleTimer) clearInterval(state.staleTimer);
    state.staleTimer = setInterval(() => {
      const d = state.cameras.get(state.selectedId);
      if (d) updateDetail(d);
      renderList();
    }, 10000);
  }

  function updateDetail(d) {
    const now = Date.now();
    const online = isOnline(d, now);
    el.name.textContent = d.name || 'Camera';
    el.eventsCam.textContent = `Camera: ${d.name || 'Camera'}`;
    el.rCamName.textContent = `(${d.name || 'Camera'})`;
    el.status.textContent = online ? 'online' : 'offline';
    el.status.className = `badge ${online ? 'on' : 'off'}`;
    el.seen.textContent = `Ultimo segnale: ${formatAgo(tsToMillis(d.lastSeen), now)}`;
    state.napStartedAt = online && typeof d.napStartedAt === 'number' ? d.napStartedAt : null;
    el.napRestart.disabled = !online;
    renderNap();
    const battery = normalizeBattery(d.battery);
    el.battery.hidden = !battery;
    if (battery) {
      el.battery.textContent = batteryLabel(battery);
      el.battery.classList.toggle('low', isLowBattery(battery, 20));
    }
    if (online && battery && viewerPrefs.batteryAlert) {
      if (isLowBattery(battery) && !state.lowBatteryAlerted) {
        state.lowBatteryAlerted = true;
        fireAlert('battery', 2, `${d.name || 'Camera'} al ${battery.level}%: mettila in carica`, true);
      } else if (!isLowBattery(battery, LOW_BATTERY + 5)) {
        state.lowBatteryAlerted = false;
      }
    }

    const audioOnly = online && d.mode === 'audio-only';
    const motion = online && !audioOnly ? d.motion || { score: 0, level: 0 } : { score: 0, level: 0 };
    const cry = online ? d.cry || { score: 0, level: 0 } : { score: 0, level: 0 };
    el.status.textContent = online ? (audioOnly ? 'online · solo audio' : 'online') : 'offline';
    const settings = normalizeSettings(d.settings);
    const mThr = scaledThresholds(settings.motionThresholds, settings.motionSensitivity);
    renderPushInfo(d);

    // Offline: nessun dato non deve sembrare "tutto tranquillo".
    el.motion.card.classList.toggle('unavailable', !online || audioOnly);
    el.cry.card.classList.toggle('unavailable', !online);
    const seenMs = tsToMillis(d.lastSeen);
    if (!online) {
      el.offlineBanner.hidden = false;
      el.offlineBanner.textContent = `📵 Camera offline${seenMs ? ` · ultimo segnale ${formatAgo(seenMs, now)} (${formatTime(seenMs)})` : ''} · nessun dato su movimento e pianto`;
    } else {
      el.offlineBanner.hidden = true;
    }

    setLevel(el.motion.bar, el.motion.label, motion.level, MOTION_LABELS);
    el.motion.card.dataset.level = motion.level;
    setMeter(el.motion.meter, Math.min(100, ((motion.score || 0) / mThr[2]) * 75));
    if (!online) {
      el.motion.label.textContent = '—';
      el.motion.score.textContent = 'camera offline: nessun dato';
    } else if (audioOnly) {
      el.motion.label.textContent = 'Non disponibile';
      el.motion.score.textContent = 'schermo della camera spento: solo audio';
    } else {
      el.motion.score.textContent = `${Number(motion.score || 0).toFixed(1)} % pixel in movimento`;
    }

    setLevel(el.cry.bar, el.cry.label, cry.level, CRY_LABELS);
    el.cry.card.dataset.level = cry.level;
    setMeter(el.cry.meter, cry.score || 0);
    if (!online) {
      el.cry.label.textContent = '—';
      el.cry.score.textContent = 'camera offline: nessun dato';
    } else {
      el.cry.score.textContent = `punteggio ${Math.round(cry.score || 0)}`;
    }

    if (online) {
      if (!audioOnly && motion.level >= viewerPrefs.alertMotionLevel) fireAlert('motion', motion.level, `${d.name || 'Camera'} · ${formatTime(now)}`);
      else if (motion.level < viewerPrefs.alertMotionLevel) state.lastAlert.motion = 0;
      if (cry.level >= viewerPrefs.alertCryLevel) fireAlert('cry', cry.level, `${d.name || 'Camera'} · ${formatTime(now)}`);
      else if (cry.level < viewerPrefs.alertCryLevel) state.lastAlert.cry = 0;
    }

    if (state.wasOnline === true && !online && viewerPrefs.offlineAlert) {
      fireAlert('offline', 3, `${d.name || 'Camera'} non risponde più`, true);
    } else if (state.wasOnline === false && online) {
      showBanner(`${d.name || 'Camera'} è di nuovo online`, 'ok');
    }
    state.wasOnline = online;

    if (!state.remoteDirty && JSON.stringify(settings) !== JSON.stringify(state.remoteSettings)) {
      state.remoteSettings = settings;
      el.rMotion.value = settings.motionSensitivity;
      el.rCry.value = settings.crySensitivity;
      el.rMinLevel.value = String(settings.eventMinLevel);
      updateRemoteLabels();
    }
    el.vStart.disabled = !online;
    el.vListen.disabled = !online;
    if (!online && !state.stream && !state.listen) showMsg('Camera offline: video e ascolto non disponibili finché non torna online.');
    else if (online && el.vMsg.textContent.startsWith('Camera offline')) showMsg('');
    if (online && viewerPrefs.autoListen && !state.listen && !state.stream && state.autoListenTried !== state.selectedId) {
      state.autoListenTried = state.selectedId;
      startListen();
    }
  }

  function renderEvents(events) {
    if (!events.length) {
      el.events.innerHTML = '<li class="muted">Nessun evento.</li>';
      return;
    }
    el.events.innerHTML = eventListHtml(events, (e) => tsToMillis(e.ts) || e.tsLocal);
  }

  // ----- notifiche push: la camera invia, qui si spiega come iscriversi -----
  function renderPushInfo(d) {
    const p = normalizePush(d.push);
    const key = `${p.enabled}|${p.server}|${p.topic}`;
    if (key === state.pushKey) return;
    state.pushKey = key;
    if (!p.enabled || !p.topic) {
      el.pushInfo.innerHTML = '<p class="muted small">Per ricevere notifiche anche a browser chiuso e schermo spento, attiva le <b>Notifiche push (ntfy)</b> nelle Impostazioni della camera: qui comparirà il topic a cui iscriversi.</p>';
      return;
    }
    el.pushInfo.innerHTML = `
      <p class="muted small">La camera <b>${escapeHtml(d.name || 'Camera')}</b> invia le notifiche a questo topic:</p>
      ${ntfySubscribeHtml(subscribeLink(p), p.topic, p.server)}
      <div class="actions">
        <button id="push-copy-v" class="btn small">📋 Copia topic</button>
        <a class="btn small" href="${escapeHtml(subscribeLink(p))}" target="_blank" rel="noopener">↗ Apri in ntfy</a>
        <button id="push-test-v" class="btn small primary">Invia notifica di prova</button>
      </div>
      <p class="muted small" id="push-status-v"></p>`;
    $('#push-copy-v', el.pushInfo).addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(p.topic);
        toast('Topic copiato', 'ok');
      } catch {
        toast('Copia non riuscita: seleziona e copia il testo a mano', 'error');
      }
    });
    $('#push-test-v', el.pushInfo).addEventListener('click', async () => {
      const status = $('#push-status-v', el.pushInfo);
      try {
        await sendNtfy(p, { ...pushMessageFor('test', 0, d.name), click: viewerClickUrl() });
        status.textContent = 'Notifica di prova inviata: se l\'app ntfy è iscritta al topic, la vedi tra pochi secondi.';
      } catch (err) {
        status.textContent = `Invio non riuscito: ${err.message}`;
      }
    });
  }

  // ----- timer del riposino (il valore vive sulla camera; qui si mostra e si può riavviare) -----
  function renderNap() {
    el.napTime.textContent = state.napStartedAt != null ? formatDuration(Date.now() - state.napStartedAt) : '--:--';
  }
  state.napTimer = setInterval(renderNap, 1000);
  el.napRestart.addEventListener('click', async () => {
    if (!state.selectedId) return;
    const startedAt = Date.now();
    try {
      await S.setDoc(cameraDoc(state.selectedId), { napStartedAt: startedAt }, { merge: true });
      state.napStartedAt = startedAt;
      renderNap();
      toast('Timer del riposino riavviato', 'ok');
    } catch (err) {
      toast(`Riavvio non riuscito: ${err.message}`, 'error');
    }
  });

  // ----- sensibilità remota -----
  function updateRemoteLabels() {
    el.rMotionV.textContent = el.rMotion.value;
    el.rCryV.textContent = el.rCry.value;
    const base = state.remoteSettings || normalizeSettings(null);
    const mt = scaledThresholds(base.motionThresholds, el.rMotion.value).map((t) => t.toFixed(1));
    const ct = scaledThresholds(base.cryThresholds, el.rCry.value).map((t) => t.toFixed(0));
    el.rThresholds.textContent = `Soglie movimento (% pixel): ${mt.join(' / ')} · soglie pianto (punteggio): ${ct.join(' / ')}`;
  }
  [el.rMotion, el.rCry, el.rMinLevel].forEach((i) => i.addEventListener('input', () => {
    state.remoteDirty = true;
    updateRemoteLabels();
  }));
  el.rSave.addEventListener('click', async () => {
    if (!state.selectedId) return;
    const settings = normalizeSettings({
      ...(state.remoteSettings || {}),
      motionSensitivity: el.rMotion.value,
      crySensitivity: el.rCry.value,
      eventMinLevel: el.rMinLevel.value,
    });
    try {
      await S.setDoc(cameraDoc(state.selectedId), { settings }, { merge: true });
      state.remoteSettings = settings;
      state.remoteDirty = false;
      toast('Impostazioni inviate alla camera', 'ok');
    } catch (err) {
      toast(`Invio fallito: ${err.message}`, 'error');
    }
  });
  updateRemoteLabels();

  // ----- video -----
  const CONN_LABELS = {
    idle: ['Non connesso', 'off'],
    requesting: ['Richiesta inviata…', 'wait'],
    connecting: ['Connessione…', 'wait'],
    connected: ['In diretta', 'on'],
    disconnected: ['Segnale perso…', 'wait'],
    error: ['Errore', 'off'],
  };
  const CONN_HINTS = {
    requesting: 'In attesa che la camera risponda. Se resta qui, controlla che il monitoraggio sia attivo sulla camera.',
    connecting: 'Negoziazione in corso…',
    disconnected: 'Il collegamento si è interrotto, riprovo per qualche secondo…',
  };
  function showMsg(text, kind = 'muted') {
    el.vMsg.hidden = !text;
    el.vMsg.textContent = text || '';
    el.vMsg.className = `small ${kind}`;
  }
  function setConn(status, message) {
    if (status === 'muted') {
      el.video.muted = true;
      setMuteButton();
      showMsg('Il browser ha avviato il video senza audio: tocca l\'altoparlante nell\'anteprima per attivarlo.');
      return;
    }
    const [label, cls] = CONN_LABELS[status] || CONN_LABELS.idle;
    el.conn.textContent = label;
    el.conn.className = `badge ${cls}`;
    const active = status !== 'idle' && status !== 'error';
    el.vStart.hidden = active;
    el.vStop.hidden = !active;
    el.vMute.hidden = status !== 'connected';
    el.nightRow.hidden = status !== 'connected';
    el.vHint.hidden = status !== 'connected';
    if (status === 'error') {
      if (message) toast(message, 'error', 6000);
      showMsg(message ? `Video non avviato: ${message}` : 'Video non avviato.', 'error');
    } else if (status === 'idle') {
      if (!el.vMsg.classList.contains('error')) showMsg('');
    } else {
      showMsg(CONN_HINTS[status] || '');
    }
    if (status === 'error' || status === 'idle') state.stream = null;
  }

  async function startStream() {
    if (!state.selectedId || state.stream) return;
    unlockAudio();
    showMsg('');
    if (state.listen) {
      // Il video porta già l'audio: l'ascolto riprende quando il video viene fermato.
      state.resumeListen = true;
      await stopListen();
    }
    el.video.muted = false;
    setMuteButton();
    state.stream = new ViewerStream({
      callsRef: callsCol(state.selectedId),
      videoEl: el.video,
      viewerId: getDeviceId(),
      onStatus: setConn,
    });
    try {
      await state.stream.start();
    } catch (err) {
      setConn('error', err.message);
    }
  }
  function stopStream() {
    state.stream?.stop();
    state.stream = null;
    setConn('idle');
    if (state.resumeListen) {
      state.resumeListen = false;
      startListen();
    }
  }
  el.vStart.addEventListener('click', startStream);
  el.vStop.addEventListener('click', () => {
    stopStream();
  });

  // ----- ascolto (solo audio): pochi kbit/s, continua anche con la camera a schermo spento -----
  const LISTEN_LABELS = {
    requesting: '🎧 Richiesta inviata…',
    connecting: '🎧 Connessione…',
    connected: '🎧 In ascolto',
    disconnected: '🎧 Segnale perso…',
  };
  function setListen(status, message) {
    if (status === 'muted') {
      el.listenUnmute.hidden = false;
      el.listenStatus.textContent = '🎧 Audio bloccato dal browser';
      return;
    }
    const active = status !== 'idle' && status !== 'error';
    el.listenRow.hidden = !active;
    el.vListen.hidden = active;
    el.vListenStop.hidden = !active;
    el.listenStatus.textContent = LISTEN_LABELS[status] || '🎧';
    if (status === 'connected') startListenMeter();
    else stopListenMeter();
    if (status === 'error') {
      if (message) toast(`Ascolto non avviato: ${message}`, 'error', 6000);
      showMsg(message ? `Ascolto non avviato: ${message}` : 'Ascolto non avviato.', 'error');
    }
    if (status === 'error' || status === 'idle') state.listen = null;
  }

  async function startListen() {
    if (!state.selectedId || state.listen) return;
    if (state.stream) {
      // "Ascolta" con il video in corso = passare al solo audio.
      state.resumeListen = false;
      stopStream();
    }
    unlockAudio();
    el.audio.muted = false;
    el.listenUnmute.hidden = true;
    state.listen = new ViewerStream({
      callsRef: callsCol(state.selectedId),
      videoEl: el.audio,
      viewerId: getDeviceId(),
      kind: 'audio',
      onStatus: setListen,
    });
    try {
      await state.listen.start();
    } catch (err) {
      setListen('error', err.message);
    }
  }
  async function stopListen() {
    const l = state.listen;
    state.listen = null;
    await l?.stop();
    setListen('idle');
  }
  el.vListen.addEventListener('click', startListen);
  el.vListenStop.addEventListener('click', () => {
    state.resumeListen = false;
    stopListen();
  });
  el.listenUnmute.addEventListener('click', () => {
    el.audio.muted = false;
    el.audio.play().then(() => {
      el.listenUnmute.hidden = true;
      el.listenStatus.textContent = LISTEN_LABELS.connected;
    }).catch(() => {});
  });

  // Indicatore del livello sonoro ricevuto: conferma che l'audio sta arrivando.
  function startListenMeter() {
    stopListenMeter();
    const stream = state.listen?.remoteStream;
    if (!stream || !stream.getAudioTracks().length) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      state.listenCtx = new Ctx();
      const source = state.listenCtx.createMediaStreamSource(stream);
      const analyser = state.listenCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      state.listenMeterTimer = setInterval(() => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const x = (data[i] - 128) / 128;
          sum += x * x;
        }
        const rms = Math.sqrt(sum / data.length);
        setMeter(el.listenMeter, Math.min(100, rms * 300));
      }, 100);
    } catch (err) {
      console.info('Indicatore audio non disponibile', err);
    }
  }
  function stopListenMeter() {
    if (state.listenMeterTimer) clearInterval(state.listenMeterTimer);
    state.listenMeterTimer = null;
    state.listenCtx?.close().catch(() => {});
    state.listenCtx = null;
    setMeter(el.listenMeter, 0);
  }
  // ----- visione notturna (filtro sul video ricevuto, nessun costo per la camera) -----
  function applyNightFilter() {
    const level = Number(viewerPrefs.nightLevel) || 0;
    const t = level / 100;
    el.nLevel.value = String(level);
    el.nLevelV.textContent = level ? `${level} %` : 'off';
    el.nGray.checked = !!viewerPrefs.nightGray;
    const gamma = (1 - 0.6 * t).toFixed(2); // <1 schiarisce le ombre senza bruciare le luci
    ['ng-r', 'ng-g', 'ng-b'].forEach((id) => $(`#${id}`, root)?.setAttribute('exponent', gamma));
    const parts = [];
    if (t > 0) parts.push('url(#night-gamma)', `brightness(${(1 + 0.8 * t).toFixed(2)})`, `contrast(${(1 + 0.25 * t).toFixed(2)})`);
    if (viewerPrefs.nightGray) parts.push('saturate(0)');
    el.video.style.filter = parts.join(' ');
  }
  el.nLevel.addEventListener('input', () => {
    viewerPrefs.nightLevel = Number(el.nLevel.value);
    prefs.setViewerPrefs(viewerPrefs);
    applyNightFilter();
  });
  el.nGray.addEventListener('change', () => {
    viewerPrefs.nightGray = el.nGray.checked;
    prefs.setViewerPrefs(viewerPrefs);
    applyNightFilter();
  });
  applyNightFilter();

  // ----- zoom e schermo intero -----
  const zoom = attachZoom(el.preview, el.video, {
    onChange: (scale) => {
      el.zLevel.textContent = `${scale.toFixed(1).replace(/\.0$/, '')}×`;
      el.zOut.disabled = scale <= 1;
    },
  });
  const fullscreen = attachFullscreen(el.preview, {
    onChange: (active) => {
      el.zFs.textContent = active ? '✕' : '⛶';
      el.zFs.title = active ? 'Esci da schermo intero' : 'Schermo intero';
    },
  });
  el.zIn.addEventListener('click', () => zoom.zoomIn());
  el.zOut.addEventListener('click', () => zoom.zoomOut());
  el.zLevel.addEventListener('click', () => zoom.reset());
  el.zFs.addEventListener('click', () => fullscreen.toggle());
  el.zOut.disabled = true;

  function setMuteButton() {
    const muted = el.video.muted;
    el.vMute.textContent = muted ? '🔇' : '🔈';
    const label = muted ? 'Attiva audio' : 'Disattiva audio';
    el.vMute.title = label;
    el.vMute.setAttribute('aria-label', label);
    el.vMute.setAttribute('aria-pressed', String(muted));
  }
  el.vMute.addEventListener('click', () => {
    el.video.muted = !el.video.muted;
    if (!el.video.muted) el.video.play().catch(() => {});
    setMuteButton();
  });
  bindLevelDetails(root);

  if (state.selectedId && !state.cameras.has(state.selectedId)) {
    // Verrà selezionata appena arriva l'elenco.
  }

  return {
    onRoute: (sub) => showSubpage(root, { events: 'sub-events', settings: 'sub-settings' }[sub] || null),
    cleanup: () => {
      showSubpage(root, null);
      zoom.destroy();
      fullscreen.destroy();
      state.resumeListen = false;
      stopListen();
      stopStream();
    state.unsubList?.();
    state.unsubDoc?.();
    state.unsubEvents?.();
      if (state.staleTimer) clearInterval(state.staleTimer);
      if (state.napTimer) clearInterval(state.napTimer);
      if (state.bannerTimer) clearTimeout(state.bannerTimer);
      state.wakeLock.destroy();
    },
  };
}

function levelOptions(labels) {
  return [1, 2, 3].map((l) => `<option value="${l}">${l} · ${labels[l]}</option>`).join('');
}
