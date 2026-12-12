// Thin client for the local server. FPL responses are memoised for the session.
const memo = new Map();

export function fpl(path) {
  if (memo.has(path)) return memo.get(path);
  const p = fetch('/api/fpl/' + path).then(async (r) => {
    if (!r.ok) throw new Error(`FPL API ${path} → HTTP ${r.status}`);
    return r.json();
  });
  memo.set(path, p);
  p.catch(() => memo.delete(path));
  return p;
}

export async function getSquad() {
  const r = await fetch('/api/squad');
  if (!r.ok) throw new Error('Could not load data/squad.json');
  return r.json();
}

// On the deployed site, saving needs the edit key (kept in this browser only).
export const editKey = {
  get: () => localStorage.getItem('fplscout.editKey') || '',
  set: (k) => (k ? localStorage.setItem('fplscout.editKey', k) : localStorage.removeItem('fplscout.editKey')),
};

export async function saveSquad(squad) {
  const r = await fetch('/api/squad', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-edit-key': editKey.get() },
    body: JSON.stringify(squad),
  });
  const body = await r.json();
  if (!r.ok) throw new Error(body.error || 'Save failed');
  return body;
}
