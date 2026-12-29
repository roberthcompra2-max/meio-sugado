import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, RepJudge } from '../detector.js';

const ASPECT = 4 / 3;
// Boneco de perfil em "troncos" (T=1). y cresce para cima; chão = 0.
export const POSES = {
  sentido: { head: [0.05, 3.2], sh: [0, 2.75], el: [0, 2.2], wr: [0.05, 1.65], hi: [0, 1.75], kn: [0, 0.95], an: [0, 0.12] },
  agachado: { head: [1.1, 1.35], sh: [0.7, 1.05], el: [0.72, 0.55], wr: [0.72, 0.06], hi: [-0.25, 0.75], kn: [0.45, 0.7], an: [0, 0.12] },
  apoio: { head: [1.1, 1.45], sh: [0.72, 1.12], el: [0.72, 0.6], wr: [0.72, 0.06], hi: [-0.24, 0.84], kn: [-1.05, 0.5], an: [-1.8, 0.18] },
  cotovelo: { head: [1.1, 0.9], sh: [0.72, 0.62], el: [0.3, 0.55], wr: [0.72, 0.06], hi: [-0.26, 0.45], kn: [-1.05, 0.3], an: [-1.8, 0.18] },
  caido: { head: [1.1, 1.45], sh: [0.72, 1.12], el: [0.72, 0.6], wr: [0.72, 0.06], hi: [-0.15, 0.34], kn: [-1.0, 0.27], an: [-1.8, 0.2] },
  alto: { head: [1.1, 1.2], sh: [0.72, 1.05], el: [0.74, 0.55], wr: [0.76, 0.06], hi: [-0.22, 1.25], kn: [-0.95, 0.75], an: [-1.6, 0.18] },
  curvado: { head: [0.75, 2.75], sh: [0.55, 2.6], el: [0.5, 2.1], wr: [0.45, 1.6], hi: [0, 1.75], kn: [0, 0.95], an: [0, 0.12] },
};
const lerp = (a, b, t) => Object.fromEntries(Object.keys(a).map((k) => [k, a[k].map((v, i) => v + (b[k][i] - v) * t)]));

export function landmarks(pose, { T = 0.22, flip = 1, noise = 0, hideFar = true } = {}) {
  const lm = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0.9 }));
  const put = (i, [x, y], v = 0.95) => {
    const n = () => (Math.random() - 0.5) * noise;
    lm[i] = { x: 0.5 + (flip * (x + 0.4) * T) / ASPECT + n(), y: 0.92 - y * T + n(), visibility: v };
  };
  put(0, pose.head);
  [['sh', 11], ['el', 13], ['wr', 15], ['hi', 23], ['kn', 25], ['an', 27]].forEach(([k, i]) => {
    put(i, pose[k]);
    put(i + 1, pose[k], hideFar ? 0.35 : 0.95);
  });
  return lm;
}

function perform(judge, names, { fps = 20, hold = 0.2, move = 0.25, ...o } = {}) {
  const ev = [];
  const step = (p) => {
    judge.t = (judge.t ?? 0) + 1000 / fps;
    const e = judge.feed(analyze(landmarks(p, o), ASPECT), judge.t);
    if (e) ev.push(e.type === 'rep' ? 'rep' : e.code);
  };
  names.forEach((n, i) => {
    if (i) for (let f = 1; f < move * fps; f++) step(lerp(POSES[names[i - 1]], POSES[n], f / (move * fps)));
    for (let f = 0; f < Math.max(2, hold * fps); f++) step(POSES[n]);
  });
  return ev;
}
const REP = ['agachado', 'apoio', 'agachado', 'sentido'];

test('reconhece cada posição, em qualquer distância e lado', () => {
  for (const T of [0.12, 0.17, 0.22]) for (const flip of [1, -1]) {
    for (const [name, want] of [['sentido', 'sentido'], ['agachado', 'agachado'], ['apoio', 'apoio']]) {
      assert.equal(analyze(landmarks(POSES[name], { T, flip }), ASPECT).pose, want, `${name} T=${T} flip=${flip}`);
    }
    for (const [name, fault] of [['cotovelo', 'cotovelo'], ['caido', 'quadril-baixo'], ['alto', 'quadril-alto'], ['curvado', 'tronco']]) {
      assert.equal(analyze(landmarks(POSES[name], { T, flip }), ASPECT).fault, fault, name);
    }
  }
});
test('sem corpo no quadro', () => assert.equal(analyze(undefined, 1).pose, 'sem-corpo'));
test('conta repetições completas em várias taxas de quadros', () => {
  for (const fps of [10, 15, 30]) {
    const j = new RepJudge();
    assert.deepEqual(perform(j, ['sentido', ...REP, ...REP, ...REP], { fps }), ['rep', 'rep', 'rep'], `fps ${fps}`);
  }
});
test('aguenta ritmo forte (cerca de 40 por minuto) com ruído', () => {
  const j = new RepJudge();
  const ev = perform(j, ['sentido', ...Array(20).fill(REP).flat()], { fps: 15, hold: 0.14, move: 0.23, noise: 0.006 });
  assert.equal(ev.filter((e) => e === 'rep').length, 20);
});
test('explica o motivo de cada execução inválida', () => {
  const run = (...n) => perform(new RepJudge(), ['sentido', ...n]);
  assert.deepEqual(run('agachado', 'cotovelo', 'agachado', 'sentido'), ['cotovelo']);
  assert.deepEqual(run('agachado', 'caido', 'agachado', 'sentido'), ['quadril-baixo']);
  assert.deepEqual(run('agachado', 'alto', 'agachado', 'sentido'), ['quadril-alto']);
  assert.deepEqual(run('agachado', 'sentido'), ['sem-apoio']);
  assert.deepEqual(run('agachado', 'apoio', 'agachado', 'curvado', 'agachado', 'apoio'), ['tronco']);
});
test('depois do erro, a próxima repetição correta conta', () => {
  const j = new RepJudge();
  assert.deepEqual(perform(j, ['sentido', 'agachado', 'caido', 'agachado', 'sentido', ...REP]), ['quadril-baixo', 'rep']);
});
test('pernas lançadas sem mãos no solo não contam', () => {
  const j = new RepJudge();
  const f = (pose, n = 3) => { let e; for (let i = 0; i < n; i++) e = j.feed({ pose }, (j.t = (j.t ?? 0) + 66)) ?? e; return e; };
  f('sentido'); assert.equal(f('apoio').code, 'maos');
  f('agachado'); assert.equal(f('sentido'), undefined);
});
test('um quadro errado no meio do apoio não invalida', () => {
  const j = new RepJudge(); let t = 0; const ev = [];
  for (const [pose, n] of [['sentido', 3], ['agachado', 3], ['apoio', 3], ['agachado', 1], ['apoio', 3], ['agachado', 4], ['sentido', 3]]) {
    for (let i = 0; i < n; i++) { const e = j.feed({ pose }, (t += 66)); if (e) ev.push(e.type); }
  }
  assert.deepEqual(ev, ['rep']);
});
test('parado ou só agachando não conta', () => {
  assert.deepEqual(perform(new RepJudge(), ['sentido', 'sentido', 'sentido'], { hold: 2 }), []);
});
test('pés fora do quadro: avisa da câmera, não culpa a execução', () => {
  const run = (framingOk) => {
    const j = new RepJudge(); let t = 0; const ev = [];
    for (const [pose, n, ok] of [['sentido', 3, true], ['agachado', 3, true], ['transicao', 5, framingOk], ['sentido', 3, true]]) {
      for (let i = 0; i < n; i++) { const e = j.feed({ pose, framingOk: ok }, (t += 66)); if (e) ev.push(e.code); }
    }
    return ev;
  };
  assert.deepEqual(run(false), ['quadro']);
  assert.deepEqual(run(true), ['sem-apoio']);
});
test('celular lento: um quadro de apoio basta', () => {
  const j = new RepJudge(); let t = 0; const ev = [];
  for (const pose of ['sentido', 'sentido', 'agachado', 'apoio', 'agachado', 'sentido', 'sentido']) {
    const e = j.feed({ pose }, (t += 200)); if (e) ev.push(e.type);
  }
  assert.deepEqual(ev, ['rep']);
});
test('percebe quando a pessoa está de frente', () => {
  const lm = landmarks(POSES.sentido, { hideFar: false });
  assert.equal(analyze(lm, ASPECT).facing, false);
  for (const [i, d] of [[11, 0.35], [13, 0.4], [15, 0.4], [23, 0.2], [25, 0.2], [27, 0.2]]) {
    lm[i].x += (d * 0.22) / ASPECT; lm[i + 1].x -= (d * 0.22) / ASPECT;
  }
  assert.equal(analyze(lm, ASPECT).facing, true);
});
