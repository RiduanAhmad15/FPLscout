# FPLscout

A personal Fantasy Premier League scout. It reads live data from the public FPL API and tells you
how your 15 are doing, who to sell, who to buy, and who to captain.

## Run it

Requires Node.js 18 or newer. Running locally needs no `npm install`; the only dependency is
`wrangler`, used for deploying.

```
npm start
```

Then open http://localhost:5173.

## Deploy to Cloudflare Workers

Live at https://fplscout.listedin.org (also https://fplscout.ridbuildvalue.workers.dev).

`src/worker.js` is the Workers version of `server.js`: it serves `public/`, proxies the FPL API with
edge caching, and keeps your squad in the `SQUAD` KV namespace (see `wrangler.jsonc`).

```
npm install
npx wrangler deploy
```

Saving the squad on the live site requires an edit key, so strangers can't change your team. Set or
change it with:

```
npx wrangler secret put EDIT_KEY
```

Enter the same key in **Edit squad** on the site; your browser remembers it on that device. Until the
first save, the live site uses `data/squad.json` from the repo.

## Tabs

| Tab | What it shows |
| --- | --- |
| **Matchweek** | The latest gameweek: average/highest score, most captained, player of the week, every fixture with scores and goal scorers, your players highlighted with their points, and a grid of your players' scores over the last 6 GWs. Use ‹ › to browse other gameweeks. |
| **My Squad** | Your players and their values (price, change since the start of the season, points, form, next fixtures, projected points), a Keep / Monitor / Sell verdict and the best affordable replacement for each. Below that, a card for every player with stats, a gameweek points chart and scout notes. |
| **Scout** | The 5 best single transfers for your squad, then a shortlist of the top 3 goalkeepers, defenders, midfielders and forwards. Each card says which of your players he would replace and how many projected points you'd gain. |
| **Captain** | Captain, vice-captain and a differential pick for the next gameweek, the suggested starting XI on a pitch, bench order, and a captaincy ranking of all 15. |
| **Insights** | Starts with **Two line-ups for the next GW** (v0.4.1: A · Max points and B · Safe & nailed, each with formation, captain, vice and bench order), then **Find a replacement** (v0.4): pick any squad player and see the best affordable swaps for the next GW or your planning window, with xPts, fixtures, clean-sheet chance, minutes, form and ownership. Then looks back over the last finished GWs: what went wrong (players giving nothing, flags, price drops, bench money, expensive forwards, tough fixtures), your squad's best possible XI each week vs the average, every player's points, who you could have afforded instead, and two ways to use your free transfer — **Plan A · Steady** (fix a weak spot with a widely owned player) and **Plan B · Bold** (a differential under 10% owned). With an FPL team ID it also shows your real scores, bench points, captain points and hits. |

"Plan over" in the header changes how many gameweeks the projections cover (1, 3, 5 or 8).

## After you make a transfer

Click **Edit squad**, change the player(s), set money in the bank, and save. The squad is stored in
`data/squad.json`.

Optional: enter your **FPL team ID** (the number in your team's URL on the FPL site) and click
**Import from FPL** to load your 15 and bank automatically. FPL only makes transfers public after the
deadline passes, so a transfer you've just made for the next gameweek shows up once that deadline is past.
With a team ID saved, the Matchweek tab also shows your real score and ranks.

## FPL rules the scout follows

- Squad of 15: 2 GK, 5 DEF, 5 MID, 3 FWD, £100m budget.
- Max 3 players from one club. Suggestions that would break this are never offered.
- A suggested replacement must cost no more than the outgoing player's price plus your bank.
- Each transfer beyond your free ones costs −4 points. The Scout tab notes this before you take a hit.

## How projections work

For each player FPLscout estimates points per match from:

- underlying numbers: xG and xA per 90, clean-sheet chance from expected goals conceded, defensive
  contributions (10 for defenders, 12 for midfielders and forwards = 2 pts), saves, bonus
- recent form and points per match
- share of available minutes (rotation risk)
- fixture difficulty and home or away, summed over the real fixtures in each gameweek, so blank and
  double gameweeks are counted correctly
- injury and suspension status and chance of playing

These are model estimates, not guarantees. Selling prices use current prices; FPL keeps half of any rise
since you bought a player, so your real selling price can be slightly lower.

## Project layout

```
server.js          Local Node server: serves the app, proxies and caches the FPL API, saves your squad
src/worker.js      Cloudflare Worker version of server.js (KV storage, edit key)
src/shared.js      Code shared by both: allowed FPL endpoints, squad validation
wrangler.jsonc     Cloudflare config
data/squad.json    Your 15 player ids, bank and optional FPL team ID (also the live site's default)
public/index.html  App shell
public/css/        Styles
public/js/api.js   Calls to the local server
public/js/engine.js Projection model, verdicts, transfers, captaincy, best XI
public/js/ui.js    Cards, fixture chips, charts
public/js/app.js   Tabs and squad editor
```

FPL player ids change every season. When a new season starts, re-pick your squad with **Edit squad**.
