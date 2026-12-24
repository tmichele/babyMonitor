// Ruolo camera: cattura audio/video, rileva movimento e pianto, pubblica stato ed eventi,
// trasmette il video ai visualizzatori che lo richiedono.
import { S, auth, cameraDoc, eventsCol, callsCol } from '../firebase.js';
import { MotionDetector } from '../detection/motion.js';
import { CryDetector } from '../detection/cry.js';
import {
  MOTION_LABELS, CRY_LABELS, LevelTracker, scoreToLevel, scaledThresholds,
  normalizeSettings, settingsEqual, shouldLogEvent, DEFAULT_SETTINGS,
} from '../detection/levels.js';
import { CameraStreamer } from '../rtc.js';
import { getDeviceId, getDeviceName, setDeviceName, prefs } from '../config.js';
import {
  $, toast, throttle, escapeHtml, formatTime, setLevel, setMeter, levelCardHtml, subpageHtml, showSubpage,
  formatDuration, formatDurationWords, eventListHtml, accountCardHtml, appearanceCardHtml, bindLevelDetails, ntfySubscribeHtml,
} from '../ui.js';
import { WakeLockKeeper } from '../alerts.js';
import { watchBattery, batteryLabel, isLowBattery } from '../battery.js';
import { normalizePush, randomTopic, subscribeLink, sendNtfy, pushMessageFor, viewerClickUrl, DEFAULT_NTFY_SERVER } from '../push.js';

const HEARTBEAT_MS = 20000;
const STATE_PUBLISH_MS = 1500;

function randomSessionId() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

export function renderCamera(root) {
  const cameraId = getDeviceId();
  let settings = normalizeSettings(prefs.getCameraSettings());

  root.innerHTML = `
  <section class="view camera-view">
    <div class="card">
      <div class="card-head">
        <h3 class="section-title">📷 Monitoraggio</h3>
        <span class="muted small" id="cam-name-label">${escapeHtml(getDeviceName())}</span>
      </div>
      <div class="preview">
        <video id="cam-video" autoplay muted playsinline></video>
        <canvas id="cam-overlay" class="overlay"></canvas>
        <div id="cam-status" class="badge off">Non attiva</div>
        <div id="cam-viewers" class="badge viewers" hidden></div>
        <div id="cam-battery" class="badge battery bottom" hidden></div>
      </div>
      <div class="actions">
        <button id="cam-start" class="btn primary big">▶ Avvia monitoraggio</button>
        <button id="cam-dark" class="btn primary big" hidden>🌙 Schermo scuro</button>
        <button id="cam-stop" class="btn" hidden>■ Ferma</button>
      </div>
      <div class="nap-row" id="nap-row" hidden>
        <span class="nap-label">😴 Riposino</span>
        <span class="nap-time" id="nap-time">00:00</span>
        <button id="nap-restart" class="btn small" title="Riavvia il timer del riposino">↻ Riavvia</button>
      </div>
      <div class="grid-2 levels">
        ${levelCardHtml('motion', 'Movimento', '🏃')}
        ${levelCardHtml('cry', 'Pianto', '🔊')}
      </div>
      <p class="muted small">Il timer del riposino parte con il monitoraggio; "Riavvia" lo azzera (anche dal visualizzatore) e registra la durata negli eventi.</p>
    </div>
  </section>

  ${subpageHtml('sub-events', '🕒 Eventi recenti', '#/camera', `
    <div class="card">
      <ul id="cam-events" class="events"><li class="muted">Nessun evento.</li></ul>
    </div>`)}

  ${subpageHtml('sub-settings', '⚙️ Impostazioni', '#/camera', `
    <div class="card">
      <h3 class="section-title">📱 Dispositivo</h3>
      <div class="row">
        <label class="grow">Nome camera <input id="cam-name" maxlength="40" value="${escapeHtml(getDeviceName())}"></label>
        <label class="grow">Videocamera <select id="cam-source"><option value="">Predefinita (posteriore)</option></select></label>
      </div>
      <label class="check"><input type="checkbox" id="cam-keep-on"> Tieni lo schermo acceso (usa "Schermo scuro" di notte)</label>
      <label class="check"><input type="checkbox" id="cam-night"> 🌙 Modalità notte (esposizione più lunga, 10 fps)</label>
      <p class="muted small" id="cam-night-status">Con poca luce chiede alla fotocamera di esporre di più e di rallentare i fotogrammi. Il rilevatore di movimento si adatta da solo al rumore del sensore.</p>
      <p class="muted small">Su Android, a schermo spento o con l'app in secondo piano, continuano la rilevazione del <b>pianto</b> e l'audio in diretta
      (modalità <b>solo audio</b>); il <b>movimento</b> riprende quando riaccendi lo schermo. Su iPhone il monitoraggio si ferma a schermo spento.</p>
    </div>
    <div class="card">
      <h3 class="section-title">🎚️ Sensibilità</h3>
      <label class="range">Movimento <span id="set-motion-v"></span>
        <input type="range" id="set-motion" min="1" max="10" step="1">
        <span class="range-ends"><span>meno sensibile</span><span>più sensibile</span></span></label>
      <label class="range">Pianto <span id="set-cry-v"></span>
        <input type="range" id="set-cry" min="1" max="10" step="1">
        <span class="range-ends"><span>meno sensibile</span><span>più sensibile</span></span></label>
      <label>Registra eventi da livello
        <select id="set-minlevel">
          <option value="1">1 · Leggero / Rumore</option>
          <option value="2">2 · Moderato / Lamento</option>
          <option value="3">3 · Intenso / Pianto</option>
        </select>
      </label>
      <p class="muted small">Modificabili anche dal visualizzatore.</p>
      <p class="muted small" id="cam-thresholds"></p>
    </div>
    <div class="card" id="push-card">
      <h3 class="section-title">📣 Notifiche push (ntfy)</h3>
      <p class="muted small">Notifiche di sistema sul telefono di chi guarda <b>anche a browser chiuso e schermo spento</b>, inviate da questa camera tramite il servizio gratuito ntfy. Il nome del topic è la "chiave": non condividerlo.</p>
      <label class="check"><input type="checkbox" id="push-enabled"> Invia notifiche push</label>
      <div class="row">
        <label class="grow">Topic <input id="push-topic" spellcheck="false" autocapitalize="off"></label>
        <label class="grow">Server <input id="push-server" spellcheck="false" autocapitalize="off" placeholder="${DEFAULT_NTFY_SERVER}"></label>
      </div>
      <div class="actions">
        <button id="push-new-topic" class="btn small">🎲 Nuovo topic</button>
        <button id="push-copy" class="btn small">📋 Copia topic</button>
        <button id="push-test" class="btn small primary">Invia notifica di prova</button>
      </div>
      <div class="row">
        <label class="grow">Pianto da livello
          <select id="push-cry"><option value="1">1 · Rumore</option><option value="2">2 · Lamento</option><option value="3">3 · Pianto</option></select></label>
        <label class="grow">Movimento da livello
          <select id="push-motion"><option value="1">1 · Leggero</option><option value="2">2 · Moderato</option><option value="3">3 · Intenso</option></select></label>
      </div>
      <label class="check"><input type="checkbox" id="push-battery"> Avvisa quando la batteria della camera è scarica</label>
      <p class="muted small" id="push-status"></p>
      <div id="push-howto"></div>
    </div>
    ${appearanceCardHtml(prefs.getTheme())}
    ${accountCardHtml(auth?.currentUser?.email)}`)}

  <div id="dark-screen" class="dark-screen" hidden>
    <div class="dark-content">
      <div class="dark-levels"><span id="dark-motion">Fermo</span> · <span id="dark-cry">Silenzio</span></div>
      <div class="dark-nap" id="dark-nap"></div>
      <p>Tocca per riaccendere lo schermo</p>
    </div>
  </div>`;

  const el = {
    name: $('#cam-name', root),
    nameLabel: $('#cam-name-label', root),
    napRow: $('#nap-row', root),
    napTime: $('#nap-time', root),
    napRestart: $('#nap-restart', root),
    darkNap: $('#dark-nap', root),
    source: $('#cam-source', root),
    video: $('#cam-video', root),
    overlay: $('#cam-overlay', root),
    status: $('#cam-status', root),
    keepOn: $('#cam-keep-on', root),
    night: $('#cam-night', root),
    nightStatus: $('#cam-night-status', root),
    pushEnabled: $('#push-enabled', root),
    pushTopic: $('#push-topic', root),
    pushServer: $('#push-server', root),
    pushNewTopic: $('#push-new-topic', root),
    pushCopy: $('#push-copy', root),
    pushTest: $('#push-test', root),
    pushCry: $('#push-cry', root),
    pushMotion: $('#push-motion', root),
    pushBattery: $('#push-battery', root),
    pushStatus: $('#push-status', root),
    pushHowto: $('#push-howto', root),
    viewers: $('#cam-viewers', root),
    battery: $('#cam-battery', root),
    start: $('#cam-start', root),
    stop: $('#cam-stop', root),
    dark: $('#cam-dark', root),
    darkScreen: $('#dark-screen', root),
    darkMotion: $('#dark-motion', root),
    darkCry: $('#dark-cry', root),
    events: $('#cam-events', root),
    setMotion: $('#set-motion', root),
    setMotionV: $('#set-motion-v', root),
    setCry: $('#set-cry', root),
    setCryV: $('#set-cry-v', root),
    setMinLevel: $('#set-minlevel', root),
    thresholds: $('#cam-thresholds', root),
    motion: { bar: $('#motion-bar', root), label: $('#motion-label', root), meter: $('#motion-meter', root), score: $('#motion-score', root), card: $('#motion-card', root) },
    cry: { bar: $('#cry-bar', root), label: $('#cry-label', root), meter: $('#cry-meter', root), score: $('#cry-score', root), card: $('#cry-card', root) },
  };

  const state = {
    running: false,
    sessionId: null,
    audioOnly: false,
    lastHeartbeat: 0,
    battery: null,
    unwatchBattery: null,
    push: normalizePush(prefs.getPush()),
    pushBatteryNotified: false,
    napStartedAt: null,
    napTimer: null,
    stream: null,
    motionDet: null,
    cryDet: null,
    streamer: null,
    heartbeat: null,
    unsubDoc: null,
    motionTracker: new LevelTracker({ holdMs: settings.holdMs }),
    cryTracker: new LevelTracker({ holdMs: settings.holdMs }),
    motion: { score: 0, level: 0 },
    cry: { score: 0, level: 0 },
    lastEvent: { motion: null, cry: null },
    localEvents: [],
    wakeLock: new WakeLockKeeper(),
  };

  const docRef = () => cameraDoc(cameraId);

  // ----- impostazioni -----
  function applySettingsToUi() {
    el.setMotion.value = settings.motionSensitivity;
    el.setMotionV.textContent = settings.motionSensitivity;
    el.setCry.value = settings.crySensitivity;
    el.setCryV.textContent = settings.crySensitivity;
    el.setMinLevel.value = String(settings.eventMinLevel);
    state.motionTracker.holdMs = settings.holdMs;
    state.cryTracker.holdMs = settings.holdMs;
    const mt = scaledThresholds(settings.motionThresholds, settings.motionSensitivity).map((t) => t.toFixed(1));
    const ct = scaledThresholds(settings.cryThresholds, settings.crySensitivity).map((t) => t.toFixed(0));
    el.thresholds.textContent = `Soglie movimento (% pixel): ${mt.join(' / ')} · soglie pianto (punteggio): ${ct.join(' / ')}`;
  }

  const persistSettings = throttle(async () => {
    prefs.setCameraSettings(settings);
    if (!state.running) return;
    try {
      await S.setDoc(docRef(), { settings }, { merge: true });
    } catch (err) {
      console.error(err);
    }
  }, 600);

  function onSettingsInput() {
    settings = normalizeSettings({
      ...settings,
      motionSensitivity: el.setMotion.value,
      crySensitivity: el.setCry.value,
      eventMinLevel: el.setMinLevel.value,
    });
    applySettingsToUi();
    persistSettings();
  }
  el.setMotion.addEventListener('input', onSettingsInput);
  el.setCry.addEventListener('input', onSettingsInput);
  el.setMinLevel.addEventListener('change', onSettingsInput);
  applySettingsToUi();

  el.name.addEventListener('change', () => {
    setDeviceName(el.name.value);
    el.name.value = getDeviceName();
    el.nameLabel.textContent = getDeviceName();
    if (state.running) S.setDoc(docRef(), { name: getDeviceName() }, { merge: true }).catch(() => {});
  });

  // ----- sorgenti video -----
  async function refreshSources() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const current = prefs.getVideoSource() || '';
      const videos = devices.filter((d) => d.kind === 'videoinput');
      el.source.innerHTML = '<option value="">Predefinita (posteriore)</option>' + videos.map((d, i) => (
        `<option value="${escapeHtml(d.deviceId)}">${escapeHtml(d.label || `Videocamera ${i + 1}`)}</option>`
      )).join('');
      el.source.value = videos.some((d) => d.deviceId === current) ? current : '';
    } catch {
      /* ignora */
    }
  }
  el.source.addEventListener('change', async () => {
    prefs.setVideoSource(el.source.value || null);
    if (state.running) {
      try {
        await switchStream();
      } catch (err) {
        toast(`Impossibile cambiare videocamera: ${err.message}`, 'error');
      }
    }
  });
  refreshSources();

  function mediaConstraints() {
    const deviceId = prefs.getVideoSource();
    return {
      video: deviceId
        ? { deviceId: { exact: deviceId }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 15, max: 24 } }
        : { facingMode: 'environment', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 15, max: 24 } },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    };
  }

  async function openStream() {
    try {
      return await navigator.mediaDevices.getUserMedia(mediaConstraints());
    } catch (err) {
      if (err.name === 'OverconstrainedError' || err.name === 'NotFoundError') {
        prefs.setVideoSource(null);
        return navigator.mediaDevices.getUserMedia({ video: true, audio: mediaConstraints().audio });
      }
      throw err;
    }
  }

  async function switchStream() {
    const next = await openStream();
    const old = state.stream;
    state.stream = next;
    el.video.srcObject = next;
    state.streamer?.replaceStream(next);
    watchVideoTrack();
    updateMode();
    if (prefs.getCameraNightMode()) applyNightMode(true);
    await restartCryDetector();
    old?.getTracks().forEach((t) => t.stop());
  }

  // ----- rilevazione -----
  function onMotion({ smoothed, brightness, pixelDelta, noise }) {
    if (state.audioOnly) return;
    const thr = scaledThresholds(settings.motionThresholds, settings.motionSensitivity);
    const level = state.motionTracker.update(scoreToLevel(smoothed, thr));
    const changed = level !== state.motion.level;
    state.motion = { score: Math.round(smoothed * 10) / 10, level };
    setLevel(el.motion.bar, el.motion.label, level, MOTION_LABELS);
    el.motion.card.dataset.level = level;
    setMeter(el.motion.meter, Math.min(100, (smoothed / thr[2]) * 75));
    const light = Math.round(((brightness ?? 0) / 255) * 100);
    const adaptive = pixelDelta > 28 ? ` · soglia adattiva ${pixelDelta} (rumore ${noise})` : '';
    el.motion.score.textContent = `${state.motion.score.toFixed(1)} % pixel in movimento · luce ${light} %${adaptive}`;
    el.darkMotion.textContent = MOTION_LABELS[level];
    maybeLogEvent('motion', level, state.motion.score);
    if (changed) publishStateNow();
    else publishState();
  }

  function onCry({ smoothed, db, bandRatio }) {
    const thr = scaledThresholds(settings.cryThresholds, settings.crySensitivity);
    const level = state.cryTracker.update(scoreToLevel(smoothed, thr));
    const changed = level !== state.cry.level;
    state.cry = { score: Math.round(smoothed), level };
    setLevel(el.cry.bar, el.cry.label, level, CRY_LABELS);
    el.cry.card.dataset.level = level;
    setMeter(el.cry.meter, smoothed);
    el.cry.score.textContent = `punteggio ${state.cry.score} · ${db > -99 ? db.toFixed(0) : '-∞'} dB · banda ${(bandRatio * 100).toFixed(0)} %`;
    el.darkCry.textContent = CRY_LABELS[level];
    maybeLogEvent('cry', level, state.cry.score);
    if (changed) publishStateNow();
    else publishState();
    if (Date.now() - state.lastHeartbeat > HEARTBEAT_MS) heartbeat();
  }

  // ----- modalità solo audio (schermo spento / app in secondo piano) -----
  function videoTrack() {
    return state.stream?.getVideoTracks()[0] || null;
  }

  function updateMode() {
    if (!state.running) return;
    const track = videoTrack();
    const audioOnly = document.visibilityState === 'hidden' || !!track?.muted || !track;
    if (audioOnly === state.audioOnly) return;
    state.audioOnly = audioOnly;
    if (audioOnly) {
      state.motionTracker.reset();
      state.motion = { score: 0, level: 0, unavailable: true };
      setLevel(el.motion.bar, el.motion.label, 0, MOTION_LABELS);
      el.motion.label.textContent = 'Non disponibile';
      el.motion.card.dataset.level = 0;
      setMeter(el.motion.meter, 0);
      el.motion.score.textContent = 'video sospeso: solo audio';
      el.status.textContent = 'In ascolto (solo audio)';
    } else {
      state.motion = { score: 0, level: 0 };
      el.status.textContent = 'In ascolto';
    }
    S.setDoc(docRef(), { mode: audioOnly ? 'audio-only' : 'full', motion: state.motion, lastSeen: S.serverTimestamp() }, { merge: true }).catch(() => {});
  }

  function watchVideoTrack() {
    const track = videoTrack();
    if (!track) return;
    track.addEventListener('mute', updateMode);
    track.addEventListener('unmute', updateMode);
    track.addEventListener('ended', updateMode);
  }

  // ----- modalità notte (controlli della fotocamera) -----
  async function tryConstraints(track, constraints) {
    try {
      await track.applyConstraints(constraints);
      return true;
    } catch (err) {
      console.info('Vincolo rifiutato', JSON.stringify(constraints), err?.message || err);
      return false;
    }
  }

  function clampToRange(value, range) {
    const min = Number.isFinite(range?.min) ? range.min : -Infinity;
    const max = Number.isFinite(range?.max) ? range.max : Infinity;
    return Math.min(max, Math.max(min, value));
  }

  async function applyNightMode(enabled) {
    const track = videoTrack();
    if (!track) return;
    const caps = track.getCapabilities?.() || {};
    console.info('Capacità fotocamera', caps);
    const done = [];
    const missing = [];

    // 1. frequenza fotogrammi: meno fotogrammi, più luce per ciascuno
    if (caps.frameRate) {
      const fps = enabled ? clampToRange(10, caps.frameRate) : 15;
      const ok = await tryConstraints(track, { frameRate: enabled ? { ideal: fps, max: Math.max(fps, 12) } : { ideal: 15, max: 24 } });
      (ok ? done : missing).push(`${fps} fps`);
    } else {
      missing.push('frequenza fotogrammi');
    }

    // 2. esposizione: prima la compensazione (resta automatica), poi il tempo manuale + ISO
    let exposure = 'non regolabile';
    const modes = caps.exposureMode || [];
    if (caps.exposureCompensation && Number.isFinite(caps.exposureCompensation.max)) {
      const { min, max } = caps.exposureCompensation;
      const target = enabled ? max : clampToRange(0, caps.exposureCompensation);
      if (modes.includes('continuous')) await tryConstraints(track, { advanced: [{ exposureMode: 'continuous' }] });
      if (await tryConstraints(track, { advanced: [{ exposureCompensation: target }] })) {
        exposure = enabled ? `compensazione +${max}` : 'compensazione 0';
      } else {
        console.info('Compensazione esposizione rifiutata', { min, max, target });
      }
    }
    if (exposure === 'non regolabile' && enabled && modes.includes('manual') && caps.exposureTime) {
      // exposureTime è in unità di 100 µs: 800 = 80 ms, compatibile con 10 fps
      const time = clampToRange(800, caps.exposureTime);
      const adv = { exposureMode: 'manual', exposureTime: time };
      if (caps.iso) adv.iso = clampToRange(Math.round(caps.iso.max * 0.75), caps.iso);
      if (await tryConstraints(track, { advanced: [adv] })) {
        exposure = `manuale ${Math.round(time / 10)} ms${adv.iso ? ` · ISO ${adv.iso}` : ''}`;
      } else if (await tryConstraints(track, { advanced: [{ exposureMode: 'manual' }, { exposureTime: time }] })) {
        exposure = `manuale ${Math.round(time / 10)} ms`;
      }
    }
    if (!enabled && modes.includes('continuous')) await tryConstraints(track, { advanced: [{ exposureMode: 'continuous' }] });
    if (caps.whiteBalanceMode?.includes('continuous')) await tryConstraints(track, { advanced: [{ whiteBalanceMode: 'continuous' }] });

    // 3. riepilogo
    const st = track.getSettings?.() || {};
    const fpsReal = st.frameRate ? `${Math.round(st.frameRate)} fps` : null;
    const available = Object.keys(caps)
      .filter((k) => ['exposureMode', 'exposureCompensation', 'exposureTime', 'iso', 'brightness', 'contrast', 'torch', 'zoom', 'focusMode', 'whiteBalanceMode'].includes(k))
      .map((k) => (Array.isArray(caps[k]) ? `${k}(${caps[k].join('/')})` : k));
    if (enabled) {
      const parts = [fpsReal || done[0], `esposizione ${exposure}`].filter(Boolean);
      const hint = exposure === 'non regolabile'
        ? ' Questo telefono non permette al browser di regolare l\'esposizione: usa la Visione notturna sul visualizzatore e una luce notturna tenue.'
        : '';
      el.nightStatus.textContent = `Modalità notte attiva · ${parts.join(' · ')}.${hint} Controlli esposti dal dispositivo: ${available.length ? available.join(', ') : 'nessuno'}.`;
    } else {
      el.nightStatus.textContent = 'Modalità notte disattivata: impostazioni automatiche della fotocamera.';
    }
  }

  function heartbeat() {
    if (!state.running) return;
    state.lastHeartbeat = Date.now();
    S.setDoc(docRef(), { status: 'online', monitoring: true, battery: state.battery, lastSeen: S.serverTimestamp() }, { merge: true }).catch(() => {});
  }

  // ----- batteria -----
  function onBattery(b) {
    state.battery = b;
    el.battery.hidden = !b;
    if (b) {
      el.battery.textContent = batteryLabel(b);
      el.battery.classList.toggle('low', isLowBattery(b, 20));
    }
    if (state.running) S.setDoc(docRef(), { battery: b }, { merge: true }).catch(() => {});
    if (state.running && b && isLowBattery(b) && !state.pushBatteryNotified) {
      state.pushBatteryNotified = true;
      sendPush('battery', 0, { level: b.level });
    } else if (b && (b.charging || b.level > 20)) {
      state.pushBatteryNotified = false;
    }
  }
  watchBattery(onBattery).then((unwatch) => {
    state.unwatchBattery = unwatch;
  });

  async function restartCryDetector() {
    await state.cryDet?.stop();
    state.cryDet = new CryDetector(state.stream, { onUpdate: onCry });
    try {
      await state.cryDet.start();
      el.cry.card.dataset.engine = state.cryDet.engine || '';
    } catch (err) {
      toast(`Audio non disponibile: ${err.message}`, 'error');
    }
  }

  // ----- Firestore -----
  function baseDoc() {
    return {
      name: getDeviceName(),
      deviceId: cameraId,
      sessionId: state.sessionId,
      mode: 'full',
      battery: state.battery,
      napStartedAt: state.napStartedAt,
      push: publicPush(),
      status: 'online',
      monitoring: true,
      settings,
      lastSeen: S.serverTimestamp(),
      userAgent: navigator.userAgent.slice(0, 120),
    };
  }

  const publishState = throttle(() => publishStateNow(), STATE_PUBLISH_MS);
  async function publishStateNow() {
    if (!state.running) return;
    try {
      await S.setDoc(docRef(), {
        motion: state.motion,
        cry: state.cry,
        lastSeen: S.serverTimestamp(),
        updatedAt: Date.now(),
      }, { merge: true });
    } catch (err) {
      console.error('Pubblicazione stato fallita', err);
    }
  }

  async function maybeLogEvent(type, level, score) {
    const now = Date.now();
    const { log, next } = shouldLogEvent(state.lastEvent[type], level, now, settings);
    state.lastEvent[type] = next;
    if (!log) return;
    const label = type === 'motion' ? MOTION_LABELS[level] : CRY_LABELS[level];
    addLocalEvent({ type, level, label, at: now });
    sendPush(type, level);
    try {
      await S.addDoc(eventsCol(cameraId), { type, level, score, label, ts: S.serverTimestamp(), tsLocal: now });
    } catch (err) {
      console.error('Evento non registrato', err);
    }
  }

  // ----- notifiche push (ntfy) -----
  function publicPush() {
    const p = state.push;
    return { enabled: p.enabled && !!p.topic, server: p.server, topic: p.topic, motionLevel: p.motionLevel, cryLevel: p.cryLevel };
  }

  async function sendPush(type, level, extra = {}) {
    const p = state.push;
    if (!p.enabled || !p.topic) return false;
    if (type === 'cry' && level < p.cryLevel) return false;
    if (type === 'motion' && level < p.motionLevel) return false;
    if (type === 'battery' && !p.battery) return false;
    const msg = pushMessageFor(type, level, getDeviceName(), extra);
    try {
      await sendNtfy(p, { ...msg, click: viewerClickUrl() });
      el.pushStatus.textContent = `Ultima notifica inviata: ${msg.title} (${formatTime(Date.now())}).`;
      return true;
    } catch (err) {
      console.warn('Notifica ntfy non inviata', err);
      el.pushStatus.textContent = `Invio non riuscito: ${err.message}`;
      return false;
    }
  }

  function renderPushUi() {
    const p = state.push;
    el.pushEnabled.checked = p.enabled;
    el.pushTopic.value = p.topic;
    el.pushServer.value = p.server === DEFAULT_NTFY_SERVER ? '' : p.server;
    el.pushCry.value = String(p.cryLevel);
    el.pushMotion.value = String(p.motionLevel);
    el.pushBattery.checked = p.battery;
    el.pushHowto.innerHTML = p.topic ? ntfySubscribeHtml(subscribeLink(p), p.topic, p.server) : '';
    el.pushTest.disabled = !p.topic;
    if (!p.topic) el.pushStatus.textContent = 'Genera un topic per iniziare.';
  }

  function savePush(patch) {
    state.push = normalizePush({ ...state.push, ...patch });
    prefs.setPush(state.push);
    renderPushUi();
    if (state.running) S.setDoc(docRef(), { push: publicPush() }, { merge: true }).catch(() => {});
  }

  el.pushEnabled.addEventListener('change', () => {
    if (el.pushEnabled.checked && !state.push.topic) savePush({ enabled: true, topic: randomTopic() });
    else savePush({ enabled: el.pushEnabled.checked });
  });
  el.pushTopic.addEventListener('change', () => savePush({ topic: el.pushTopic.value.trim() }));
  el.pushServer.addEventListener('change', () => savePush({ server: el.pushServer.value.trim() }));
  el.pushCry.addEventListener('change', () => savePush({ cryLevel: el.pushCry.value }));
  el.pushMotion.addEventListener('change', () => savePush({ motionLevel: el.pushMotion.value }));
  el.pushBattery.addEventListener('change', () => savePush({ battery: el.pushBattery.checked }));
  el.pushNewTopic.addEventListener('click', () => {
    if (state.push.topic && !confirm('Generare un nuovo topic? I telefoni iscritti a quello attuale smetteranno di ricevere le notifiche.')) return;
    savePush({ topic: randomTopic() });
  });
  el.pushCopy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(state.push.topic);
      toast('Topic copiato', 'ok');
    } catch {
      toast('Copia non riuscita: seleziona e copia il testo a mano', 'error');
    }
  });
  el.pushTest.addEventListener('click', async () => {
    el.pushTest.disabled = true;
    const msg = pushMessageFor('test', 0, getDeviceName());
    try {
      await sendNtfy(state.push, { ...msg, click: viewerClickUrl() });
      toast('Notifica di prova inviata: controlla l\'app ntfy', 'ok', 5000);
      el.pushStatus.textContent = `Notifica di prova inviata alle ${formatTime(Date.now())}.`;
    } catch (err) {
      toast(`Invio non riuscito: ${err.message}`, 'error', 6000);
      el.pushStatus.textContent = `Invio non riuscito: ${err.message}`;
    } finally {
      el.pushTest.disabled = false;
    }
  });
  renderPushUi();

  function addLocalEvent(ev) {
    state.localEvents.unshift(ev);
    state.localEvents = state.localEvents.slice(0, 20);
    el.events.innerHTML = eventListHtml(state.localEvents, (e) => e.at);
  }

  // ----- timer del riposino -----
  function renderNap() {
    const on = state.running && state.napStartedAt != null;
    el.napRow.hidden = !state.running;
    const text = on ? formatDuration(Date.now() - state.napStartedAt) : '--:--';
    el.napTime.textContent = text;
    el.darkNap.textContent = on ? `😴 ${text}` : '';
  }

  async function logNapEnd(startedAt, endedAt, reason) {
    const duration = endedAt - startedAt;
    if (!(duration >= 60000)) return; // sotto il minuto non è un riposino
    const label = `durata ${formatDurationWords(duration)}${reason === 'stop' ? ' (monitoraggio fermato)' : ''}`;
    addLocalEvent({ type: 'nap', level: 0, label, at: endedAt });
    try {
      await S.addDoc(eventsCol(cameraId), {
        type: 'nap', level: 0, label, durationMs: duration, startedAt, ts: S.serverTimestamp(), tsLocal: endedAt,
      });
    } catch (err) {
      console.error('Evento riposino non registrato', err);
    }
  }

  /** Avvia/riavvia il timer. `startedAt` arriva dal visualizzatore quando il riavvio è remoto. */
  function startNap(startedAt = Date.now(), { publish = true, reason = 'restart' } = {}) {
    const previous = state.napStartedAt;
    if (previous != null && startedAt > previous) logNapEnd(previous, startedAt, reason);
    state.napStartedAt = startedAt;
    renderNap();
    if (publish && state.running) S.setDoc(docRef(), { napStartedAt: startedAt }, { merge: true }).catch(() => {});
  }

  function endNap(reason) {
    if (state.napStartedAt != null) logNapEnd(state.napStartedAt, Date.now(), reason);
    state.napStartedAt = null;
    renderNap();
  }

  function listenRemoteSettings() {
    state.unsubDoc = S.onSnapshot(docRef(), (snap) => {
      if (snap.metadata.hasPendingWrites || !snap.exists()) return;
      const data = snap.data();
      if (data.sessionId && data.sessionId !== state.sessionId) {
        // Un'altra scheda/dispositivo ha avviato il monitoraggio con lo stesso id: questa si ferma
        // per non rispondere due volte alle richieste video.
        stop({ takenOver: true });
        toast('Monitoraggio avviato in un\'altra scheda: questa è stata fermata.', 'error', 8000);
        return;
      }
      if (typeof data.napStartedAt === 'number' && data.napStartedAt !== state.napStartedAt) {
        startNap(data.napStartedAt, { publish: false });
        toast('Timer del riposino riavviato dal visualizzatore', 'info');
      }
      const remote = data.settings;
      if (remote && !settingsEqual(remote, settings)) {
        settings = normalizeSettings(remote);
        prefs.setCameraSettings(settings);
        applySettingsToUi();
        toast('Sensibilità aggiornata dal visualizzatore', 'info');
      }
    }, (err) => console.error(err));
  }

  // ----- avvio / stop -----
  async function start() {
    if (state.running) return;
    el.start.disabled = true;
    el.start.textContent = '⏳ Avvio…';
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('getUserMedia non disponibile: serve HTTPS o localhost.');
      state.stream = await openStream();
      el.video.srcObject = state.stream;
      await el.video.play().catch(() => {});
      await refreshSources();

      state.running = true;
      state.sessionId = randomSessionId();
      state.motionTracker.reset();
      state.cryTracker.reset();
      state.lastEvent = { motion: null, cry: null };
      state.napStartedAt = Date.now();
      renderNap();
      state.napTimer = setInterval(renderNap, 1000);

      state.motionDet = new MotionDetector(el.video, { overlay: el.overlay, onUpdate: onMotion });
      state.motionDet.start();
      await restartCryDetector();

      await S.setDoc(docRef(), baseDoc(), { merge: true });
      state.lastHeartbeat = Date.now();
      state.heartbeat = setInterval(heartbeat, HEARTBEAT_MS);
      listenRemoteSettings();
      state.audioOnly = false;
      watchVideoTrack();
      updateMode();
      if (prefs.getCameraNightMode()) applyNightMode(true);

      state.streamer = new CameraStreamer({
        stream: state.stream,
        callsRef: callsCol(cameraId),
        sessionId: state.sessionId,
        onViewersChange: ({ connected, watching, listening, total }) => {
          el.viewers.hidden = total === 0;
          const parts = [];
          if (watching) parts.push(`👁 ${watching} in visione`);
          if (listening) parts.push(`🎧 ${listening} in ascolto`);
          el.viewers.textContent = connected ? parts.join(' · ') : '⏳ connessione…';
        },
      });
      await state.streamer.start();
      if (prefs.getCameraKeepScreenOn()) state.wakeLock.request();

      el.status.textContent = 'In ascolto';
      el.status.className = 'badge on';
      el.start.hidden = true;
      el.stop.hidden = false;
      el.dark.hidden = false;
      toast('Monitoraggio avviato', 'ok');
    } catch (err) {
      console.error(err);
      toast(`Impossibile avviare: ${err.message}`, 'error', 6000);
      await stop();
    } finally {
      el.start.disabled = false;
      el.start.textContent = '▶ Avvia monitoraggio';
    }
  }

  async function stop({ unmount = false, takenOver = false } = {}) {
    const wasRunning = state.running;
    if (wasRunning && !takenOver && !unmount) sendPush('stopped', 0);
    state.running = false;
    publishState.cancel();
    persistSettings.cancel();
    if (state.heartbeat) clearInterval(state.heartbeat);
    state.heartbeat = null;
    state.unsubDoc?.();
    state.unsubDoc = null;
    state.motionDet?.stop();
    state.motionDet = null;
    await state.cryDet?.stop();
    state.cryDet = null;
    if (takenOver) state.streamer?.stopLocal?.();
    else await state.streamer?.stop();
    state.streamer = null;
    state.stream?.getTracks().forEach((t) => t.stop());
    state.stream = null;
    el.video.srcObject = null;
    state.wakeLock.release();
    if (state.napTimer) clearInterval(state.napTimer);
    state.napTimer = null;
    if (wasRunning && !takenOver) endNap('stop');
    else state.napStartedAt = null;
    renderNap();
    if (wasRunning && !takenOver) {
      try {
        await S.setDoc(docRef(), {
          status: 'offline', monitoring: false, lastSeen: S.serverTimestamp(), napStartedAt: null,
          motion: { score: 0, level: 0 }, cry: { score: 0, level: 0 },
        }, { merge: true });
      } catch {
        /* offline */
      }
    }
    if (unmount) return;
    state.motion = { score: 0, level: 0 };
    state.cry = { score: 0, level: 0 };
    setLevel(el.motion.bar, el.motion.label, 0, MOTION_LABELS);
    setLevel(el.cry.bar, el.cry.label, 0, CRY_LABELS);
    el.motion.card.dataset.level = 0;
    el.cry.card.dataset.level = 0;
    setMeter(el.motion.meter, 0);
    setMeter(el.cry.meter, 0);
    el.status.textContent = 'Non attiva';
    el.status.className = 'badge off';
    el.viewers.hidden = true;
    el.start.hidden = false;
    el.stop.hidden = true;
    el.dark.hidden = true;
    el.darkScreen.hidden = true;
  }

  el.start.addEventListener('click', start);
  el.stop.addEventListener('click', () => {
    if (!confirm('Fermare il monitoraggio? Il visualizzatore non riceverà più livelli, avvisi e video.')) return;
    stop();
  });
  bindLevelDetails(root);
  el.dark.addEventListener('click', () => {
    el.darkScreen.hidden = false;
  });
  el.darkScreen.addEventListener('click', () => {
    el.darkScreen.hidden = true;
  });

  const onBeforeUnload = (e) => {
    if (!state.running) return;
    e.preventDefault();
    e.returnValue = '';
  };
  const onPageHide = () => {
    if (!state.running) return;
    S.setDoc(docRef(), { status: 'offline', monitoring: false }, { merge: true }).catch(() => {});
  };
  window.addEventListener('beforeunload', onBeforeUnload);
  window.addEventListener('pagehide', onPageHide);
  document.addEventListener('visibilitychange', updateMode);

  el.napRestart.addEventListener('click', () => startNap());
  renderNap();
  el.night.checked = prefs.getCameraNightMode();
  el.night.addEventListener('change', () => {
    prefs.setCameraNightMode(el.night.checked);
    if (state.running) applyNightMode(el.night.checked);
    else el.nightStatus.textContent = el.night.checked ? 'Verrà applicata all\'avvio del monitoraggio.' : 'Modalità notte disattivata.';
  });
  el.keepOn.checked = prefs.getCameraKeepScreenOn();
  el.keepOn.addEventListener('change', () => {
    prefs.setCameraKeepScreenOn(el.keepOn.checked);
    if (!state.running) return;
    if (el.keepOn.checked) state.wakeLock.request();
    else state.wakeLock.release();
  });

  setLevel(el.motion.bar, el.motion.label, 0, MOTION_LABELS);
  setLevel(el.cry.bar, el.cry.label, 0, CRY_LABELS);

  return {
    onRoute: (sub) => showSubpage(root, { events: 'sub-events', settings: 'sub-settings' }[sub] || null),
    cleanup: () => {
      showSubpage(root, null);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', updateMode);
      state.unwatchBattery?.();
      state.wakeLock.destroy();
      stop({ unmount: true });
    },
  };
}

export { DEFAULT_SETTINGS };
