import { analyze, RepJudge, CONNECTIONS, JOINTS, STEPS, REASONS, CUES, TIPS } from './detector.js';
import { loadPose, poseReady, detect } from './pose.js';
import { db, save, merge, best60 } from './store.js';

const $ = (id) => document.getElementById(id);
const set = db.settings;
const video = $('video');
const stage = $('stage');
const show = (id, on) => { $(id).hidden = !on; };
const text = (id, t) => { const el = $(id); if (el.textContent !== String(t)) el.textContent = t; };
const clock = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/* ---------- estado da série ---------- */
// fora | aguardando | preparo | valendo | pausado
let phase = 'fora';
let useCamera = false;
let stream = null;
let reps = 0;
let faults = {};
let leftMs = 0;
let endAt = 0;
let ticker = 0;
let lastBeep = 0;
let standingSince = 0;
let current = null; // série exibida no resultado
let frames = 0;
let framesFrom = 0;
let session = 0; // muda a cada entrada/saída, para descartar câmera que abriu tarde
const judge = new RepJudge();

/* ---------- som, voz, vibração ---------- */
let audio = null;
function unlockSound() { // o iPhone só libera som dentro de um toque
  try {
    audio ??= new (window.AudioContext ?? window.webkitAudioContext)();
    audio.resume();
    if ('speechSynthesis' in window) speechSynthesis.speak(new SpeechSynthesisUtterance(''));
  } catch { /* sem som */ }
}
function beep(freq, ms, delay = 0) {
  if (!audio) return;
  const t = audio.currentTime + delay / 1000;
  const o = audio.createOscillator(), g = audio.createGain();
  o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.4, t + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
  o.connect(g).connect(audio.destination);
  o.start(t); o.stop(t + ms / 1000 + 0.05);
}
function say(words) {
  if (!('speechSynthesis' in window)) return false;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(String(words));
  u.lang = 'pt-BR'; u.rate = 1.3;
  speechSynthesis.speak(u);
  return true;
}
const buzz = (p) => { try { navigator.vibrate?.(p); } catch { /* sem vibração */ } };

let wake = null;
async function keepAwake() { try { wake ??= await navigator.wakeLock?.request('screen'); wake?.addEventListener('release', () => { wake = null; }); } catch { wake = null; } }
function letSleep() { wake?.release().catch(() => {}); wake = null; }

/* ---------- câmera ---------- */
function cameraHelp(err) {
  const name = err?.name ?? '';
  const inApp = /FBAN|FBAV|Instagram|WhatsApp|; wv\)/i.test(navigator.userAgent);
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || (inApp && name === 'NotAllowedError')) {
    return 'Este navegador não libera a câmera. Abra o link no Chrome (Android) ou no Safari (iPhone), e não por dentro do WhatsApp ou Instagram.';
  }
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'A câmera está bloqueada para este site. Libere e toque de novo em “Treinar com câmera”.\n'
      + 'Android: toque no ícone ao lado do endereço → Permissões → Câmera → Permitir.\n'
      + 'iPhone: toque no ícone da página na barra de endereço → Ajustes do Site → Câmera → Permitir.';
  }
  if (name === 'NotReadableError' || name === 'AbortError') return 'Outro aplicativo está usando a câmera. Feche-o e tente de novo.';
  if (name === 'NotFoundError') return 'Não encontrei câmera neste aparelho. Dá para treinar sem câmera.';
  return 'Não consegui abrir a câmera. Tente de novo.';
}
function closeCamera() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  video.srcObject = null;
}
// 4:3 usa o sensor inteiro; em 16:9 o celular corta as laterais e cabe menos corpo.
const SIZE = { width: { ideal: 1280 }, height: { ideal: 960 }, frameRate: { ideal: 30 } };
let backZoom = false; // a traseira deste aparelho abre mais que 1x pelo zoom
const isFront = (label) => /front|frente|user|selfie/i.test(label);

async function cameras() {
  try { return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput'); } catch { return []; }
}
const findWide = (list) => list.find((d) => /ultra|0[.,]5/i.test(d.label) && !isFront(d.label));

async function grab(choice) {
  try {
    return await navigator.mediaDevices.getUserMedia({ video: { ...choice, ...SIZE }, audio: false });
  } catch (e) {
    if (e.name !== 'OverconstrainedError' && e.name !== 'NotFoundError') throw e;
    return navigator.mediaDevices.getUserMedia({ video: true, audio: false });
  }
}
const zoomOf = (s) => s.getVideoTracks()[0]?.getCapabilities?.().zoom;
async function setZoom(s, zoom) {
  try { await s.getVideoTracks()[0].applyConstraints({ advanced: [{ zoom }] }); } catch { /* fica no zoom normal */ }
}

/** Abre a lente escolhida: 'user' (frontal), 'environment' (traseira), 'wide' (0,5x) ou 'id:…'. */
async function grabLens(lens, stale) {
  if (lens.startsWith('id:')) return grab({ deviceId: { exact: lens.slice(3) } });
  if (lens === 'wide') {
    // Os nomes das lentes só aparecem depois que a câmera é liberada.
    let wide = findWide(await cameras());
    let s = null;
    if (!wide) {
      s = await grab({ facingMode: { ideal: 'environment' } });
      if (stale()) return s;
      wide = findWide(await cameras());
      if (!wide) {
        const z = zoomOf(s);
        if (z?.min < 1) { backZoom = true; await setZoom(s, z.min); }
        return s;
      }
      s.getTracks().forEach((t) => t.stop());
    }
    return grab({ deviceId: { exact: wide.deviceId } });
  }
  const s = await grab({ facingMode: { ideal: lens } });
  const z = zoomOf(s);
  if (z?.min < 1) {
    if (lens === 'user') await setZoom(s, z.min); else { backZoom = true; await setZoom(s, 1); }
  }
  return s;
}

async function openCamera() {
  const mine = session;
  closeCamera();
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('sem câmera');
  const s = await grabLens(set.lens, () => mine !== session);
  if (mine !== session) { s.getTracks().forEach((t) => t.stop()); return; }
  stream = s;
  video.srcObject = s;
  stage.classList.toggle('mirror', set.lens === 'user');
  await video.play().catch(() => {});
  if (mine === session) await drawLenses();
}

let switching = false;
async function drawLenses() {
  const list = await cameras();
  const options = [['user', 'Frontal'], ['environment', 'Traseira']];
  if (findWide(list) || backZoom) options.push(['wide', 'Aberta 0,5x']);
  else {
    // Alguns Androids não dizem qual lente é a aberta: mostra as outras para experimentar.
    const now = stream?.getVideoTracks()[0]?.getSettings?.().deviceId;
    list.filter((d) => d.label && !isFront(d.label)).slice(1)
      .filter((d) => set.lens !== 'environment' || d.deviceId !== now)
      .forEach((d, i) => options.push([`id:${d.deviceId}`, `Traseira ${i + 2}`]));
  }
  $('cLens').replaceChildren(...options.map(([lens, name]) => {
    const b = document.createElement('button');
    b.textContent = name;
    b.setAttribute('aria-pressed', String(lens === set.lens));
    b.onclick = async () => {
      if (switching || lens === set.lens || phase !== 'aguardando') return;
      switching = true;
      const before = set.lens;
      set.lens = lens; standingSince = 0; smooth = null;
      hint('Trocando a câmera…');
      try { await openCamera(); save(); } catch {
        set.lens = before;
        try { await openCamera(); hint('Essa câmera não abriu.'); } catch (e) { hint(cameraHelp(e)); }
      } finally { switching = false; }
    };
    return b;
  }));
}
const cameraAlive = () => stream?.getVideoTracks()[0]?.readyState === 'live';

/* ---------- gravação ---------- */
let recorder = null;
let clipUrl = null;
function dropClip() { if (clipUrl) URL.revokeObjectURL(clipUrl); clipUrl = null; $('rPlayer').removeAttribute('src'); show('rVideo', false); }
function startRecording() {
  if (!set.record || !stream || !window.MediaRecorder) return;
  try {
    const type = ['video/mp4', 'video/webm;codecs=vp9', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t));
    const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const parts = [];
    rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    rec.onstop = () => {
      show('sRec', false);
      if (rec.discard || !parts.length) return;
      dropClip();
      const mime = rec.mimeType || 'video/webm';
      clipUrl = URL.createObjectURL(new Blob(parts, { type: mime }));
      $('rPlayer').src = clipUrl;
      $('rDownload').href = clipUrl;
      $('rDownload').download = `meio-sugado-${new Date().toISOString().slice(0, 10)}.${mime.includes('mp4') ? 'mp4' : 'webm'}`;
      show('rVideo', true);
    };
    rec.start(500);
    recorder = rec;
    show('sRec', true);
  } catch { recorder = null; }
}
function stopRecording(discard) {
  const r = recorder; recorder = null;
  if (r && r.state !== 'inactive') { r.discard = discard; r.stop(); }
}

/* ---------- fluxo da série ---------- */
function setPhase(p) {
  phase = p;
  const live = p !== 'fora';
  stage.hidden = !live;
  document.body.classList.toggle('live', live);
  stage.classList.toggle('running', p === 'valendo');
  stage.classList.toggle('waiting', p === 'aguardando');
  stage.classList.toggle('manual', !useCamera);
  text('sState', { aguardando: 'Posicione-se', preparo: 'Prepare-se', valendo: 'Valendo!', pausado: 'Pausado' }[p] ?? '');
  show('sPrep', p === 'preparo');
  show('sSteps', useCamera);
  show('tap', p === 'valendo' && !useCamera);
  show('cStart', p === 'aguardando');
  show('cPause', p === 'valendo');
  show('cResume', p === 'pausado');
  show('cPlus', p === 'valendo' || p === 'pausado');
  show('cEnd', p === 'valendo' || p === 'pausado');
  show('cLens', useCamera && p === 'aguardando');
  show('cCancel', p === 'aguardando' || p === 'preparo');
}
function hint(msg, good = false) { text('sHint', msg); $('sHint').classList.toggle('good', good); }
function drawScore(pop) {
  text('sReps', reps);
  text('sGoal', set.sec === 60 ? `de ${set.goal}` : 'reps');
  if (pop) { const s = document.querySelector('.score'); s.classList.remove('pop'); void s.offsetWidth; s.classList.add('pop'); }
}
function drawTime() {
  text('sTime', clock(leftMs));
  $('sTime').classList.toggle('last', phase === 'valendo' && leftMs <= 5000);
  $('sBar').style.width = `${100 - (leftMs / (set.sec * 1000)) * 100}%`;
}
function drawSteps() {
  [...$('sSteps').children].forEach((li, i) => {
    li.className = i < judge.step ? 'done' : i === judge.step ? 'now' : '';
  });
}

async function enter(camera) {
  if (phase !== 'fora') return;
  unlockSound();
  session += 1;
  const mine = session;
  useCamera = camera;
  reps = 0; faults = {}; leftMs = set.sec * 1000; standingSince = 0; frames = 0; framesFrom = 0;
  judge.reset(); dropClip();
  show('camError', false);
  show('result', false); show('home', true);
  setPhase('aguardando'); drawScore(); drawTime(); drawSteps();
  keepAwake();
  if (!camera) { countdown(); return; }
  hint('Abrindo a câmera…');
  try {
    await openCamera();
  } catch (e) {
    if (mine !== session) return;
    leave();
    text('camError', cameraHelp(e)); show('camError', true);
    $('camError').scrollIntoView({ block: 'center' });
    return;
  }
  if (mine !== session) return;
  startLoop();
  if (!poseReady()) hint('Preparando a IA…');
  try {
    await loadPose();
    if (mine === session && phase === 'aguardando') hint('');
  } catch {
    if (mine !== session) return;
    useCamera = false; // segue com vídeo, contagem na mão
    setPhase(phase);
    hint('A IA não carregou (na primeira vez precisa de internet). Conte tocando em +1.');
  }
}

function countdown() {
  if (phase !== 'aguardando') return;
  setPhase('preparo');
  let n = 3;
  text('sPrep', n); beep(440, 150); hint('');
  clearInterval(ticker);
  ticker = setInterval(() => {
    n -= 1;
    if (n > 0) { text('sPrep', n); beep(440, 150); return; }
    clearInterval(ticker);
    beep(880, 400); buzz(150);
    startRecording();
    run();
  }, 1000);
}
function run() {
  setPhase('valendo');
  endAt = performance.now() + leftMs;
  lastBeep = 0;
  keepAwake();
  clearInterval(ticker);
  ticker = setInterval(() => {
    leftMs = Math.max(0, endAt - performance.now());
    drawTime();
    if (!leftMs) { finish(); return; }
    const s = Math.ceil(leftMs / 1000);
    if (s <= 3 && s !== lastBeep) { lastBeep = s; beep(660, 120); }
  }, 50);
}
function pause() {
  if (phase !== 'valendo') return;
  clearInterval(ticker);
  leftMs = Math.max(0, endAt - performance.now());
  judge.reset();
  if (recorder?.state === 'recording') recorder.pause();
  setPhase('pausado'); drawSteps();
}
async function resume() {
  if (phase !== 'pausado') return;
  unlockSound();
  if (stream && !cameraAlive()) {
    // o celular desligou a câmera enquanto o app estava em segundo plano
    stopRecording(true);
    try { await openCamera(); } catch (e) { hint(cameraHelp(e)); return; }
  }
  if (phase !== 'pausado') return;
  if (recorder?.state === 'paused') recorder.resume();
  beep(880, 200); hint('');
  run();
}
function leave() {
  session += 1;
  clearInterval(ticker);
  stopRecording(true);
  closeCamera(); letSleep();
  setPhase('fora');
}
function finish() {
  if (phase !== 'valendo' && phase !== 'pausado') return;
  if (phase === 'valendo') leftMs = Math.max(0, endAt - performance.now());
  session += 1;
  clearInterval(ticker);
  const fps = frames && framesFrom ? frames / ((performance.now() - framesFrom) / 1000) : null;
  const unfinished = useCamera && judge.midRep;
  beep(880, 500); beep(880, 500, 600); buzz([250, 120, 250]);
  stopRecording(false);
  closeCamera(); letSleep();
  const sec = Math.max(1, Math.round(set.sec - leftMs / 1000));
  current = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, at: Date.now(),
    reps, sec, target: set.sec, note: '', faults,
  };
  current.prev = best60();
  current.extra = [
    unfinished ? 'A repetição em andamento no apito final não contou.' : '',
    fps && fps < 8 ? 'Seu celular analisou poucos quadros por segundo, então confira a contagem. Fechar outros apps ajuda.' : '',
  ].filter(Boolean).join(' ');
  setPhase('fora');
  storeCurrent();
  $('rNote').value = '';
  show('home', false); show('result', true);
  drawResult(); drawHistory();
  if (set.voice) setTimeout(() => say(`Tempo! ${reps} ${reps === 1 ? 'repetição' : 'repetições'}`), 1300);
  scrollTo(0, 0);
}

function countRep(auto) {
  reps = Math.min(999, reps + 1);
  drawScore(true); buzz(50);
  if (auto) hint('Boa!', true);
  if (!set.voice || !say(reps)) beep(990, 120);
}
function reject(code) {
  faults[code] = (faults[code] ?? 0) + 1;
  hint(`Não contou. ${CUES[code]}`);
  buzz([90, 60, 90]);
  beep(220, 200);
  if (set.coach) say(`Não contou. ${CUES[code]}`);
}

/* ---------- análise de cada quadro ---------- */
let loopId = 0;
let smooth = null;
let hintKey = '';
let hintSince = 0;
let spoken = { words: '', since: 0, at: 0, last: '' };

function startLoop() {
  const id = ++loopId;
  const mine = session;
  smooth = null;
  let lastTime = -1;
  const next = () => {
    if (id !== loopId || mine !== session) return;
    requestAnimationFrame(next);
    if (video.readyState < 2 || !video.videoWidth || video.currentTime === lastTime) return;
    lastTime = video.currentTime;
    if (poseReady()) onFrame(detect(video));
  };
  next();
}

function onFrame(found) {
  if (!found) smooth = null;
  else if (!smooth) smooth = found.map((p) => ({ ...p }));
  else smooth = found.map((p, i) => ({
    x: smooth[i].x + (p.x - smooth[i].x) * 0.65,
    y: smooth[i].y + (p.y - smooth[i].y) * 0.65,
    visibility: p.visibility,
  }));
  const now = performance.now();
  const seen = analyze(smooth ?? undefined, video.videoWidth / video.videoHeight);
  drawSkeleton(smooth, seen);
  if (seen.hint !== hintKey) { hintKey = seen.hint; hintSince = now; }

  if (phase === 'aguardando') {
    const ok = seen.pose === 'sentido' && seen.framingOk && !seen.facing;
    if (!ok) standingSince = 0; else standingSince ||= now;
    if (ok) hint(set.auto ? 'Isso, fique parado…' : 'Posição certa. Toque em Iniciar agora.', true);
    else if (seen.facing) hint('Vire de lado para a câmera.');
    else hint(seen.hint || 'Fique em pé, de lado, em posição de sentido.');
    // Com a câmera traseira não dá para ver a tela: orienta também pela voz.
    const words = $('sHint').textContent;
    if (words !== spoken.words) spoken = { ...spoken, words, since: now };
    if (set.coach && now - spoken.since > 900 && now - spoken.at > (words === spoken.last ? 9000 : 2500)) {
      say(words); spoken.at = now; spoken.last = words;
    }
    if (ok && set.auto && !switching && now - standingSince > 1500) countdown();
    return;
  }
  if (phase !== 'preparo' && phase !== 'valendo') return;
  framesFrom ||= now; frames += 1;
  const event = judge.feed(seen, now);
  drawSteps();
  if (phase === 'valendo') {
    if (event?.type === 'rep') countRep(true);
    else if (event) reject(event.code);
    // Só avisa se o problema durar; posição de passagem não é erro.
    else if (seen.hint && now - hintSince > 700) hint(seen.hint);
  }
}

function drawSkeleton(lm, seen) {
  const c = $('overlay');
  const d = Math.min(2, devicePixelRatio || 1);
  const W = c.clientWidth, H = c.clientHeight;
  if (c.width !== Math.round(W * d) || c.height !== Math.round(H * d)) { c.width = Math.round(W * d); c.height = Math.round(H * d); }
  const g = c.getContext('2d');
  g.setTransform(d, 0, 0, d, 0, 0);
  g.clearRect(0, 0, W, H);
  if (!lm) return;
  const k = Math.min(W / video.videoWidth, H / video.videoHeight);
  const w = video.videoWidth * k, h = video.videoHeight * k;
  const mirror = stage.classList.contains('mirror');
  const at = (p) => [(W - w) / 2 + (mirror ? 1 - p.x : p.x) * w, (H - h) / 2 + p.y * h];
  g.strokeStyle = seen.fault ? '#f87171' : ['transicao', 'sem-corpo'].includes(seen.pose) ? '#fbbf24' : '#a3e635';
  g.lineWidth = 5; g.lineCap = 'round';
  for (const [a, b] of CONNECTIONS) { g.beginPath(); g.moveTo(...at(lm[a])); g.lineTo(...at(lm[b])); g.stroke(); }
  g.fillStyle = '#fff';
  for (const j of JOINTS) { g.beginPath(); g.arc(...at(lm[j]), 4, 0, 7); g.fill(); }
}

/* ---------- resultado e histórico ---------- */
function storeCurrent() {
  const { prev, extra, ...row } = current;
  const i = db.sessions.findIndex((s) => s.id === row.id);
  if (i >= 0) db.sessions[i] = row;
  else if (row.reps > 0) db.sessions.unshift(row);
  const ok = save();
  text('rSaved', !ok ? 'Não consegui guardar neste aparelho (memória cheia ou aba anônima).'
    : row.reps > 0 || i >= 0 ? 'Salvo no seu histórico.' : '');
}
function drawResult() {
  const c = current;
  const full = c.target === 60;
  const passed = full && c.reps >= set.goal;
  const record = full && c.prev > 0 && c.reps > c.prev;
  const missing = set.goal - c.reps;
  const lack = `${missing === 1 ? 'Falta' : 'Faltam'} ${missing} para o mínimo de ${set.goal}`;
  text('rVerdict', !full ? 'Série concluída'
    : record ? (passed ? 'Novo recorde, e dentro do mínimo!' : `Novo recorde! ${lack}`)
    : passed ? `Mínimo de ${set.goal} alcançado!` : lack);
  $('rVerdict').className = `verdict ${passed || record || !full ? 'ok' : 'low'}`;
  text('rReps', c.reps);
  text('rSub', `reps em ${c.sec}s, ritmo de ${Math.round((c.reps / c.sec) * 60)}/min`);
  const rows = Object.entries(c.faults).sort((a, b) => b[1] - a[1]);
  const bad = rows.reduce((t, r) => t + r[1], 0);
  text('rInfo', [c.extra, bad ? `${bad} ${bad === 1 ? 'execução não contou' : 'execuções não contaram'}:` : ''].filter(Boolean).join(' '));
  $('rFaults').replaceChildren(...rows.map(([code, n]) => {
    const p = document.createElement('p'), s = document.createElement('span'), b = document.createElement('b');
    s.textContent = REASONS[code] ?? code; b.textContent = `${n}×`;
    const tip = document.createElement('small'); tip.textContent = TIPS[code] ?? ''; s.append(tip);
    p.append(s, b); return p;
  }));
}
function adjust(n) {
  if (!current) return;
  current.reps = Math.min(999, Math.max(0, current.reps + n));
  storeCurrent(); drawResult(); drawHistory();
}
const when = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
function drawHistory() {
  const list = db.sessions, top = best60();
  text('hCount', list.length); text('hBest', top || '—'); text('heroBest', top || '—');
  text('hTotal', list.reduce((t, s) => t + s.reps, 0));
  text('heroGoal', set.goal);
  show('hEmpty', !list.length);
  $('hList').replaceChildren(...list.map((s) => {
    const li = document.createElement('li'), b = document.createElement('b'), d = document.createElement('div');
    const small = document.createElement('small'), del = document.createElement('button');
    b.textContent = s.reps;
    const bad = Object.values(s.faults).reduce((t, n) => t + n, 0);
    d.textContent = `reps em ${s.sec}s${s.target === 60 && s.reps === top ? ' · recorde' : ''}`;
    small.textContent = [when.format(s.at), bad ? `${bad} não ${bad === 1 ? 'contou' : 'contaram'}` : '', s.note].filter(Boolean).join(' · ');
    d.append(small);
    del.className = 'chip'; del.textContent = 'Apagar';
    del.setAttribute('aria-label', `Apagar série de ${s.reps} repetições de ${when.format(s.at)}`);
    del.onclick = () => {
      if (!del.classList.contains('sure')) {
        del.classList.add('sure'); del.textContent = 'Confirmar';
        del.setAttribute('aria-label', 'Confirmar apagar');
        setTimeout(() => { if (del.isConnected) drawHistory(); }, 4000);
        return;
      }
      db.sessions = db.sessions.filter((x) => x.id !== s.id);
      if (current?.id === s.id) { current = null; show('result', false); show('home', true); }
      save(); drawHistory();
    };
    li.append(b, d, del); return li;
  }));
}

/* ---------- botões ---------- */
$('sSteps').replaceChildren(...STEPS.map((s) => Object.assign(document.createElement('li'), { textContent: s })));
$('goCamera').onclick = () => enter(true);
$('goManual').onclick = () => enter(false);
$('cStart').onclick = countdown;
$('cPause').onclick = pause;
$('cResume').onclick = resume;
$('cEnd').onclick = finish;
$('cCancel').onclick = leave;
$('cPlus').onclick = () => countRep(false);
$('tap').onclick = () => countRep(false);
$('rMinus').onclick = () => adjust(-1);
$('rPlus').onclick = () => adjust(1);
$('rNote').oninput = (e) => { if (current) { current.note = e.target.value.trim(); storeCurrent(); drawHistory(); } };
$('rAgain').onclick = () => enter(!$('rAgain').dataset.manual);
$('rHome').onclick = () => { show('result', false); show('home', true); scrollTo(0, 0); };
$('goCamera').addEventListener('click', () => { delete $('rAgain').dataset.manual; });
$('goManual').addEventListener('click', () => { $('rAgain').dataset.manual = '1'; });

document.querySelectorAll('[data-set]').forEach((group) => {
  const key = group.dataset.set;
  const draw = () => group.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.v) === set[key])));
  group.onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    set[key] = Number(b.dataset.v); save(); draw(); drawHistory();
  };
  draw();
});
document.querySelectorAll('[data-opt]').forEach((box) => {
  box.checked = !!set[box.dataset.opt];
  box.onchange = () => { set[box.dataset.opt] = box.checked; save(); };
});
addEventListener('keydown', (e) => {
  if (phase === 'valendo' && (e.key === '+' || e.key === 'ArrowUp')) { e.preventDefault(); countRep(false); }
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { if (phase !== 'fora') keepAwake(); return; }
  if (phase === 'valendo') pause();
  else if (phase === 'aguardando' || phase === 'preparo') leave();
});

/* ---------- apoio ao projeto ---------- */
$('pixCopy').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('pixKey').textContent);
    text('pixMsg', 'Chave copiada. No app do banco, escolha Pix e cole a chave.');
  } catch {
    getSelection().selectAllChildren($('pixKey'));
    text('pixMsg', 'Não consegui copiar sozinho. Segure o dedo na chave acima e toque em Copiar.');
  }
};
$('rSupport').onclick = () => $('support').scrollIntoView({ block: 'center' });

/* ---------- cópia do histórico ---------- */
$('export').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify({ app: 'meio-sugado', sessions: db.sessions }, null, 1)], { type: 'application/json' }));
  a.download = `meio-sugado-historico-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
};
$('import').onclick = () => $('importFile').click();
$('importFile').onchange = async (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data.sessions)) throw new Error('formato');
    const n = merge(data.sessions); save(); drawHistory();
    text('hMsg', n ? `${n} ${n === 1 ? 'série recuperada' : 'séries recuperadas'}.` : 'Essa cópia não tem séries novas.');
  } catch { text('hMsg', 'Esse arquivo não é uma cópia do histórico deste app.'); }
};

/* ---------- instalar e usar sem internet ---------- */
const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const isApple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let installer = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installer = e; show('install', true); });
addEventListener('appinstalled', () => show('install', false));
if (isApple && !installed) show('install', true);
$('install').onclick = async () => {
  if (installer) { installer.prompt(); await installer.userChoice; installer = null; show('install', false); return; }
  text('installHelp', 'No Safari, toque em Compartilhar e depois em “Adicionar à Tela de Início”.');
  show('installHelp', $('installHelp').hidden);
};
navigator.storage?.persist?.().catch(() => {});

drawHistory();
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
  // Já baixa a IA para o treino abrir rápido e funcionar sem internet.
  navigator.serviceWorker.ready.then(() => { if (!navigator.connection?.saveData) loadPose().catch(() => {}); });
}
