// Juiz do movimento: transforma os 33 pontos do corpo em uma posição e
// só conta quando o ciclo completo do meio sugado é fechado.
// Não depende de tela nem de câmera, por isso pode ser testado sozinho.

const LEFT = { shoulder: 11, elbow: 13, wrist: 15, hip: 23, knee: 25, ankle: 27 };
const RIGHT = { shoulder: 12, elbow: 14, wrist: 16, hip: 24, knee: 26, ankle: 28 };

export const CONNECTIONS = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24],
  [23, 24], [23, 25], [25, 27], [24, 26], [26, 28],
];
export const JOINTS = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
export const STEPS = ['Sentido', 'Mãos no solo', 'Apoio de frente', 'Pés de volta', 'Sentido = +1'];

const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function angle(a, b, c) {
  const u = { x: a.x - b.x, y: a.y - b.y };
  const v = { x: c.x - b.x, y: c.y - b.y };
  const n = Math.hypot(u.x, u.y) * Math.hypot(v.x, v.y);
  if (!n) return 0;
  return (Math.acos(Math.min(1, Math.max(-1, (u.x * v.x + u.y * v.y) / n))) * 180) / Math.PI;
}

/** Inclinação do tronco: 0 = em pé, 90 = deitado. */
function tilt(shoulder, hip) {
  return Math.abs((Math.atan2(shoulder.x - hip.x, hip.y - shoulder.y) * 180) / Math.PI);
}

const none = (hint) => ({ pose: 'sem-corpo', framingOk: false, hint, fault: null });

/**
 * @param lm 33 pontos normalizados (0..1) do MediaPipe
 * @param aspect largura / altura do vídeo
 */
export function analyze(lm, aspect) {
  if (!lm || lm.length < 33) {
    return none('Não estou vendo você. Fique de lado para a câmera, com o corpo inteiro no quadro.');
  }
  const vis = (i) => lm[i].visibility ?? 0.5;
  const p = (i) => ({ x: lm[i].x * aspect, y: lm[i].y });
  const sideVis = (s) => Object.values(s).reduce((t, i) => t + vis(i), 0) / 6;

  // De perfil, um lado do corpo tapa o outro: julga pelo lado que a câmera vê melhor.
  const S = sideVis(LEFT) >= sideVis(RIGHT) ? LEFT : RIGHT;
  const seen = sideVis(S);
  if (seen < 0.4) return none('Corpo pouco visível. Melhore a luz ou afaste o celular.');

  const inside = [0, ...Object.values(S)].every(
    (i) => lm[i].x > 0.01 && lm[i].x < 0.99 && lm[i].y > 0.005 && lm[i].y < 0.998,
  );
  const framingOk = inside && seen > 0.5;

  const head = p(0);
  const shoulder = mid(p(11), p(12));
  const hip = mid(p(23), p(24));
  const [sh, el, wr, hi, kn, an] = Object.values(S).map(p);
  // Tudo é medido em "troncos", para valer a qualquer distância da câmera.
  const T = dist(shoulder, hip);
  if (T < 0.03) return none('Você está muito longe. Aproxime o celular.');

  const lean = tilt(shoulder, hip);
  const hipA = angle(sh, hi, kn);
  const kneeA = angle(hi, kn, an);
  const elbowA = angle(sh, el, wr);
  const handsDown = wr.y >= an.y - 0.55 * T && wr.y > shoulder.y + 0.45 * T;
  const armsLow = wr.y > hip.y - 0.5 * T;
  // De frente os ombros aparecem largos; de lado, um fica quase na frente do outro.
  const facing = lean <= 25 && Math.abs(p(11).x - p(12).x) > 0.5 * T;
  const out = (pose, hint = '', fault = null) => ({ pose, framingOk, hint, fault, facing });

  const upright = !handsDown && head.y < shoulder.y && hip.y < an.y - T && hipA >= 150 && kneeA >= 150;
  if (upright && lean <= 20 && armsLow) {
    return out('sentido', framingOk ? '' : 'Afaste o celular: preciso ver da cabeça aos pés.');
  }

  // Corpo esticado para trás com as mãos no chão: é apoio, certo ou errado.
  // Na diagonal, a perspectiva faz as mãos parecerem mais altas que os pés: tolera um pouco mais.
  const armsUnder = wr.y >= an.y - 0.8 * T && wr.y > shoulder.y + 0.45 * T;
  const plankish = armsUnder && lean >= 42 && kneeA >= 135 && hipA >= 128
    && Math.abs(an.x - sh.x) > 1.6 * T;
  if (plankish) {
    if (elbowA < 143) return out('apoio-ruim', 'Estenda os cotovelos no apoio.', 'cotovelo');
    if (kneeA < 145) return out('apoio-ruim', 'Estenda as pernas no apoio.', 'joelho');
    // Quadril abaixo da linha ombro–tornozelo = caído; acima = alto demais.
    const f = (hi.x - sh.x) / (an.x - sh.x || 1);
    const low = hi.y > sh.y + f * (an.y - sh.y);
    if (low && hipA < 155) return out('apoio-ruim', 'Quadril caído: suba o quadril.', 'quadril-baixo');
    if (!low && hipA < 150) return out('apoio-ruim', 'Quadril alto: desça e alinhe o corpo.', 'quadril-alto');
    return out('apoio');
  }

  if (handsDown && (hipA <= 130 || kneeA <= 138)) return out('agachado');

  const stooped = !handsDown && lean > 20 && kneeA >= 150 && hipA >= 110 && hip.y < an.y - T;
  if (stooped) return out('transicao', 'Feche em pé, com o tronco reto.', 'tronco');
  if (upright && !armsLow) return out('transicao', 'Braços ao lado do corpo.', 'bracos');
  return out('transicao', framingOk ? '' : 'Afaste o celular: preciso ver da cabeça aos pés.');
}

export const REASONS = {
  maos: 'Pernas lançadas antes de apoiar as mãos',
  cotovelo: 'Cotovelos dobrados no apoio',
  joelho: 'Pernas dobradas no apoio',
  'quadril-baixo': 'Quadril caído no apoio',
  'quadril-alto': 'Quadril alto no apoio',
  'sem-apoio': 'Corpo não ficou esticado no apoio',
  quadro: 'A câmera não viu seu corpo inteiro no apoio',
  pes: 'Levantou sem trazer os pés de volta',
  tronco: 'Não fechou em pé com o tronco reto',
};
/** Correção curta, para falar em voz alta durante a série. */
export const CUES = {
  maos: 'Mãos no chão primeiro', cotovelo: 'Estica os braços', joelho: 'Estica as pernas',
  'quadril-baixo': 'Sobe o quadril', 'quadril-alto': 'Desce o quadril',
  'sem-apoio': 'Joga os pés para trás e estica o corpo', quadro: 'Você saiu da câmera',
  pes: 'Traz os pés antes de levantar', tronco: 'Fica em pé, reto',
};
/** Explicação completa, para ler no resultado. */
export const TIPS = {
  maos: 'Apoie as mãos no chão antes de jogar os pés para trás.',
  cotovelo: 'No apoio, deixe os braços retos.',
  joelho: 'No apoio, deixe as pernas retas.',
  'quadril-baixo': 'A barriga desceu demais. Ombro, quadril e pé devem formar uma linha reta.',
  'quadril-alto': 'O bumbum ficou alto. Ombro, quadril e pé devem formar uma linha reta.',
  'sem-apoio': 'Jogue os dois pés bem para trás, até o corpo ficar reto como em uma flexão, e só então volte.',
  quadro: 'Pode não ter sido erro seu. Afaste o celular ou vire-o deitado, para os pés aparecerem quando forem para trás.',
  pes: 'Traga os pés para perto das mãos antes de se levantar.',
  tronco: 'Levante até ficar reto, com os braços ao lado do corpo, antes da próxima.',
};

const MIN_CYCLE_MS = 700;

/** Sequência obrigatória: sentido → mãos no solo → apoio → pés de volta → sentido. */
export class RepJudge {
  constructor() { this.reset(); }

  reset() {
    this.stage = 'sentido';
    this.last = '';
    this.run = 0;
    this.start = 0;
    this.squatFrames = 0;
    this.faults = {};
    this.unseen = 0;
    this.lastAt = 0;
  }

  get step() {
    return { sentido: 0, travado: 0, maos: 1, apoio: 2, volta: 3, fechar: 4 }[this.stage];
  }
  get midRep() { return this.step >= 2; }

  #begin(now) { this.stage = 'maos'; this.start = now; this.faults = {}; this.squatFrames = 0; this.unseen = 0; }
  #worstFault() {
    const top = Object.entries(this.faults).sort((a, b) => b[1] - a[1])[0];
    // Se a câmera não via o corpo inteiro, não dá para culpar a execução.
    if (this.unseen >= 2 && this.unseen >= (top?.[1] ?? 0)) return 'quadro';
    return top && top[1] >= 2 ? top[0] : 'sem-apoio';
  }

  /** @returns {null | {type:'rep', ms:number} | {type:'invalid', code:string}} */
  feed({ pose, fault, framingOk }, now) {
    const slow = now - this.lastAt > 120; // celular lento: um quadro já vale muito tempo
    this.lastAt = now;
    this.run = pose === this.last ? this.run + 1 : 1;
    this.last = pose;
    const steady = this.run >= 2; // dois quadros seguidos: ignora tremida do detector

    if (this.stage === 'apoio' && framingOk === false) this.unseen += 1;
    if (pose === 'apoio-ruim' && this.stage === 'apoio') {
      this.faults[fault] = (this.faults[fault] ?? 0) + 1;
    }

    switch (this.stage) {
      case 'sentido':
      case 'travado':
        if (pose === 'sentido' && steady) this.#begin(now);
        return null;

      case 'maos':
        if (pose === 'sentido') { this.start = now; return null; }
        // Um quadro basta: em ritmo forte essa fase é muito rápida.
        if (pose === 'agachado') { this.stage = 'apoio'; return null; }
        if (pose === 'apoio' && steady) { this.stage = 'travado'; return { type: 'invalid', code: 'maos' }; }
        return null;

      case 'apoio':
        if (pose === 'apoio' && (steady || slow)) { this.stage = 'volta'; return null; }
        if (pose === 'sentido' && steady) {
          const code = this.#worstFault();
          this.#begin(now);
          return { type: 'invalid', code };
        }
        return null;

      case 'volta':
        if (pose === 'agachado') { this.stage = 'fechar'; this.squatFrames = 1; return null; }
        if (pose === 'sentido' && steady) { this.#begin(now); return { type: 'invalid', code: 'pes' }; }
        return null;

      case 'fechar':
        if (pose === 'agachado') { this.squatFrames += 1; return null; }
        if (pose === 'sentido' && steady) {
          const ms = now - this.start;
          this.#begin(now);
          return ms >= MIN_CYCLE_MS ? { type: 'rep', ms } : null;
        }
        if (pose === 'apoio' && steady) {
          // Um único quadro de "agachado" no meio do apoio é ruído, não erro da pessoa.
          if (this.squatFrames < 2) { this.stage = 'volta'; return null; }
          this.stage = 'travado';
          return { type: 'invalid', code: 'tronco' };
        }
        return null;
    }
    return null;
  }
}
