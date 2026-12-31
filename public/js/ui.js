// Shared rendering helpers: badges, fixture chips, player cards, transfer rows.
import { POS, f1, money, upcoming } from './engine.js?v=0.4.1';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const badge = (team, size = 20) =>
  `<img class="badge" src="https://resources.premierleague.com/premierleague25/badges-alt/${team.code}.svg" width="${size}" height="${size}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">`;

export const photoUrl = (el) =>
  `https://resources.premierleague.com/premierleague25/photos/players/110x140/${String(el.photo).replace(/\.(jpg|png)$/, '')}.png`;

export const loading = (msg) => `<div class="state"><div class="spinner"></div><p>${esc(msg)}</p></div>`;
export const errorBox = (e) => `<div class="state error"><h2>Something went wrong</h2><p>${esc(e.message || e)}</p><button class="btn" onclick="location.reload()">Retry</button></div>`;

export const toneChip = (tone, text) => `<span class="chip tone-${tone}">${esc(text)}</span>`;

export function fixtureChips(m, teamId, n) {
  return upcoming(m, teamId, n)
    .map(({ gw, fx }) => {
      if (!fx.length) return `<span class="fx blank" title="GW${gw}: no fixture">GW${gw} —</span>`;
      return fx
        .map((x) => {
          const opp = m.teams.get(x.opp);
          return `<span class="fx fdr${x.fdr}" title="GW${gw}: ${esc(opp.name)} ${x.home ? '(home)' : '(away)'} · difficulty ${x.fdr}">${esc(opp.short_name)}<small>${x.home ? 'H' : 'A'}</small></span>`;
        })
        .join('');
    })
    .join('');
}

export function gwBars(live, el) {
  const gws = [...live.keys()].sort((a, b) => a - b);
  if (!gws.length) return '';
  const vals = gws.map((g) => live.get(g).get(el.id)?.total_points ?? null);
  const max = Math.max(10, ...vals.map((v) => v || 0));
  return `<div class="gwbars" aria-label="Points in recent gameweeks">${gws
    .map((g, i) => {
      const v = vals[i];
      const mins = live.get(g).get(el.id)?.minutes ?? 0;
      const hgt = v == null ? 0 : Math.max(4, (Math.max(v, 0) / max) * 100);
      const cls = v == null || (mins === 0 && !v) ? 'dnp' : v >= 10 ? 'haul' : v >= 6 ? 'ret' : v <= 1 ? 'low' : '';
      return `<div class="gwbar ${cls}" title="GW${g}: ${v ?? '–'} pts, ${mins} mins"><span class="v">${v ?? '–'}</span><span class="b" style="height:${hgt}%"></span><span class="g">${g}</span></div>`;
    })
    .join('')}</div>`;
}

function statGrid(el, r) {
  const pct = (v) => Math.round(v * 100) + '%';
  const base = [
    ['Total pts', el.total_points],
    ['Form', el.form],
    ['Pts/match', el.points_per_game],
  ];
  const extra = {
    1: [['Clean sheets', el.clean_sheets], ['Saves/90', (+el.saves_per_90).toFixed(1)], ['xGC/90', r.xGC.toFixed(2)]],
    2: [['Clean sheets', el.clean_sheets], ['xGI/90', r.xGI.toFixed(2)], ['DefCon/90', r.dc90.toFixed(1)]],
    3: [['G + A', `${el.goals_scored}+${el.assists}`], ['xGI/90', r.xGI.toFixed(2)], ['Minutes', pct(r.minShare)]],
    4: [['Goals', el.goals_scored], ['xG/90', r.xG.toFixed(2)], ['Minutes', pct(r.minShare)]],
  }[el.element_type];
  return `<dl class="stats">${[...base, ...extra].map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`;
}

export function priceDelta(el) {
  const d = el.cost_change_start;
  if (!d) return '';
  return `<span class="delta ${d > 0 ? 'up' : 'down'}" title="Change since season start">${d > 0 ? '▲' : '▼'}${money(Math.abs(d))}</span>`;
}

// Full player card (squad + shortlist).
export function playerCard(m, a, { live, h, footer = '', tag = '' }) {
  const { el, team, r, proj } = a;
  const notes = a.notes.slice(0, 5);
  return `<article class="pcard pos${el.element_type}">
    <div class="pc-top">
      <div class="pc-photo">
        <img src="${photoUrl(el)}" alt="" loading="lazy" onerror="this.remove()">
        <span class="pc-badge">${badge(team, 26)}</span>
      </div>
      <div class="pc-id">
        <div class="pc-pos"><span class="pos-tag">${POS[el.element_type]}</span>${esc(team.name)}${tag}</div>
        <h3>${esc(el.web_name)}</h3>
        <div class="pc-sub">£${money(el.now_cost)}m ${priceDelta(el)} · ${esc(el.selected_by_percent)}% owned</div>
        ${toneChip(a.tone, a.verdict)}
      </div>
      <div class="pc-proj" title="Projected FPL points over the next ${h} gameweek(s)">
        <div class="big">${f1(proj.total)}</div>
        <div class="lbl">xPts · ${h} GW${h > 1 ? 's' : ''}</div>
        <div class="meter" aria-label="Scout rating ${f1(a.rating)} out of 10"><span style="width:${a.rating * 10}%"></span></div>
        <div class="lbl">rating ${f1(a.rating)}/10</div>
      </div>
    </div>
    <div class="pc-fix">${fixtureChips(m, el.team, Math.max(h, 5))}</div>
    ${statGrid(el, r)}
    <div class="pc-section-title">Gameweek points</div>
    ${gwBars(live, el)}
    ${notes.length ? `<ul class="notes">${notes.map((n) => `<li class="tone-${n.tone}">${esc(n.text)}</li>`).join('')}</ul>` : ''}
    ${footer}
  </article>`;
}

export function moveRow(m, mv, h) {
  const tIn = m.teams.get(mv.in.team), tOut = m.teams.get(mv.out.team);
  return `<div class="move">
    <div class="mv-side out"><span class="mv-lbl">OUT</span>${badge(tOut, 22)}<div><b>${esc(mv.out.web_name)}</b><small>${tOut.short_name} · £${money(mv.out.now_cost)}m</small></div></div>
    <div class="mv-arrow">→</div>
    <div class="mv-side in"><span class="mv-lbl">IN</span>${badge(tIn, 22)}<div><b>${esc(mv.in.web_name)}</b><small>${tIn.short_name} · £${money(mv.in.now_cost)}m</small></div></div>
    <div class="mv-gain ${mv.gain > 0 ? 'pos' : 'neg'}">${mv.gain > 0 ? '+' : ''}${f1(mv.gain)}<small>xPts / ${h} GW${h > 1 ? 's' : ''}</small></div>
    <div class="mv-bank">£${money(mv.bankAfter)}m<small>bank after</small></div>
  </div>`;
}
