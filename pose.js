// Carrega o detector de corpo do próprio site (sem servidor externo).
const url = (p) => new URL(p, import.meta.url).href;
let ready = null;
let engine = null;
let failures = 0;
let lastTs = 0;
let onGpu = false;
let timed = 0;
let spent = 0;

async function build(delegate) {
  const { FilesetResolver, PoseLandmarker } = await import('./vendor/vision_bundle.mjs');
  const files = await FilesetResolver.forVisionTasks(url('vendor'));
  return PoseLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: url('vendor/pose_lite.task'), delegate },
    runningMode: 'VIDEO', numPoses: 1,
    minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
  });
}

export function loadPose() {
  ready ??= build('GPU').then((e) => { onGpu = true; return e; }).catch(() => build('CPU'))
    .then((e) => { engine = e; })
    .catch((err) => { ready = null; throw err; });
  return ready;
}
export const poseReady = () => !!engine;

// Placa de vídeo fraca pode ser mais lenta que o processador. Mede e troca, sem parar o treino.
function checkSpeed(ms) {
  timed += 1;
  if (timed > 3) spent += ms; // os primeiros quadros são sempre lentos
  if (timed < 11) return;
  onGpu = false;
  if (spent / 8 > 80) build('CPU').then((e) => { const old = engine; engine = e; old?.close(); }).catch(() => {});
}

export function detect(video) {
  if (!engine) return undefined;
  lastTs = Math.max(lastTs + 1, performance.now());
  try {
    const found = engine.detectForVideo(video, lastTs).landmarks[0];
    failures = 0;
    if (onGpu) checkSpeed(performance.now() - lastTs);
    return found;
  } catch {
    // Alguns aparelhos aceitam a placa de vídeo e falham no uso: troca para o processador.
    if (++failures === 5) {
      engine = null;
      onGpu = false;
      ready = build('CPU').then((e) => { engine = e; }).catch(() => { ready = null; });
    }
    return undefined;
  }
}
