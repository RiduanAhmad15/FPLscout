import { fpl, getSquad, saveSquad, editKey } from './api.js?v=0.4.1';
import * as E from './engine.js?v=0.4.1';
import * as U from './ui.js?v=0.4.1';
import { renderInsights } from './insights.js?v=0.4.1';

const { esc, badge } = U;
const S = {
  m: null, squad: null, ctx: null,
  h: Number(localStorage.getItem('fplscout.h')) || 5,
  tab: 'matchweek', gwView: null,
  live: new Map(), // gw -> Map(elementId -> stats)
  affordable: true,
};
const view = document.getElementById('view');
const $ = (sel, root = document) => root.querySelector(sel);

// ---------------------------------------------------------------- boot & routing
async function boot() {
  view.innerHTML = U.loading('Loading live FPL data…');
  try {
    const [bs, fx, squad] = await Promise.all([fpl('bootstrap-static'), fpl('fixtures'), getSquad()]);
    S.m = E.buildModel(bs, fx);
    setSquad(squad);
    S.gwView = S.m.current.id;
    await loadLive();
    $('#horizon').value = String(S.h);
    route();
  } catch (e) {
    console.error(e);
    view.innerHTML = U.errorBox(e);
  }
}

// Players in a squad can be FPL ids, or {name, pos, team} when the id isn't known yet (e.g. a squad
// committed to the repo by hand). Names are matched against live FPL data here.
const norm = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').toLowerCase();
function resolveSquad(m, squad) {
  const unresolved = [];
  const players = squad.players.map((p) => {
    if (typeof p === 'number') return p;
    const want = norm(p.name);
    let pool = [...m.els.values()].filter((el) => !p.pos || el.element_type === p.pos);
    if (p.team) pool = pool.filter((el) => m.teams.get(el.team)?.short_name === p.team);
    const hit = pool.find((el) => norm(el.web_name) === want) || pool.find((el) => norm(el.web_name).includes(want) || norm(`${el.first_name} ${el.second_name}`).includes(want));
    if (!hit) unresolved.push(p.name);
    return hit ? hit.id : null;
  }).filter((id) => id != null);
  return { ...squad, players, unresolved };
}

function setSquad(squad) {
  squad = resolveSquad(S.m, squad);
  S.squad = squad;
  S.ctx = E.squadContext(S.m, squad);
  renderHeader();
}

async function loadLive() {
  const cur = S.m.current.id;
  const gws = [];
  for (let g = Math.max(1, cur - 5); g <= cur; g++) gws.push(g);
  const res = await Promise.all(gws.map((g) => fpl(`event/${g}/live`).catch(() => null)));
  gws.forEach((g, i) => res[i] && S.live.set(g, new Map(res[i].elements.map((e) => [e.id, e.stats]))));
}

function route() {
  const tab = location.hash.replace('#', '') || 'matchweek';
  S.tab = ['matchweek', 'squad', 'scout', 'captain', 'insights'].includes(tab) ? tab : 'matchweek';
  document.querySelectorAll('#tabs button').forEach((b) => b.setAttribute('aria-selected', b.dataset.tab === S.tab));
  render();
}

function render() {
  if (!S.m) return;
  try {
    ({ matchweek: renderMatchweek, squad: renderSquad, scout: renderScout, captain: renderCaptain, insights: () => renderInsights(S, view) })[S.tab]();
  } catch (e) {
    console.error(e);
    view.innerHTML = U.errorBox(e);
  }
}

// ---------------------------------------------------------------- header
function renderHeader() {
  const { m, ctx } = S;
  const nextEv = m.next;
  const club3 = [...ctx.clubs.entries()].filter(([, n]) => n >= 3).map(([t]) => m.teams.get(t).short_name);
  $('#hdrMeta').innerHTML = `
    <span class="pill gw">GW${m.current.id}${m.current.finished ? ' · done' : ' · live'}</span>
    ${nextEv ? `<span class="pill">GW${nextEv.id} deadline <b data-deadline="${nextEv.deadline_time}"></b></span>` : ''}
    <span class="pill">Squad £${E.money(ctx.value)}m</span>
    <span class="pill">Bank £${E.money(ctx.bank)}m</span>
    ${club3.length ? `<span class="pill warn" title="You already have 3 players from these clubs">Max 3: ${club3.join(', ')}</span>` : ''}`;
  tickDeadlines();
}

function tickDeadlines() {
  document.querySelectorAll('[data-deadline]').forEach((n) => {
    const ms = new Date(n.dataset.deadline) - Date.now();
    if (ms <= 0) { n.textContent = 'passed'; return; }
    const d = Math.floor(ms / 864e5), h = Math.floor((ms % 864e5) / 36e5), mi = Math.floor((ms % 36e5) / 6e4), s = Math.floor((ms % 6e4) / 1e3);
    n.textContent = d ? `${d}d ${h}h ${mi}m` : `${h}h ${mi}m ${String(s).padStart(2, '0')}s`;
  });
}
setInterval(tickDeadlines, 1000);

const fmtKick = (iso) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const fmtDay = (iso) => new Date(iso).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });

// ---------------------------------------------------------------- Matchweek tab
async function renderMatchweek() {
  const { m, ctx } = S;
  const gw = S.gwView;
  const ev = m.events.find((e) => e.id === gw);
  const fixtures = m.fixtures.filter((f) => f.event === gw).sort((a, b) => new Date(a.kickoff_time) - new Date(b.kickoff_time));
  const status = ev.finished ? 'Finished' : ev.is_current ? 'In progress' : new Date(ev.deadline_time) > Date.now() ? 'Upcoming' : 'In progress';
  const name = (id) => m.els.get(id)?.web_name || '?';

  if (!S.live.has(gw) && (ev.finished || ev.is_current)) {
    try { const d = await fpl(`event/${gw}/live`); S.live.set(gw, new Map(d.elements.map((e) => [e.id, e.stats]))); } catch {}
  }
  const live = S.live.get(gw);

  // Group fixtures by local date
  const groups = new Map();
  for (const f of fixtures) {
    const k = f.kickoff_time ? fmtDay(f.kickoff_time) : 'Date to be confirmed';
    (groups.get(k) || groups.set(k, []).get(k)).push(f);
  }

  const fixtureRow = (f) => {
    const th = m.teams.get(f.team_h), ta = m.teams.get(f.team_a);
    const mine = ctx.players.filter((p) => p.team === f.team_h || p.team === f.team_a);
    const started = f.started || f.finished;
    const center = started
      ? `<span class="score">${f.team_h_score ?? 0}<i>–</i>${f.team_a_score ?? 0}</span><small>${f.finished ? 'FT' : f.minutes + "'"}</small>`
      : `<span class="ko">${new Date(f.kickoff_time).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span>`;
    const stat = (id) => f.stats?.find((s) => s.identifier === id) || { h: [], a: [] };
    const goals = stat('goals_scored');
    const fmtGoals = (arr) => arr.map((g) => `${esc(name(g.element))}${g.value > 1 ? ' ×' + g.value : ''}`).join(', ');
    const myPts = mine.map((p) => {
      const pts = live?.get(p.id)?.total_points;
      return `<span class="mine-chip" title="Your player">${esc(p.web_name)}${started && pts != null ? ` <b>${pts}</b>` : ''}</span>`;
    }).join('');
    return `<div class="fixture ${mine.length ? 'has-mine' : ''}">
      <div class="team home"><span class="fdr-dot fdr${f.team_h_difficulty}" title="Difficulty for ${esc(th.name)}: ${f.team_h_difficulty}"></span>${esc(th.name)} ${badge(th, 28)}</div>
      <div class="center">${center}</div>
      <div class="team away">${badge(ta, 28)} ${esc(ta.name)}<span class="fdr-dot fdr${f.team_a_difficulty}" title="Difficulty for ${esc(ta.name)}: ${f.team_a_difficulty}"></span></div>
      ${started && (goals.h.length || goals.a.length) ? `<div class="scorers"><span>${fmtGoals(goals.h)}</span><span class="ball">⚽</span><span>${fmtGoals(goals.a)}</span></div>` : ''}
      ${mine.length ? `<div class="mine">${myPts}</div>` : ''}
    </div>`;
  };

  // My squad points this GW
  let squadPanel = '';
  if (live) {
    const rows = ctx.players.map((p) => ({ p, s: live.get(p.id) || { total_points: 0, minutes: 0 } })).sort((a, b) => b.s.total_points - a.s.total_points);
    const total = rows.reduce((s, x) => s + x.s.total_points, 0);
    squadPanel = `<section class="panel">
      <div class="panel-head"><h2>Your players · GW${gw}</h2><span class="muted">All 15 combined: <b>${total}</b> pts</span></div>
      <div class="ptslist">${rows.map(({ p, s }) => `<div class="ptsrow ${s.minutes === 0 ? 'dnp' : ''}"><span class="pos-tag sm pos${p.element_type}">${E.POS[p.element_type]}</span>${esc(p.web_name)}<small>${s.minutes}′</small><b>${s.total_points}</b></div>`).join('')}</div>
      <div id="entryBox"></div>
    </section>`;
  }

  const summary = ev.finished || ev.is_current ? `<div class="kpis">
      <div class="kpi"><span>Average score</span><b>${ev.average_entry_score ?? '–'}</b></div>
      <div class="kpi"><span>Highest score</span><b>${ev.highest_score ?? '–'}</b></div>
      <div class="kpi"><span>Most captained</span><b>${esc(name(ev.most_captained))}</b></div>
      <div class="kpi"><span>Player of the week</span><b>${ev.top_element_info ? `${esc(name(ev.top_element_info.id))} · ${ev.top_element_info.points}` : '–'}</b></div>
    </div>` : `<div class="kpis"><div class="kpi wide"><span>Deadline</span><b>${fmtKick(ev.deadline_time)} · <span data-deadline="${ev.deadline_time}"></span></b></div>
      <div class="kpi"><span>Your players with a fixture</span><b>${ctx.players.filter((p) => E.teamFixtures(m, p.team, gw).length).length}/15</b></div></div>`;

  view.innerHTML = `
    <section class="hero">
      <div class="gwnav">
        <button class="btn icon" id="gwPrev" ${gw <= 1 ? 'disabled' : ''} aria-label="Previous gameweek">‹</button>
        <div><h1>${esc(ev.name)}</h1><span class="status ${status.replace(' ', '-').toLowerCase()}">${status}</span></div>
        <button class="btn icon" id="gwNext" ${gw >= m.lastGW ? 'disabled' : ''} aria-label="Next gameweek">›</button>
        ${gw !== m.current.id ? `<button class="btn ghost sm" id="gwNow">Back to latest</button>` : ''}
      </div>
      ${summary}
    </section>
    <div class="mw-grid">
      <section class="panel">
        <div class="panel-head"><h2>Fixtures</h2><span class="muted">Your players are highlighted</span></div>
        ${[...groups.entries()].map(([day, fs]) => `<h3 class="day">${esc(day)}</h3>${fs.map(fixtureRow).join('')}`).join('') || '<p class="muted">No fixtures.</p>'}
      </section>
      <div class="side">
        ${squadPanel}
        ${scoreGrid()}
      </div>
    </div>`;

  $('#gwPrev').onclick = () => { S.gwView--; render(); };
  $('#gwNext').onclick = () => { S.gwView++; render(); };
  const now = $('#gwNow'); if (now) now.onclick = () => { S.gwView = m.current.id; render(); };
  tickDeadlines();
  if (S.squad.teamId && live) renderEntry(gw);
}

async function renderEntry(gw) {
  const box = $('#entryBox');
  if (!box) return;
  try {
    const hist = await fpl(`entry/${S.squad.teamId}/history`);
    const row = hist.current.find((r) => r.event === gw);
    if (!row) return;
    box.innerHTML = `<div class="kpis compact">
      <div class="kpi"><span>Your FPL score</span><b>${row.points}${row.event_transfers_cost ? ` <small>(−${row.event_transfers_cost})</small>` : ''}</b></div>
      <div class="kpi"><span>GW rank</span><b>${(row.rank ?? 0).toLocaleString()}</b></div>
      <div class="kpi"><span>Overall rank</span><b>${(row.overall_rank ?? 0).toLocaleString()}</b></div>
    </div>`;
  } catch { box.innerHTML = '<p class="muted small">Could not load your FPL team history.</p>'; }
}

function scoreGrid() {
  const { ctx } = S;
  const gws = [...S.live.keys()].sort((a, b) => a - b).slice(-6);
  if (!gws.length) return '';
  const rows = ctx.players.map((p) => {
    const vals = gws.map((g) => S.live.get(g).get(p.id)?.total_points ?? 0);
    return { p, vals, sum: vals.reduce((a, b) => a + b, 0) };
  });
  const cls = (v) => (v >= 10 ? 'haul' : v >= 6 ? 'ret' : v >= 3 ? 'ok' : v > 0 ? 'low' : 'zero');
  return `<section class="panel">
    <div class="panel-head"><h2>Gameweek scores</h2><span class="muted">Last ${gws.length} GWs</span></div>
    <div class="table-wrap"><table class="grid">
      <thead><tr><th>Player</th>${gws.map((g) => `<th>GW${g}</th>`).join('')}<th>Total</th></tr></thead>
      <tbody>${rows.map((r) => `<tr><td><span class="pos-tag sm pos${r.p.element_type}">${E.POS[r.p.element_type]}</span>${esc(r.p.web_name)}</td>${r.vals.map((v) => `<td class="c ${cls(v)}">${v}</td>`).join('')}<td class="tot">${r.sum}</td></tr>`).join('')}</tbody>
    </table></div>
  </section>`;
}

// ---------------------------------------------------------------- My Squad tab
function renderSquad() {
  const { m, ctx, h } = S;
  const analyses = ctx.players.map((el) => E.analyse(m, ctx, el, h));
  const order = (a, b) => a.el.element_type - b.el.element_type || b.proj.total - a.proj.total;
  analyses.sort(order);
  const counts = { SELL: 0, MONITOR: 0, KEEP: 0 };
  analyses.forEach((a) => counts[a.verdict]++);
  const totalX = analyses.reduce((s, a) => s + a.proj.total, 0);

  const missing = ctx.missing.length ? `<div class="banner warn">Some saved player ids were not found in this season's FPL data (${ctx.missing.join(', ')}). Use <b>Edit squad</b> to fix.</div>` : '';
  const unres = S.squad.unresolved?.length ? `<div class="banner warn">Could not find ${S.squad.unresolved.map(esc).join(', ')} in today's FPL data. Use <b>Edit squad</b> to pick them.</div>` : '';
  const shapeIssues = Object.entries(E.SQUAD_SHAPE).filter(([p, n]) => ctx.players.filter((x) => x.element_type === +p).length !== n).map(([p, n]) => `${n} ${E.POS[p]}`);
  const shapeBanner = shapeIssues.length ? `<div class="banner warn">An FPL squad needs ${shapeIssues.join(', ')}.</div>` : '';

  const table = `<div class="table-wrap"><table class="list">
    <thead><tr><th>Player</th><th>Pos</th><th>Club</th><th class="r">Price</th><th class="r">Pts</th><th class="r">Form</th><th>Next ${Math.max(h, 3)}</th><th class="r">xPts</th><th>Verdict</th><th>Best swap (fits budget &amp; club limit)</th></tr></thead>
    <tbody>${analyses.map((a) => {
      const rep = a.reps[0];
      return `<tr>
        <td><b>${esc(a.el.web_name)}</b>${a.el.news ? ` <span class="news-dot" title="${esc(a.el.news)}">!</span>` : ''}</td>
        <td><span class="pos-tag sm pos${a.el.element_type}">${E.POS[a.el.element_type]}</span></td>
        <td>${badge(a.team, 18)} ${esc(a.team.short_name)}</td>
        <td class="r">£${E.money(a.el.now_cost)}m ${U.priceDelta(a.el)}</td>
        <td class="r">${a.el.total_points}</td>
        <td class="r">${esc(a.el.form)}</td>
        <td class="fxcell">${U.fixtureChips(m, a.el.team, Math.max(h, 3))}</td>
        <td class="r"><b>${E.f1(a.proj.total)}</b></td>
        <td>${U.toneChip(a.tone, a.verdict)}</td>
        <td>${rep && rep.gain > 0.5 ? `${esc(rep.in.web_name)} <span class="muted">(${m.teams.get(rep.in.team).short_name}, £${E.money(rep.in.now_cost)}m)</span> <b class="gain">+${E.f1(rep.gain)}</b>` : '<span class="muted">No clear upgrade</span>'}</td>
      </tr>`;
    }).join('')}</tbody>
  </table></div>`;

  const cards = analyses.map((a) => {
    const reps = a.reps.filter((r) => r.gain > 0.5);
    const footer = `<div class="pc-foot">${reps.length
      ? `<div class="pc-section-title">Scout's alternatives</div>${reps.map((r) => `<div class="alt"><span>${badge(m.teams.get(r.in.team), 18)} <b>${esc(r.in.web_name)}</b> <small>£${E.money(r.in.now_cost)}m</small></span><span class="gain">+${E.f1(r.gain)} xPts</span></div>`).join('')}`
      : `<div class="pc-section-title">Scout's view</div><p class="small muted">No affordable upgrade beats him over the next ${h} GW${h > 1 ? 's' : ''}. Hold.</p>`}</div>`;
    return U.playerCard(m, a, { live: S.live, h, footer });
  });

  view.innerHTML = `
    ${missing}${unres}${shapeBanner}
    <section class="summary-bar">
      <div class="kpi"><span>Squad value</span><b>£${E.money(ctx.value)}m</b></div>
      <div class="kpi"><span>In the bank</span><b>£${E.money(ctx.bank)}m</b></div>
      <div class="kpi"><span>Squad xPts · ${h} GW${h > 1 ? 's' : ''}</span><b>${E.f1(totalX)}</b></div>
      <div class="kpi"><span>Scout verdicts</span><b>${U.toneChip('bad', counts.SELL + ' sell')} ${U.toneChip('warn', counts.MONITOR + ' monitor')} ${U.toneChip('good', counts.KEEP + ' keep')}</b></div>
      <div class="kpi"><span>Clubs (max 3)</span><b class="clubs">${[...ctx.clubs.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) => `<span class="club ${n >= 3 ? 'full' : ''}" title="${esc(m.teams.get(t).name)}">${badge(m.teams.get(t), 16)}${n}</span>`).join('')}</b></div>
    </section>
    <section class="panel">
      <div class="panel-head"><h2>Players &amp; values</h2><span class="muted">Projections over the next ${h} GW${h > 1 ? 's' : ''}</span></div>
      ${table}
    </section>
    <h2 class="section-title">Player cards</h2>
    ${[1, 2, 3, 4].map((p) => `<h3 class="pos-heading pos${p}">${E.POS_LONG[p]}</h3><div class="cards">${cards.filter((_, i) => analyses[i].el.element_type === p).join('')}</div>`).join('')}`;
}

// ---------------------------------------------------------------- Scout tab
function renderScout() {
  const { m, ctx, h } = S;
  const moves = E.bestMoves(m, ctx, h, 5).filter((mv) => mv.gain > 0.5);
  const per = { 1: 3, 2: 3, 3: 3, 4: 3 };

  const section = (pos) => {
    const picks = E.scoutPicks(m, ctx, pos, h, per[pos], S.affordable);
    if (!picks.length) return `<h3 class="pos-heading pos${pos}">${E.POS_LONG[pos]}</h3><p class="muted">No ${E.POS_LONG[pos].toLowerCase()} fit your budget and club limits right now.</p>`;
    const noUpgrade = picks.every((p) => !p.swap || p.swap.gain <= 0);
    const hint = noUpgrade ? `<p class="small muted">Your ${E.POS_LONG[pos].toLowerCase()} already project as well as anyone you can afford — no change needed here. Best alternatives shown for reference.</p>` : '';
    return `<h3 class="pos-heading pos${pos}">${E.POS_LONG[pos]}</h3>${hint}<div class="cards">${picks.map((p) => {
      const a = E.analyse(m, ctx, p.el, h);
      if (p.swap && p.swap.gain <= 0) { a.verdict = 'NO UPGRADE'; a.tone = 'info'; }
      else if (p.swap && p.swap.gain < 0.6 * h && a.verdict === 'TOP TARGET') { a.verdict = 'TARGET'; a.tone = 'info'; }
      let footer;
      if (p.swap) {
        footer = `<div class="pc-foot swap ${p.swap.gain > 0 ? 'pos' : ''}"><div class="pc-section-title">Replace</div>
          <div class="alt"><span>${badge(m.teams.get(p.swap.out.team), 18)} <b>${esc(p.swap.out.web_name)}</b> <small>£${E.money(p.swap.out.now_cost)}m</small></span>
          <span class="gain ${p.swap.gain <= 0 ? 'neg' : ''}">${p.swap.gain > 0 ? '+' : ''}${E.f1(p.swap.gain)} xPts</span></div>
          <p class="small muted">Bank after: £${E.money(p.swap.bankAfter)}m · ${p.swap.gain > 0.6 * h ? 'Strong move' : p.swap.gain > 0 ? 'Marginal — wait for a free transfer' : 'Not worth a transfer yet'}</p></div>`;
      } else if (p.blocked) {
        const why = p.blocked.reason === 'club' ? `you'd have ${p.blocked.clubAfter} from ${esc(m.teams.get(p.el.team).short_name)} (max 3)` : `£${E.money(p.blocked.short)}m short even selling ${esc(p.blocked.out.web_name)}`;
        footer = `<div class="pc-foot"><div class="pc-section-title">Not possible right now</div><p class="small muted">${why}.</p></div>`;
      }
      return U.playerCard(m, a, { live: S.live, h, footer });
    }).join('')}</div>`;
  };

  view.innerHTML = `
    <section class="panel">
      <div class="panel-head"><h2>Best transfers for your squad</h2><span class="muted">One move each · respects budget and the 3-per-club rule</span></div>
      ${moves.length ? `<div class="moves">${moves.map((mv) => U.moveRow(m, mv, h)).join('')}</div>
        <p class="small muted">Rule of thumb: an extra transfer costs −4, so only take a hit if the gain is clearly bigger than 4 over your planning window.</p>`
        : '<p class="muted">Your squad is in good shape — no single transfer gains more than half a point.</p>'}
    </section>
    <div class="toolbar">
      <h2 class="section-title">Scout shortlist</h2>
      <label class="switch"><input type="checkbox" id="affordable" ${S.affordable ? 'checked' : ''}> Only show players I can afford</label>
    </div>
    ${[1, 2, 3, 4].map(section).join('')}`;

  $('#affordable').onchange = (e) => { S.affordable = e.target.checked; render(); };
}

// ---------------------------------------------------------------- Captain tab
function renderCaptain() {
  const { m, ctx } = S;
  const gw = m.startGW;
  const ranks = E.captaincy(m, ctx);
  const xi = E.bestXI(m, ctx);
  const cap = ranks[0], vc = ranks[1];
  const diff = ranks.slice(2, 8).filter((r) => +r.el.selected_by_percent < 20).sort((a, b) => b.score - a.score)[0];

  const why = (r) => {
    const out = [];
    for (const x of r.fx) out.push(`${x.home ? 'Home' : 'Away'} vs ${m.teams.get(x.opp).name} (difficulty ${x.fdr})`);
    if (r.fx.length > 1) out.push('Double gameweek — two chances to score');
    if (!r.fx.length) out.push('No fixture this gameweek');
    out.push(`Form ${r.el.form} · ${r.r.xGI.toFixed(2)} xGI per 90`);
    if (r.el.penalties_order === 1) out.push('On penalties');
    if (r.el.news) out.push(r.el.news);
    out.push(`${r.el.selected_by_percent}% owned${+r.el.selected_by_percent > 30 ? ' — safe, template captain' : +r.el.selected_by_percent < 10 ? ' — differential' : ''}`);
    return out;
  };
  const pod = (r, label, cls) => r ? `<article class="podium ${cls}">
      <div class="armband">${label}</div>
      <img class="pod-photo" src="${U.photoUrl(r.el)}" alt="" onerror="this.remove()">
      <div class="pod-body">
        <div class="pc-pos">${badge(m.teams.get(r.el.team), 20)} ${esc(m.teams.get(r.el.team).name)}</div>
        <h3>${esc(r.el.web_name)}</h3>
        <div class="pod-nums"><div><b>${E.f1(r.pts)}</b><span>xPts</span></div><div><b>${E.f1(r.pts * 2)}</b><span>as captain</span></div><div><b>${E.f1(r.ceiling)}</b><span>ceiling</span></div></div>
        <ul class="notes">${why(r).map((t) => `<li class="tone-info">${esc(t)}</li>`).join('')}</ul>
      </div></article>` : '';

  const tile = (x, isCap, isVc) => `<div class="tile pos${x.el.element_type}">
      ${isCap ? '<span class="arm c">C</span>' : isVc ? '<span class="arm v">V</span>' : ''}
      <img src="${U.photoUrl(x.el)}" alt="" onerror="this.remove()">
      <b>${esc(x.el.web_name)}</b>
      <small>${E.teamFixtures(m, x.el.team, gw).map((f) => m.teams.get(f.opp).short_name + (f.home ? ' (H)' : ' (A)')).join(', ') || 'Blank'}</small>
      <span class="tile-x">${E.f1(x.pts)}</span></div>`;
  const pitch = xi ? [1, 2, 3, 4].map((p) => `<div class="prow">${xi.xi.filter((x) => x.el.element_type === p).map((x) => tile(x, x.el.id === cap?.el.id, x.el.id === vc?.el.id)).join('')}</div>`).join('') : '';

  view.innerHTML = `
    <section class="hero slim"><h1>Captain picks · GW${gw}</h1><p class="muted">Deadline ${m.next ? `${fmtKick(m.next.deadline_time)} · <b data-deadline="${m.next.deadline_time}"></b>` : '—'}</p></section>
    <div class="podiums">${pod(cap, 'CAPTAIN', 'gold')}${pod(vc, 'VICE', 'silver')}${pod(diff, 'DIFFERENTIAL', 'bronze')}</div>
    <div class="cap-grid">
      <section class="panel">
        <div class="panel-head"><h2>Suggested starting XI</h2><span class="muted">${xi ? `${xi.formation} · ${E.f1(xi.total + (cap ? cap.pts : 0))} xPts incl. captain` : ''}</span></div>
        <div class="pitch">${pitch}</div>
        ${xi ? `<div class="bench"><span class="muted">Bench order</span>${xi.bench.map((x, i) => `<span class="bench-p">${i === 0 ? 'GK' : i}. ${esc(x.el.web_name)} <small>${E.f1(x.pts)}</small></span>`).join('')}</div>` : ''}
      </section>
      <section class="panel">
        <div class="panel-head"><h2>Captaincy ranking</h2><span class="muted">Your 15 players</span></div>
        <div class="table-wrap"><table class="list">
          <thead><tr><th>#</th><th>Player</th><th>Fixture</th><th class="r">xPts</th><th class="r">Ceiling</th><th class="r">Owned</th></tr></thead>
          <tbody>${ranks.map((r, i) => `<tr class="${i < 2 ? 'lead' : ''}"><td>${i + 1}</td><td><span class="pos-tag sm pos${r.el.element_type}">${E.POS[r.el.element_type]}</span>${esc(r.el.web_name)}</td>
            <td class="fxcell">${r.fx.map((x) => `<span class="fx fdr${x.fdr}">${m.teams.get(x.opp).short_name}<small>${x.home ? 'H' : 'A'}</small></span>`).join('') || '<span class="fx blank">—</span>'}</td>
            <td class="r"><b>${E.f1(r.pts)}</b></td><td class="r">${E.f1(r.ceiling)}</td><td class="r">${r.el.selected_by_percent}%</td></tr>`).join('')}</tbody>
        </table></div>
      </section>
    </div>`;
  tickDeadlines();
}

// ---------------------------------------------------------------- Edit squad dialog
function openSquadEditor() {
  const { m, squad } = S;
  const dlg = $('#squadDialog');
  const label = (el) => `${el.web_name} — ${m.teams.get(el.team).short_name} £${E.money(el.now_cost)}m [${el.id}]`;
  const byPos = { 1: [], 2: [], 3: [], 4: [] };
  [...m.els.values()].sort((a, b) => b.total_points - a.total_points).forEach((el) => byPos[el.element_type].push(el));
  const current = squad.players.map((id) => m.els.get(id)).filter(Boolean);
  const slots = [];
  for (const p of [1, 2, 3, 4]) {
    const mine = current.filter((el) => el.element_type === p);
    for (let i = 0; i < E.SQUAD_SHAPE[p]; i++) slots.push({ pos: p, el: mine[i] || null });
  }

  dlg.innerHTML = `<form method="dialog" class="editor">
    <h2>Edit squad</h2>
    <p class="muted small">After you make transfers in the official FPL app, update your 15 here. Start typing a name to search.</p>
    ${[1, 2, 3, 4].map((p) => `<datalist id="dl${p}">${byPos[p].map((el) => `<option value="${esc(label(el))}"></option>`).join('')}</datalist>`).join('')}
    <div class="slots">${slots.map((s, i) => `<label class="slot"><span class="pos-tag sm pos${s.pos}">${E.POS[s.pos]}</span><input list="dl${s.pos}" data-pos="${s.pos}" name="p${i}" value="${s.el ? esc(label(s.el)) : ''}" placeholder="Search ${E.POS_LONG[s.pos].toLowerCase().slice(0, -1)}…" autocomplete="off"></label>`).join('')}</div>
    <div class="row2">
      <label>Money in the bank (£m)<input type="number" step="0.1" min="0" max="100" name="bank" value="${squad.bank}"></label>
      <label>FPL team ID <small class="muted">(optional — from your team's URL)</small>
        <span class="inline"><input type="number" min="1" name="teamId" value="${squad.teamId ?? ''}" placeholder="e.g. 1234567"><button type="button" class="btn sm" id="syncBtn">Import from FPL</button></span></label>
    </div>
    ${squad.needsKey ? `<label class="keyrow">Edit key <small class="muted">(needed to save on the live site — remembered on this device)</small>
      <input type="password" name="editKey" value="${esc(editKey.get())}" autocomplete="off" placeholder="Your FPLscout edit key"></label>` : ''}
    <p class="msg" id="editMsg" role="status"></p>
    <div class="actions"><button value="cancel" class="btn ghost" formnovalidate>Cancel</button><button type="button" class="btn primary" id="saveSquad">Save squad</button></div>
  </form>`;

  const idFrom = (v) => { const mm = /\[(\d+)\]\s*$/.exec(v || ''); return mm ? +mm[1] : null; };
  const msg = $('#editMsg', dlg);

  $('#syncBtn', dlg).onclick = async () => {
    const teamId = +$('[name=teamId]', dlg).value;
    if (!teamId) { msg.textContent = 'Enter your FPL team ID first.'; return; }
    msg.textContent = 'Importing…';
    try {
      const picks = await fpl(`entry/${teamId}/event/${m.current.id}/picks`);
      const els = picks.picks.map((p) => m.els.get(p.element)).filter(Boolean);
      const inputs = [...dlg.querySelectorAll('input[data-pos]')];
      for (const p of [1, 2, 3, 4]) {
        const mine = els.filter((el) => el.element_type === p);
        inputs.filter((i) => +i.dataset.pos === p).forEach((inp, i) => { inp.value = mine[i] ? label(mine[i]) : ''; });
      }
      $('[name=bank]', dlg).value = (picks.entry_history.bank / 10).toFixed(1);
      msg.textContent = `Imported your GW${m.current.id} team. Transfers made for the next deadline only show up after it passes. Click Save.`;
    } catch (e) { msg.textContent = 'Import failed — check the team ID. (' + e.message + ')'; }
  };

  $('#saveSquad', dlg).onclick = async () => {
    const inputs = [...dlg.querySelectorAll('input[data-pos]')];
    const ids = inputs.map((i) => idFrom(i.value));
    if (ids.some((x) => !x)) { msg.textContent = 'Pick all 15 players from the suggestions list.'; return; }
    if (new Set(ids).size !== 15) { msg.textContent = 'The same player appears twice.'; return; }
    const els = ids.map((id) => m.els.get(id));
    for (const [i, inp] of inputs.entries()) if (els[i].element_type !== +inp.dataset.pos) { msg.textContent = `${els[i].web_name} is not a ${E.POS[inp.dataset.pos]}.`; return; }
    const clubs = new Map();
    els.forEach((el) => clubs.set(el.team, (clubs.get(el.team) || 0) + 1));
    const over = [...clubs.entries()].filter(([, n]) => n > E.MAX_PER_CLUB);
    if (over.length) { msg.textContent = `Max 3 players per club — you have ${over.map(([t, n]) => `${n} from ${m.teams.get(t).name}`).join(', ')}.`; return; }
    const bank = +$('[name=bank]', dlg).value || 0;
    const teamId = +$('[name=teamId]', dlg).value || null;
    const keyInput = $('[name=editKey]', dlg);
    if (keyInput) {
      if (!keyInput.value) { msg.textContent = 'Enter your edit key to save on the live site.'; return; }
      editKey.set(keyInput.value);
    }
    try {
      const saved = await saveSquad({ players: ids, bank, teamId, names: els.map((e) => e.web_name) });
      m.memo.clear();
      setSquad(saved);
      dlg.close();
      render();
    } catch (e) { msg.textContent = e.message; }
  };
  dlg.showModal();
}

// ---------------------------------------------------------------- events
window.addEventListener('hashchange', route);
document.querySelectorAll('#tabs button').forEach((b) => (b.onclick = () => { location.hash = b.dataset.tab; }));
$('#horizon').onchange = (e) => { S.h = +e.target.value; localStorage.setItem('fplscout.h', S.h); render(); };
$('#editSquadBtn').onclick = () => S.m && openSquadEditor();
boot();
