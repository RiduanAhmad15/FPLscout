// Shared between the local Node server (server.js) and the Cloudflare Worker (src/worker.js).
export const FPL_BASE = 'https://fantasy.premierleague.com/api/';
export const CACHE_SECONDS = 120;

// Only these FPL endpoints may be proxied.
export const ALLOWED = /^(bootstrap-static|fixtures|event\/\d+\/live|element-summary\/\d+|entry\/\d+|entry\/\d+\/history|entry\/\d+\/event\/\d+\/picks)$/;

export const FPL_HEADERS = { 'user-agent': 'Mozilla/5.0 (FPLscout personal app)', accept: 'application/json' };

export function validSquad(s) {
  if (!s || typeof s !== 'object') return 'Body must be an object';
  if (!Array.isArray(s.players) || s.players.length !== 15) return 'players must be 15 player ids';
  if (!s.players.every((id) => Number.isInteger(id) && id > 0)) return 'player ids must be positive integers';
  if (new Set(s.players).size !== 15) return 'players must be unique';
  if (typeof s.bank !== 'number' || s.bank < 0 || s.bank > 100) return 'bank must be a number (in £m)';
  if (s.teamId != null && !(Number.isInteger(s.teamId) && s.teamId > 0)) return 'teamId must be a positive integer or null';
  return null;
}

export function cleanSquad(s) {
  return {
    teamId: s.teamId ?? null,
    bank: Math.round(s.bank * 10) / 10,
    players: s.players,
    names: Array.isArray(s.names) ? s.names.slice(0, 15).map(String) : undefined,
    updated: new Date().toISOString(),
  };
}
