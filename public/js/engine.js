// FPLscout scouting engine.
// Expected points (xPts) per match = blend of an underlying-stats model
// (xG, xA, clean-sheet odds, defensive contributions, saves, bonus) with
// recent form and points-per-game, adjusted for fixture difficulty, home/away,
// minutes security and injury/suspension status. Blank and double gameweeks
// fall out naturally because we sum over each team's real fixtures per GW.

export const POS = { 1: 'GK', 2: 'DEF', 3: 'MID', 4: 'FWD' };
export const POS_LONG = { 1: 'Goalkeepers', 2: 'Defenders', 3: 'Midfielders', 4: 'Forwards' };
export const SQUAD_SHAPE = { 1: 2, 2: 5, 3: 5, 4: 3 };
export const MAX_PER_CLUB = 3;

const GOAL_PTS = { 1: 10, 2: 6, 3: 5, 4: 4 };
const CS_PTS = { 1: 4, 2: 4, 3: 1, 4: 0 };
const FDR_MULT = { 1: 1.22, 2: 1.12, 3: 1.0, 4: 0.86, 5: 0.74 };

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const money = (tenths) => (tenths / 10).toFixed(1);
export const f1 = (v) => (Math.round(v * 10) / 10).toFixed(1);

export function buildModel(bs, fixtures) {
  const teams = new Map(bs.teams.map((t) => [t.id, t]));
  const els = new Map(bs.elements.map((e) => [e.id, e]));
  const events = bs.events;
  const current = events.find((e) => e.is_current) || events.find((e) => e.is_next) || events[0];
  const next = events.find((e) => e.is_next) || null;
  const startGW = next ? next.id : current.id;
  const lastGW = events[events.length - 1].id;

  const played = new Map();
  const byTeamGW = new Map();
  const push = (k, v) => (byTeamGW.get(k) || byTeamGW.set(k, []).get(k)).push(v);
  for (const f of fixtures) {
    if (f.finished || f.finished_provisional) {
      played.set(f.team_h, (played.get(f.team_h) || 0) + 1);
      played.set(f.team_a, (played.get(f.team_a) || 0) + 1);
    }
    if (f.event == null) continue;
    push(`${f.team_h}:${f.event}`, { opp: f.team_a, home: true, fdr: f.team_h_difficulty, f });
    push(`${f.team_a}:${f.event}`, { opp: f.team_h, home: false, fdr: f.team_a_difficulty, f });
  }
  return { bs, teams, els, events, current, next, startGW, lastGW, fixtures, played, byTeamGW, memo: new Map() };
}

export const teamFixtures = (m, teamId, gw) => m.byTeamGW.get(`${teamId}:${gw}`) || [];

export function upcoming(m, teamId, n) {
  const out = [];
  for (let gw = m.startGW; gw < m.startGW + n && gw <= m.lastGW; gw++) out.push({ gw, fx: teamFixtures(m, teamId, gw) });
  return out;
}

// ---- Per-player underlying rates -------------------------------------------------
export function rates(m, el) {
  const key = 'r' + el.id;
  if (m.memo.has(key)) return m.memo.get(key);
  const pos = el.element_type;
  const tg = Math.max(1, m.played.get(el.team) || 0);
  const n90 = el.minutes / 90;
  const minShare = clamp(el.minutes / (tg * 90), 0, 1);
  const startShare = clamp(el.starts / tg, 0, 1);
  const xG = +el.expected_goals_per_90 || 0;
  const xA = +el.expected_assists_per_90 || 0;
  const xGI = xG + xA;
  const xGC = el.minutes > 0 ? +el.expected_goals_conceded_per_90 || 0 : 1.4;
  const csProb = Math.exp(-xGC);
  const dcThr = pos === 2 ? 10 : 12;
  const dc90 = +el.defensive_contribution_per_90 || 0;
  const dcProb = pos === 1 ? 0 : 1 / (1 + Math.exp(-(dc90 - dcThr) / (dcThr * 0.18)));
  const bonus90 = n90 > 0 ? Math.min(el.bonus / n90, 1.5) : 0;
  const saves90 = +el.saves_per_90 || 0;

  const attack = xG * GOAL_PTS[pos] + xA * 3;
  const defence = csProb * CS_PTS[pos] + (pos <= 2 ? -0.5 * xGC : 0) + (pos === 1 ? saves90 / 3 : 0) + dcProb * 2;
  const p90 = 2 + attack + defence + bonus90;
  const modelPts = p90 * Math.pow(minShare, 0.9);
  const form = +el.form || 0;
  const ppg = (+el.points_per_game || 0) * Math.sqrt(startShare);
  const base = n90 < 3 ? 0.5 * form + 0.5 * ppg : 0.5 * modelPts + 0.25 * form + 0.25 * ppg;

  const r = { pos, tg, minShare, startShare, xG, xA, xGI, xGC, csProb, dc90, dcThr, dcProb, saves90, attack, defence, p90, base, form, ppg };
  m.memo.set(key, r);
  return r;
}

// Probability the player is available k gameweeks from now.
export function availability(el, k) {
  if (el.status === 'u' || el.status === 'n') return 0;
  let c = el.chance_of_playing_next_round;
  if (c == null) c = el.status === 'a' ? 100 : el.status === 'd' ? 50 : 0;
  c /= 100;
  if (c >= 1) return 1;
  const recoverGWs = el.status === 's' ? 2 : 4;
  return Math.min(1, c + (1 - c) * Math.min(1, k / recoverGWs));
}

export function fixturePts(r, fx) {
  const mult = (FDR_MULT[fx.fdr] || 1) * (fx.home ? 1.05 : 0.96);
  const appearance = 2 * r.minShare;
  return appearance + Math.max(0, r.base - appearance) * mult;
}

// Projection over the next h gameweeks (starting at the next deadline).
export function projection(m, el, h) {
  const key = `p${el.id}:${h}`;
  if (m.memo.has(key)) return m.memo.get(key);
  const r = rates(m, el);
  const perGW = [];
  let total = 0;
  for (let k = 0; k < h; k++) {
    const gw = m.startGW + k;
    if (gw > m.lastGW) break;
    const fx = teamFixtures(m, el.team, gw);
    const a = availability(el, k);
    const pts = fx.reduce((s, x) => s + fixturePts(r, x), 0) * a;
    perGW.push({ gw, pts, fx, avail: a });
    total += pts;
  }
  const p = { total, perGW, next: perGW[0] ? perGW[0].pts : 0 };
  m.memo.set(key, p);
  return p;
}

export function avgFdr(m, teamId, h) {
  const list = upcoming(m, teamId, h).flatMap((g) => g.fx);
  if (!list.length) return null;
  return list.reduce((s, x) => s + x.fdr, 0) / list.length;
}

// ---- Squad context and transfer logic --------------------------------------------
export function squadContext(m, squad) {
  const players = squad.players.map((id) => m.els.get(id)).filter(Boolean);
  const clubs = new Map();
  for (const el of players) clubs.set(el.team, (clubs.get(el.team) || 0) + 1);
  const value = players.reduce((s, el) => s + el.now_cost, 0);
  const missing = squad.players.filter((id) => !m.els.has(id));
  return { squad, players, ids: new Set(players.map((p) => p.id)), clubs, bank: Math.round(squad.bank * 10), value, missing };
}

// Can we swap `out` for `inn` respecting budget and the 3-per-club rule?
export function swapCheck(ctx, out, inn) {
  if (ctx.ids.has(inn.id) || out.element_type !== inn.element_type) return { ok: false, reason: 'n/a' };
  const budget = out.now_cost + ctx.bank;
  const clubAfter = (ctx.clubs.get(inn.team) || 0) - (out.team === inn.team ? 1 : 0) + 1;
  if (clubAfter > MAX_PER_CLUB) return { ok: false, reason: 'club', clubAfter };
  if (inn.now_cost > budget) return { ok: false, reason: 'budget', short: inn.now_cost - budget };
  return { ok: true, bankAfter: budget - inn.now_cost };
}

const isPlayable = (m, el) => el.status !== 'u' && el.status !== 'n' && el.minutes >= 180 && availability(el, 0) >= 0.75 && rates(m, el).minShare >= 0.5;

export function candidates(m, pos, h) {
  const key = `c${pos}:${h}`;
  if (m.memo.has(key)) return m.memo.get(key);
  const list = m.bs.elements
    .filter((el) => el.element_type === pos && isPlayable(m, el))
    .map((el) => ({ el, proj: projection(m, el, h) }))
    .sort((a, b) => b.proj.total - a.proj.total);
  m.memo.set(key, list);
  return list;
}

export function replacementsFor(m, ctx, out, h, limit = 3) {
  const outProj = projection(m, out, h).total;
  const res = [];
  for (const c of candidates(m, out.element_type, h)) {
    if (ctx.ids.has(c.el.id)) continue;
    const chk = swapCheck(ctx, out, c.el);
    if (!chk.ok) continue;
    res.push({ out, in: c.el, gain: c.proj.total - outProj, inProj: c.proj, bankAfter: chk.bankAfter });
    if (res.length >= limit) break;
  }
  return res;
}

// Best single transfers across the whole squad.
export function bestMoves(m, ctx, h, n = 5) {
  const moves = [];
  for (const out of ctx.players) moves.push(...replacementsFor(m, ctx, out, h, 3));
  moves.sort((a, b) => b.gain - a.gain);
  const seenIn = new Set();
  const seenOut = new Map();
  const out = [];
  for (const mv of moves) {
    if (seenIn.has(mv.in.id) || (seenOut.get(mv.out.id) || 0) >= 2) continue;
    seenIn.add(mv.in.id);
    seenOut.set(mv.out.id, (seenOut.get(mv.out.id) || 0) + 1);
    out.push(mv);
    if (out.length >= n) break;
  }
  return out;
}

// Top targets in a position, each paired with the squad player they'd best replace.
export function scoutPicks(m, ctx, pos, h, n = 3, affordableOnly = true) {
  const mine = ctx.players.filter((p) => p.element_type === pos);
  const picks = [];
  for (const c of candidates(m, pos, h)) {
    if (ctx.ids.has(c.el.id)) continue;
    let best = null;
    let blocked = null;
    for (const out of mine) {
      const chk = swapCheck(ctx, out, c.el);
      const gain = c.proj.total - projection(m, out, h).total;
      if (chk.ok) { if (!best || gain > best.gain) best = { out, gain, bankAfter: chk.bankAfter }; }
      else if (!blocked || gain > blocked.gain) blocked = { out, gain, ...chk };
    }
    if (affordableOnly && !best) continue;
    picks.push({ el: c.el, proj: c.proj, swap: best, blocked });
    if (picks.length >= n) break;
  }
  return picks;
}

// ---- Scout report for one player -------------------------------------------------
export function analyse(m, ctx, el, h) {
  const r = rates(m, el);
  const proj = projection(m, el, h);
  const t = m.teams.get(el.team);
  const notes = [];
  const add = (tone, text) => notes.push({ tone, text });

  const top = candidates(m, el.element_type, h)[0];
  const rating = top ? clamp((proj.total / top.proj.total) * 10, 0, 10) : 5;

  // Availability & news
  const a0 = availability(el, 0);
  if (el.news) add(a0 < 0.75 ? 'bad' : 'warn', el.news);

  // Fixtures
  const fdr = avgFdr(m, el.team, h);
  const blanks = proj.perGW.filter((g) => g.fx.length === 0).map((g) => 'GW' + g.gw);
  const doubles = proj.perGW.filter((g) => g.fx.length > 1).map((g) => 'GW' + g.gw);
  if (fdr != null) {
    if (fdr <= 2.6) add('good', `Kind fixture run — average difficulty ${f1(fdr)} over the next ${h} GWs.`);
    else if (fdr >= 3.4) add('bad', `Tough fixture run — average difficulty ${f1(fdr)} over the next ${h} GWs.`);
  }
  if (doubles.length) add('good', `Double gameweek: ${doubles.join(', ')}.`);
  if (blanks.length) add('bad', `Blank gameweek: ${blanks.join(', ')}.`);

  // Form vs season
  if (r.form >= (+el.points_per_game || 0) + 1.5 && r.form >= 5) add('good', `Hot form: ${el.form} pts/match over the last 30 days vs ${el.points_per_game} season average.`);
  else if (r.form + 1.5 <= (+el.points_per_game || 0)) add('warn', `Form has dipped: ${el.form} recently vs ${el.points_per_game} season average.`);

  // Minutes
  if (r.minShare < 0.6 && el.minutes > 0) add('warn', `Rotation risk — has played ${Math.round(r.minShare * 100)}% of available minutes.`);
  else if (r.minShare >= 0.9) add('good', `Nailed on — ${Math.round(r.minShare * 100)}% of available minutes.`);

  // Underlying numbers
  const gi = el.goals_scored + el.assists;
  const xgi = +el.expected_goal_involvements || 0;
  if (el.element_type >= 3 || r.xGI > 0.25) {
    if (gi - xgi >= 3) add('warn', `Over-performing: ${gi} goal involvements from ${f1(xgi)} xGI — returns may cool.`);
    else if (xgi - gi >= 2.5) add('good', `Under-performing: ${gi} goal involvements from ${f1(xgi)} xGI — returns are due.`);
    if (r.xGI >= 0.6) add('good', `Elite threat: ${r.xGI.toFixed(2)} xGI per 90.`);
  }
  if (el.element_type === 2 || el.element_type === 1) {
    if (r.csProb >= 0.38) add('good', `Strong defence: ~${Math.round(r.csProb * 100)}% clean-sheet chance per match.`);
    else if (r.csProb <= 0.22) add('warn', `Leaky defence: ~${Math.round(r.csProb * 100)}% clean-sheet chance per match.`);
  }
  if (el.element_type !== 1 && r.dcProb >= 0.4) add('good', `Defensive-contribution earner: ${r.dc90.toFixed(1)} per 90 (threshold ${r.dcThr}).`);
  if (el.element_type === 1 && r.saves90 >= 3.2) add('good', `Busy keeper: ${r.saves90.toFixed(1)} saves per 90 = steady save points.`);
  if (el.penalties_order === 1) add('good', 'First-choice penalty taker.');

  // Market
  const net = (el.transfers_in_event || 0) - (el.transfers_out_event || 0);
  if (Math.abs(net) > 50000) add(net > 0 ? 'good' : 'warn', `${net > 0 ? 'Rising' : 'Falling'} demand: ${Math.round(Math.abs(net) / 1000)}k net transfers ${net > 0 ? 'in' : 'out'} this GW.`);
  const own = +el.selected_by_percent;
  if (own >= 35) add('info', `Template pick — ${own}% ownership.`);
  else if (own <= 5 && rating >= 6) add('info', `Differential — only ${own}% ownership.`);

  // Verdict
  let reps = [];
  let verdict = 'KEEP', tone = 'good';
  if (ctx.ids.has(el.id)) {
    reps = replacementsFor(m, ctx, el, h, 3);
    const gain = reps[0] ? reps[0].gain : 0;
    if (a0 <= 0.25 || gain >= 1.2 * h) { verdict = 'SELL'; tone = 'bad'; }
    else if (gain >= 0.6 * h || a0 < 0.75 || r.minShare < 0.55 || blanks.length) { verdict = 'MONITOR'; tone = 'warn'; }
  } else {
    verdict = rating >= 8 ? 'TOP TARGET' : rating >= 6.5 ? 'TARGET' : 'WATCH';
    tone = rating >= 8 ? 'good' : rating >= 6.5 ? 'info' : 'warn';
  }

  return { el, team: t, r, proj, rating, notes, verdict, tone, reps };
}

// ---- Captaincy and line-up ----------------------------------------------------------
export function captaincy(m, ctx) {
  const list = ctx.players.map((el) => {
    const r = rates(m, el);
    const p = projection(m, el, 1);
    const g = p.perGW[0] || { fx: [], pts: 0 };
    // Ceiling: attacking players haul more often — favour explosiveness.
    const ceiling = g.pts + g.fx.reduce((s, x) => s + r.attack * 0.6 * (FDR_MULT[x.fdr] || 1), 0) * availability(el, 0);
    return { el, r, pts: g.pts, fx: g.fx, ceiling, score: g.pts * 0.6 + ceiling * 0.4 };
  });
  return list.sort((a, b) => b.score - a.score);
}

export function bestXI(m, ctx) {
  const rows = ctx.players.map((el) => ({ el, pts: projection(m, el, 1).next }));
  const by = (pos) => rows.filter((x) => x.el.element_type === pos).sort((a, b) => b.pts - a.pts);
  const gk = by(1), d = by(2), md = by(3), fw = by(4);
  let best = null;
  for (let nd = 3; nd <= 5; nd++) for (let nm = 2; nm <= 5; nm++) {
    const nf = 10 - nd - nm;
    if (nf < 1 || nf > 3 || nd > d.length || nm > md.length || nf > fw.length) continue;
    const xi = [gk[0], ...d.slice(0, nd), ...md.slice(0, nm), ...fw.slice(0, nf)].filter(Boolean);
    const total = xi.reduce((s, x) => s + x.pts, 0);
    if (!best || total > best.total) best = { xi, total, formation: `${nd}-${nm}-${nf}` };
  }
  if (!best) return null;
  const inXI = new Set(best.xi.map((x) => x.el.id));
  const benchOut = rows.filter((x) => !inXI.has(x.el.id) && x.el.element_type !== 1).sort((a, b) => b.pts - a.pts);
  best.bench = [gk[1], ...benchOut].filter(Boolean);
  return best;
}
