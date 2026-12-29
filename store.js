// Tudo fica guardado só neste aparelho.
const KEY = 'meio-sugado:v1';
const DEFAULTS = { sec: 60, goal: 25, auto: true, voice: true, coach: true, record: false, facing: 'user' };

export function clean(r) {
  if (!r || typeof r !== 'object') return null;
  const reps = Math.round(Number(r.reps)), sec = Math.round(Number(r.sec)), at = Number(r.at);
  if (!(reps >= 0 && reps <= 999) || !(sec > 0 && sec <= 3600) || !(at > 0 && at < 8e15)) return null;
  const faults = {};
  for (const [k, v] of Object.entries(r.faults ?? {})) if (/^[a-z-]{1,20}$/.test(k) && v > 0) faults[k] = Math.round(Number(v));
  return {
    id: String(r.id ?? at).slice(0, 60), at, reps, sec,
    target: Math.round(Number(r.target)) || sec,
    note: String(r.note ?? '').slice(0, 140), faults,
  };
}

function read() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY)) ?? {};
    return {
      settings: { ...DEFAULTS, ...d.settings },
      sessions: (Array.isArray(d.sessions) ? d.sessions : []).map(clean).filter(Boolean),
    };
  } catch { return { settings: { ...DEFAULTS }, sessions: [] }; }
}

export const db = read();
/** @returns {boolean} false se o aparelho recusou guardar (ex.: aba anônima cheia) */
export function save() {
  try { localStorage.setItem(KEY, JSON.stringify(db)); return true; } catch { return false; }
}
export function merge(list) {
  const ids = new Set(db.sessions.map((s) => s.id));
  const fresh = (Array.isArray(list) ? list : []).map(clean).filter((s) => s && !ids.has(s.id));
  db.sessions = [...db.sessions, ...fresh].sort((a, b) => b.at - a.at);
  return fresh.length;
}
export const best60 = (list = db.sessions) =>
  list.filter((s) => s.target === 60).reduce((m, s) => Math.max(m, s.reps), 0);
