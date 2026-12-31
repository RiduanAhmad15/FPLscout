// Insights tab: looks back over the last gameweeks to show what went wrong, then offers two plans
// for the next free transfer. Everything is computed live from FPL data; no stored results.
import * as E from './engine.js?v=0.4.1';
import * as U from './ui.js?v=0.4.1';
import { fpl } from './api.js?v=0.4.1';

const { esc, badge } = U;
const POSN = E.POS;

// Points per player per finished GW from the live data already loaded by the app.
function window_(S) {
  const gws = [...S.live.keys()].sort((a, b) => a - b);
  const done = gws.filter((g) => S.m.events.find((e) => e.id === g)?.finished);
  return done.length ? done : gws;
}
const ptsOf = (S, g, id) => S.live.get(g)?.get(id)?.total_points ?? 0;
const minsOf = (S, g, id) => S.live.get(g)?.get(id)?.minutes ?? 0;

// Best possible XI (valid formation) from the 15 in a past GW, with the top scorer doubled as captain.
function hindsightXI(S, g) {
  const rows = S.ctx.players.map((el) => ({ el, pts: ptsOf(S, g, el.id) }));
  const by = (p) => rows.filter((r) => r.el.element_type === p).sort((a, b) => b.pts - a.pts);
  const gk = by(1), d = by(2), md = by(3), fw = by(4);
  let best = null;
  for (let nd = 3; nd <= 5; nd++) for (let nm = 2; nm <= 5; nm++) {
    const nf = 10 - nd - nm;
    if (nf < 1 || nf > 3 || nd > d.length || nm > md.length || nf > fw.length) continue;
    const xi = [gk[0], ...d.slice(0, nd), ...md.slice(0, nm), ...fw.slice(0, nf)].filter(Boolean);
    const sum = xi.reduce((s, x) => s + x.pts, 0);
    if (!best || sum > best.sum) best = { xi, sum };
  }
  if (!best) return null;
  const cap = best.xi.reduce((a, b) => (b.pts > a.pts ? b : a), best.xi[0]);
  return { ...best, cap, total: best.sum + cap.pts };
}

function lookback(S) {
  const { m, ctx } = S;
  const gws = window_(S);
  const per = ctx.players.map((el) => {
    const pts = gws.map((g) => ptsOf(S, g, el.id));
    const mins = gws.reduce((s, g) => s + minsOf(S, g, el.id), 0);
    const total = pts.reduce((a, b) => a + b, 0);
    return { el, pts, total, avg: total / Math.max(1, gws.length), mins, blanks: pts.filter((p) => p <= 2).length };
  }).sort((a, b) => b.total - a.total);

  const weeks = gws.map((g) => {
    const ev = m.events.find((e) => e.id === g);
    const hx = hindsightXI(S, g);
    return { g, avg: ev?.average_entry_score ?? null, top: ev?.highest_score ?? null, hx };
  });

  // Who you could have had: best scorers over the window, not owned, that fit the money of your
  // cheapest-scoring player in that position.
  const missed = [1, 2, 3, 4].map((pos) => {
    const mine = per.filter((p) => p.el.element_type === pos).sort((a, b) => a.total - b.total);
    const weakest = mine[0];
    if (!weakest) return null;
    const budget = weakest.el.now_cost + ctx.bank;
    const pool = m.bs.elements
      .filter((el) => el.element_type === pos && !ctx.ids.has(el.id) && el.now_cost <= budget)
      .map((el) => ({ el, total: gws.reduce((s, g) => s + ptsOf(S, g, el.id), 0) }))
      .filter((x) => E.swapCheck(ctx, weakest.el, x.el).ok)
      .sort((a, b) => b.total - a.total)
      .slice(0, 3);
    return { pos, weakest, pool };
  }).filter(Boolean);

  return { gws, per, weeks, missed };
}

// Plain-language findings, worst first.
function findings(S, L) {
  const { m, ctx, h } = S;
  const out = [];
  const add = (tone, title, text) => out.push({ tone, title, text });
  const n = L.gws.length;

  const vsAvg = L.weeks.filter((w) => w.hx && w.avg != null);
  const below = vsAvg.filter((w) => w.hx.total < w.avg);
  if (below.length) add('bad', 'Even your best line-up lost to the average',
    `In ${below.length} of the last ${vsAvg.length} GWs (${below.map((w) => 'GW' + w.g).join(', ')}), the best XI you could have picked from your 15, with the perfect captain, still scored less than the average manager. That points to the squad itself, not just team selection.`);

  const dead = L.per.filter((p) => p.avg < 2.5 && p.el.element_type !== 1);
  if (dead.length) add('bad', `${dead.length} player${dead.length > 1 ? 's' : ''} giving almost nothing`,
    dead.map((p) => `${p.el.web_name} ${p.total} pts in ${n} GWs (${p.mins} mins)`).join('; ') + '. Money tied up here is money not working.');

  const flagged = ctx.players.filter((el) => E.availability(el, 0) < 0.75);
  if (flagged.length) add('bad', 'Injury or suspension flags', flagged.map((el) => `${el.web_name}: ${el.news || 'doubtful'}`).join(' · '));

  const fallers = ctx.players.filter((el) => el.cost_change_start <= -2);
  if (fallers.length) add('warn', 'Price drops since you could have sold', fallers.map((el) => `${el.web_name} −£${E.money(-el.cost_change_start)}m`).join(', ') + ' — falling prices usually follow poor returns or minutes.');

  const caps = L.weeks.filter((w) => w.hx).map((w) => w.hx.cap.el.web_name);
  const capSet = new Set(caps);
  if (caps.length >= 3 && capSet.size >= Math.ceil(caps.length * 0.6)) add('warn', 'No single reliable captain',
    `The best captain from your squad changed almost every week (${caps.join(' → ')}). A strong FPL squad usually has one or two players you can captain every week without thinking.`);

  const xi = E.bestXI(m, ctx);
  if (xi) {
    const benchCost = xi.bench.reduce((s, b) => s + b.el.now_cost, 0);
    if (benchCost >= 190) add('warn', 'Too much money on the bench', `Your 4 subs cost £${E.money(benchCost)}m. Around £17–18m is typical; the rest is better spent on a starter.`);
  }

  const fwd = ctx.players.filter((el) => el.element_type === 4);
  const fwdCost = fwd.reduce((s, el) => s + el.now_cost, 0);
  const fwdPts = L.per.filter((p) => p.el.element_type === 4).reduce((s, p) => s + p.total, 0);
  const midPts = L.per.filter((p) => p.el.element_type === 3).reduce((s, p) => s + p.total, 0);
  if (fwdCost >= 280 && fwdPts < midPts) add('warn', 'Forward line is expensive for what it returns', `£${E.money(fwdCost)}m on 3 forwards for ${fwdPts} pts in ${n} GWs, vs ${midPts} from your midfield.`);

  const hard = ctx.players.filter((el) => { const f = E.avgFdr(m, el.team, h); return f != null && f >= 3.4; });
  if (hard.length >= 3) add('warn', 'Tough fixtures coming for several of your players', hard.map((el) => el.web_name).join(', ') + ` face an average difficulty of 3.4+ over the next ${h} GWs.`);

  const top = L.per[0];
  if (top) add('good', 'What is working', `${top.el.web_name} leads your squad with ${top.total} pts in ${n} GWs${L.per[1] ? `, then ${L.per[1].el.web_name} (${L.per[1].total})` : ''}. Build around them.`);
  return out;
}

// Two different ways to use one free transfer.
function plans(S, L) {
  const { m, ctx, h } = S;
  const reps = (out) => E.replacementsFor(m, ctx, out, h, 8);

  // A — Steady: fix one of the squad's 3 biggest problems (flagged first, then weakest recent scorers,
  // goalkeepers excluded) with the best-projected replacement that is already widely owned (10%+).
  const avgOf = (el) => L.per.find((p) => p.el.id === el.id)?.avg ?? 0;
  const problems = [...ctx.players].filter((el) => el.element_type !== 1)
    .sort((a, b) => (E.availability(a, 0) - E.availability(b, 0)) * 10 + (avgOf(a) - avgOf(b))).slice(0, 3);
  let aMove = null;
  for (const out of problems) for (const r of reps(out)) if (+r.in.selected_by_percent >= 10 && (!aMove || r.gain > aMove.gain)) aMove = r;
  const steady = aMove && {
    tag: 'Plan A · Steady', tone: 'good', move: aMove,
    why: [
      `${aMove.out.web_name} is your weakest link: ${L.per.find((p) => p.el.id === aMove.out.id)?.total ?? 0} pts in the last ${L.gws.length} GWs${aMove.out.news ? ` (${aMove.out.news})` : ''}.`,
      `${aMove.in.web_name} is the best-projected affordable replacement: +${E.f1(aMove.gain)} xPts over ${h} GWs.`,
      `Owned by ${aMove.in.selected_by_percent}% — protects your rank if he scores.`],
  };

  // B — Bold: the best low-ownership attacker move (under 10% owned), aiming to climb rank.
  let bMove = null;
  for (const out of ctx.players.filter((el) => el.element_type >= 3 && el.id !== aMove?.out.id)) {
    for (const r of reps(out)) if (+r.in.selected_by_percent < 10 && r.gain > 0 && (!bMove || r.gain > bMove.gain)) bMove = r;
  }
  const bold = bMove ? {
    tag: 'Plan B · Bold differential', tone: 'info', move: bMove,
    why: [
      `${bMove.in.web_name} is owned by only ${bMove.in.selected_by_percent}%, so his points gain you rank on most managers.`,
      `Projected +${E.f1(bMove.gain)} xPts over ${h} GWs vs ${bMove.out.web_name}.`,
      'Higher risk: smaller sample, more variance. Best if you are chasing a mini-league or rank gap.'],
  } : null;

  const best = E.bestMoves(m, ctx, h, 1)[0];
  const roll = !best || best.gain < 0.6 * h;
  return { steady, bold, roll, best };
}

const moveCard = (m, p) => `<div class="plan tone-${p.tone}">
  <div class="plan-tag">${esc(p.tag)}</div>
  <div class="plan-move">
    <span class="out">${badge(m.teams.get(p.move.out.team), 20)} <b>${esc(p.move.out.web_name)}</b> <small>£${E.money(p.move.out.now_cost)}m</small></span>
    <span class="arrow">→</span>
    <span class="in">${badge(m.teams.get(p.move.in.team), 20)} <b>${esc(p.move.in.web_name)}</b> <small>£${E.money(p.move.in.now_cost)}m · ${POSN[p.move.in.element_type]}</small></span>
    <span class="gain">+${E.f1(p.move.gain)} xPts</span>
  </div>
  <div class="fxrow">${U.fixtureChips(m, p.move.in.team, Math.max(S_h, 3))}</div>
  <ul>${p.why.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>
  <p class="small muted">Bank after: £${E.money(p.move.bankAfter)}m</p>
</div>`;
let S_h = 5;


// ---- v0.4.1: two line-ups for the next gameweek --------------------------------------------
// A · Max points: the formation and XI with the highest projected points.
// B · Safe & nailed: weights each player's projection by minutes security and fitness, so
//     rotation risks and doubts drop to the bench; usually a different shape.
function lineupFor(m, ctx, score) {
  const rows = ctx.players.map((el) => ({ el, pts: E.projection(m, el, 1).next, s: score(el) }));
  const by = (p) => rows.filter((x) => x.el.element_type === p).sort((a, b) => b.s - a.s);
  const gk = by(1), d = by(2), md = by(3), fw = by(4);
  const all = [];
  for (let nd = 3; nd <= 5; nd++) for (let nm = 2; nm <= 5; nm++) {
    const nf = 10 - nd - nm;
    if (nf < 1 || nf > 3 || nd > d.length || nm > md.length || nf > fw.length || !gk.length) continue;
    const xi = [gk[0], ...d.slice(0, nd), ...md.slice(0, nm), ...fw.slice(0, nf)];
    all.push({ xi, formation: `${nd}-${nm}-${nf}`, score: xi.reduce((t, x) => t + x.s, 0), pts: xi.reduce((t, x) => t + x.pts, 0) });
  }
  all.sort((a, b) => b.score - a.score);
  return all.map((o) => {
    const ids = new Set(o.xi.map((x) => x.el.id));
    const bench = [gk[1], ...rows.filter((x) => !ids.has(x.el.id) && x.el.element_type !== 1).sort((a, b) => b.s - a.s)].filter(Boolean);
    const caps = [...o.xi].sort((a, b) => b.pts - a.pts);
    return { ...o, bench, cap: caps[0], vc: caps[1], total: o.pts + (caps[0]?.pts || 0) };
  });
}
function lineups(S) {
  const { m, ctx } = S;
  if (ctx.players.length !== 15) return '';
  const max = lineupFor(m, ctx, (el) => E.projection(m, el, 1).next);
  const safe = lineupFor(m, ctx, (el) => E.projection(m, el, 1).next * (0.5 + 0.5 * E.rates(m, el).minShare) * E.availability(el, 0));
  const A = max[0];
  let B = safe.find((o) => o.formation !== A.formation) || safe[0];
  const same = (x, y) => x.xi.map((r) => r.el.id).sort().join() === y.xi.map((r) => r.el.id).sort().join();
  if (same(A, B)) B = max.find((o) => o.formation !== A.formation) || B;
  const gw = m.startGW;
  const line = (o, p) => o.xi.filter((x) => x.el.element_type === p).map((x) => `<span class="xp ${x.el.news ? 'flag' : ''}"><span class="nm">${esc(x.el.web_name)}</span><small>${x === o.cap ? '<b class="cc">C</b> ' : x === o.vc ? '<b class="cc vc">V</b> ' : ''}${E.f1(x.pts)}</small></span>`).join('');
  const card = (o, tag, tone, note) => `<div class="plan tone-${tone}">
    <div class="plan-tag">${tag} · ${o.formation}</div>
    <div class="xi-pitch">${[1, 2, 3, 4].map((p) => `<div class="xi-line">${line(o, p)}</div>`).join('')}</div>
    <p class="small"><b>Captain:</b> ${esc(o.cap.el.web_name)} · <b>Vice:</b> ${esc(o.vc.el.web_name)} · <b>Projected:</b> ${E.f1(o.total)} pts (incl. captain)</p>
    <p class="small muted"><b>Bench order:</b> ${o.bench.map((b, i) => `${i ? i + '. ' : 'GK '}${esc(b.el.web_name)}`).join(' · ')}</p>
    <p class="small muted">${note}</p></div>`;
  return `<section class="panel" id="lineups">
    <div class="panel-head"><h2>⚽ Two line-ups for GW${gw}</h2><span class="muted">From your 15 · projected points next to each name · ⚠ = injury/news flag</span></div>
    <div class="plans">${card(A, 'Line-up A · Max points', 'good', 'Highest projected score for the next gameweek. Pick this if your starters are confirmed fit.')}${card(B, 'Line-up B · Safe & nailed', 'info', 'Favours players who play the most minutes and have no fitness doubts. Pick this if team news is unclear before the deadline.')}</div>
    <p class="small muted">Check team news about an hour before the deadline; a flagged starter should drop to the bench.</p>
  </section>`;
}

// ---- v0.4: Find a replacement for any player in the squad --------------------------------
const RK = 'fplscout.replace';
function replacer(S) {
  const { m, ctx } = S;
  const saved = JSON.parse(localStorage.getItem(RK) || '{}');
  const outEl = ctx.players.find((p) => p.id === saved.out) || ctx.players.find((p) => /calafiori/i.test(p.web_name)) || ctx.players[0];
  const hz = saved.hz === 'h' ? S.h : 1;
  const pos = outEl.element_type;
  const outProj = E.projection(m, outEl, hz).total;
  const ok = [], stretch = [];
  for (const c of E.candidates(m, pos, hz)) {
    if (ctx.ids.has(c.el.id)) continue;
    const chk = E.swapCheck(ctx, outEl, c.el);
    const row = { el: c.el, proj: c.proj, gain: c.proj.total - outProj, chk };
    if (chk.ok) { if (ok.length < 6) ok.push(row); }
    else if (stretch.length < 3 && ((chk.reason === 'budget' && chk.short <= 10) || chk.reason === 'club') && row.gain > (ok[0]?.gain ?? -99)) stretch.push(row);
    if (ok.length >= 6 && stretch.length >= 3) break;
  }
  const why = (el) => {
    const r = E.rates(m, el), out = [];
    const f = E.avgFdr(m, el.team, hz);
    if (f != null) out.push(f <= 2.6 ? `easy fixtures (${E.f1(f)})` : f >= 3.4 ? `tough fixtures (${E.f1(f)})` : `average fixtures (${E.f1(f)})`);
    if (pos <= 2) out.push(`~${Math.round(r.csProb * 100)}% clean-sheet chance`);
    if (pos >= 2 && r.xGI >= 0.2) out.push(`${r.xGI.toFixed(2)} xGI/90`);
    if (pos === 2 && r.dcProb >= 0.4) out.push('earns defensive-contribution points');
    out.push(`${Math.round(r.minShare * 100)}% of minutes`);
    out.push(`form ${el.form}`);
    if (+el.selected_by_percent < 10) out.push(`differential (${el.selected_by_percent}%)`);
    return out;
  };
  const row = (x, i, dim) => `<div class="rep ${dim ? 'dim' : ''}">
    <div class="rep-top"><span class="rk">${dim ? '·' : i + 1}</span>${badge(m.teams.get(x.el.team), 20)} <b>${esc(x.el.web_name)}</b>
      <small>${esc(m.teams.get(x.el.team).short_name)} · £${E.money(x.el.now_cost)}m · ${x.el.selected_by_percent}%</small>
      <span class="gain ${x.gain > 0 ? '' : 'neg'}">${x.gain > 0 ? '+' : ''}${E.f1(x.gain)}</span></div>
    <div class="rep-mid"><span class="muted small">Next GW <b>${E.f1(x.proj.perGW[0]?.pts ?? 0)}</b>${hz > 1 ? ` · ${hz} GWs <b>${E.f1(x.proj.total)}</b>` : ''} xPts</span>${U.fixtureChips(m, x.el.team, Math.max(hz, 3))}</div>
    <div class="small muted">${x.el.news ? `<span class="warnt">⚠ ${esc(x.el.news)}</span> · ` : ''}${esc(why(x.el).join(' · '))}</div>
    ${dim ? `<div class="small warnt">${x.chk.reason === 'club' ? `Would be a 4th player from ${esc(m.teams.get(x.el.team).short_name)}` : `£${E.money(x.chk.short)}m over budget`}</div>` : x.chk.bankAfter != null ? `<div class="small muted">Bank after: £${E.money(x.chk.bankAfter)}m</div>` : ''}
  </div>`;
  const opts = [...ctx.players].sort((a, b) => a.element_type - b.element_type || a.web_name.localeCompare(b.web_name))
    .map((p) => `<option value="${p.id}" ${p.id === outEl.id ? 'selected' : ''}>${POSN[p.element_type]} · ${esc(p.web_name)} (£${E.money(p.now_cost)}m)</option>`).join('');
  const outR = E.rates(m, outEl);
  return `<section class="panel" id="replacer">
    <div class="panel-head"><h2>🔁 Find a replacement</h2><span class="muted">Fits your bank (£${E.money(ctx.bank)}m) and the 3-per-club rule</span></div>
    <div class="rep-ctl">
      <label>Replace <select id="repOut">${opts}</select></label>
      <div class="seg"><button data-hz="1" class="${hz === 1 ? 'on' : ''}">Next GW</button><button data-hz="h" class="${hz > 1 ? 'on' : ''}">Next ${S.h} GWs</button></div>
    </div>
    <p class="small muted">${esc(outEl.web_name)}: ${E.f1(outProj)} xPts ${hz > 1 ? `over ${hz} GWs` : 'next GW'} · form ${outEl.form} · ${Math.round(outR.minShare * 100)}% of minutes${outEl.news ? ` · ⚠ ${esc(outEl.news)}` : ''}</p>
    ${ok.length ? ok.map((x, i) => row(x, i, false)).join('') : '<p class="muted">No affordable replacement found.</p>'}
    ${stretch.length ? `<p class="small muted" style="margin-top:12px">Better, but not possible without another change:</p>${stretch.map((x) => row(x, 0, true)).join('')}` : ''}
    ${ok[0] && ok[0].gain <= 0 ? `<div class="banner info">Nobody affordable projects better than ${esc(outEl.web_name)} here — keeping him is fine.</div>` : ''}
  </section>`;
}
function wireReplacer(S, view) {
  const save = (patch) => { const cur = JSON.parse(localStorage.getItem(RK) || '{}'); localStorage.setItem(RK, JSON.stringify({ ...cur, ...patch })); renderInsights(S, view); view.querySelector('#replacer')?.scrollIntoView({ block: 'start' }); };
  view.querySelector('#repOut')?.addEventListener('change', (e) => save({ out: +e.target.value }));
  view.querySelectorAll('#replacer [data-hz]').forEach((b) => b.addEventListener('click', () => save({ hz: b.dataset.hz })));
}

export function renderInsights(S, view) {
  S_h = S.h;
  const { m, ctx } = S;
  const L = lookback(S);
  const F = findings(S, L);
  const P = plans(S, L);
  const n = L.gws.length;
  const cls = (v) => (v >= 10 ? 'haul' : v >= 6 ? 'ret' : v >= 3 ? 'ok' : v > 0 ? 'low' : 'zero');

  view.innerHTML = `
    ${S.squad.unresolved?.length ? `<div class="banner warn">Could not find ${S.squad.unresolved.map(esc).join(', ')} in today's FPL data. Use <b>Edit squad</b> to pick them.</div>` : ''}
    ${lineups(S)}
    ${replacer(S)}
    <section class="panel">
      <div class="panel-head"><h2>What went wrong</h2><span class="muted">Last ${n} finished GW${n > 1 ? 's' : ''} · ${L.gws.length ? `GW${L.gws[0]}–GW${L.gws[L.gws.length - 1]}` : ''}</span></div>
      <div class="findings">${F.map((f) => `<div class="finding tone-${f.tone}"><b>${esc(f.title)}</b><p>${esc(f.text)}</p></div>`).join('')}</div>
    </section>

    <section class="panel">
      <div class="panel-head"><h2>Your squad’s ceiling vs the average</h2><span class="muted">Best possible XI from your 15 each week, perfect captain doubled</span></div>
      <div class="table-wrap"><table class="grid">
        <thead><tr><th>GW</th><th>Best XI + C</th><th>Average</th><th>Top score</th><th>Best captain</th></tr></thead>
        <tbody>${L.weeks.map((w) => `<tr><td>GW${w.g}</td><td class="c ${w.hx && w.avg != null ? (w.hx.total >= w.avg ? 'ret' : 'zero') : ''}"><b>${w.hx ? w.hx.total : '–'}</b></td><td class="c">${w.avg ?? '–'}</td><td class="c">${w.top ?? '–'}</td><td>${w.hx ? `${esc(w.hx.cap.el.web_name)} (${w.hx.cap.pts})` : '–'}</td></tr>`).join('')}</tbody>
      </table></div>
      <p class="small muted">If the green numbers only just beat the average, your real score (with a normal bench and captain call) probably did not.</p>
      <div id="realBox">${ctx.squad.teamId ? '<p class="muted small">Loading your real FPL history…</p>' : '<p class="small muted">Add your <b>FPL team ID</b> in <b>Edit squad</b> to also see your real points, bench points left out, captain points and hits taken.</p>'}</div>
    </section>

    <section class="panel">
      <div class="panel-head"><h2>Who scored, who didn’t</h2><span class="muted">Your 15 over the last ${n} GWs</span></div>
      <div class="table-wrap"><table class="grid">
        <thead><tr><th>Player</th>${L.gws.map((g) => `<th>GW${g}</th>`).join('')}<th>Total</th><th>Mins</th></tr></thead>
        <tbody>${L.per.map((p) => `<tr><td><span class="pos-tag sm pos${p.el.element_type}">${POSN[p.el.element_type]}</span>${esc(p.el.web_name)}</td>${p.pts.map((v) => `<td class="c ${cls(v)}">${v}</td>`).join('')}<td class="tot">${p.total}</td><td class="c">${p.mins}</td></tr>`).join('')}</tbody>
      </table></div>
    </section>

    <section class="panel">
      <div class="panel-head"><h2>Who you could have had</h2><span class="muted">Top scorers over the same GWs you could afford instead of your weakest player in each position</span></div>
      <div class="missed">${L.missed.map((x) => `<div class="missed-col"><h3 class="pos-heading pos${x.pos}">${E.POS_LONG[x.pos]}</h3>
        <p class="small muted">Instead of <b>${esc(x.weakest.el.web_name)}</b> (${x.weakest.total} pts)</p>
        ${x.pool.map((c) => `<div class="alt"><span>${badge(m.teams.get(c.el.team), 18)} <b>${esc(c.el.web_name)}</b> <small>£${E.money(c.el.now_cost)}m · ${c.el.selected_by_percent}%</small></span><span class="gain ${c.total > x.weakest.total ? '' : 'neg'}">${c.total} pts</span></div>`).join('') || '<p class="small muted">Nobody affordable did better.</p>'}
      </div>`).join('')}</div>
    </section>

    <section class="panel">
      <div class="panel-head"><h2>Two ways to use your free transfer</h2><span class="muted">Projected over the next ${S.h} GW${S.h > 1 ? 's' : ''} · fits your bank and the 3-per-club rule</span></div>
      <div class="plans">${P.steady ? moveCard(m, P.steady) : ''}${P.bold ? moveCard(m, P.bold) : '<div class="plan"><div class="plan-tag">Plan B · Bold differential</div><p class="muted">No affordable low-ownership attacker beats your current ones right now.</p></div>'}</div>
      ${P.roll ? `<div class="banner info">Neither move gains much (best is +${E.f1(P.best?.gain ?? 0)} xPts). Rolling the free transfer to have <b>2 next week</b> is a fair third option.</div>` : ''}
      <p class="small muted">These are model projections from xG, xA, minutes, form and fixtures — not guarantees. Check team news before the deadline.</p>
    </section>`;

  wireReplacer(S, view);
  if (ctx.squad.teamId) realHistory(S, L).catch(() => { const b = view.querySelector('#realBox'); if (b) b.innerHTML = '<p class="small muted">Could not load your FPL team history.</p>'; });
}

// With a team ID: real score vs average, bench points, captain return and hits per GW.
async function realHistory(S, L) {
  const id = S.squad.teamId;
  const hist = await fpl(`entry/${id}/history`);
  const rows = await Promise.all(L.gws.map(async (g) => {
    const row = hist.current.find((r) => r.event === g);
    let cap = null;
    try {
      const pk = await fpl(`entry/${id}/event/${g}/picks`);
      const c = pk.picks.find((p) => p.is_captain);
      if (c) cap = { name: S.m.els.get(c.element)?.web_name || '?', pts: ptsOf(S, g, c.element) * c.multiplier };
    } catch {}
    const ev = S.m.events.find((e) => e.id === g);
    return { g, row, cap, avg: ev?.average_entry_score };
  }));
  const bench = rows.reduce((s, r) => s + (r.row?.points_on_bench || 0), 0);
  const hits = rows.reduce((s, r) => s + (r.row?.event_transfers_cost || 0), 0);
  const box = document.querySelector('#realBox');
  if (!box) return;
  box.innerHTML = `<h3 class="section-title">Your real gameweeks</h3>
    <div class="kpis compact"><div class="kpi"><span>Bench points left out</span><b>${bench}</b></div><div class="kpi"><span>Points spent on hits</span><b>−${hits}</b></div></div>
    <div class="table-wrap"><table class="grid"><thead><tr><th>GW</th><th>You</th><th>Average</th><th>Bench</th><th>Captain</th><th>Hit</th></tr></thead>
    <tbody>${rows.map((r) => `<tr><td>GW${r.g}</td><td class="c ${r.row && r.avg != null ? (r.row.points >= r.avg ? 'ret' : 'zero') : ''}"><b>${r.row?.points ?? '–'}</b></td><td class="c">${r.avg ?? '–'}</td><td class="c">${r.row?.points_on_bench ?? '–'}</td><td>${r.cap ? `${esc(r.cap.name)} (${r.cap.pts})` : '–'}</td><td class="c">${r.row?.event_transfers_cost ? '−' + r.row.event_transfers_cost : ''}</td></tr>`).join('')}</tbody></table></div>`;
}
