// Long AI-only runs that record how each tribe's economy develops, for charts and a timelapse.
//   node tools/econ-sim.js size=tiny players=4 turns=300 seed=a economy=jobs out=/tmp/run.json
// Writes one JSON file: the map's terrain, a per-turn series for every tribe, sampled map frames
// (who owns each tile, where the cities are and how big), and the main events.
import { writeFileSync } from 'node:fs';
import { Game } from '../src/game.js';
import { runAI } from '../src/ai.js';
import { TERRAIN, GOOD_KEYS } from '../src/data.js';

const args = Object.fromEntries(process.argv.slice(2).map(a => a.split('=')));
const size = args.size || 'tiny', turns = +(args.turns || 300), economy = args.economy || 'jobs';
const seed = args.seed || 'econ', frameEvery = +(args.frame || 5);
const t0 = Date.now();
const g = Game.create({ economy, size, players: +(args.players || 4), humans: 0, seed, mapType: args.type || 'continents', turnLimit: turns, ...(args.settlerMin ? { aiSettlerMin: +args.settlerMin } : {}) });
// gold gifts between realms, for the treasury report (cumulative per player)
const gifts = {}; { const gg = g.giveGold.bind(g); g.giveGold = (a, b, n) => { const r = gg(a, b, n); if (r.ok) { (gifts[a] ||= { in: 0, out: 0 }).out += r.amount; (gifts[b] ||= { in: 0, out: 0 }).in += r.amount; } return r; }; }
const jobs = economy === 'jobs';
const terr = Object.keys(TERRAIN);
const out = {
  seed, size, economy, turns, W: g.W, H: g.H, wrap: !!g.wrap,
  terrain: g.tiles.map(t => terr.indexOf(t.t)),
  terrainKeys: terr, terrainColors: terr.map(k => TERRAIN[k].color),
  players: g.players.map(p => ({ id: p.id, name: p.name, color: p.color, home: p.home, temper: p.temper?.key })),
  series: [], frames: [], events: [],
};
const ev = (type, text) => out.events.push({ turn: g.turn, type, text });
g.listeners.push((t, d) => {
  if (t === 'capture') ev('capture', `${g.players[d.pid]?.name} took ${d.c?.name} from ${g.players[d.old]?.name ?? 'rebels'}`);
  if (t === 'diplo' && d.type === 'war') ev('war', `${g.players[d.a]?.name || d.a} and ${g.players[d.b]?.name || d.b} went to war`);
  if (t === 'diplo' && d.type === 'peace') ev('peace', `${g.players[d.a]?.name || d.a} and ${g.players[d.b]?.name || d.b} made peace`);
  if (t === 'revolt') ev('revolt', `${d.city?.name} revolted against ${g.players[d.old]?.name}`);
  if (t === 'eliminated') ev('eliminated', `${d?.name} was eliminated`);
  if (t === 'razed') ev('razed', `${d?.name || 'A city'} was razed`);
  if (t === 'log' && /starved/.test(d.msg)) ev('starve', d.msg);
  if (t === 'log' && /agrees to hand|refuses .*demands/.test(d.msg)) ev('extort', d.msg);
});

function sampleTurn() {
  const row = { turn: g.turn, p: [] };
  for (const p of g.players) {
    const cs = g.cities.filter(c => c.owner === p.id);
    if (!cs.length && !p.alive) { row.p.push(null); continue; }
    const prod = p.lastProd || {}, made = p.lastMade || {};
    const goods = GOOD_KEYS.filter(k => k !== 'food').reduce((a, k) => a + (prod[k] || 0) + (made[k] || 0), 0);
    let food = 0, eat = 0, laborers = 0, specialists = 0, worked = 0, hungry = 0, stored = 0;
    let cW = 0, cG = 0, lW = 0, lG = 0, restless = 0, rioting = 0; // basket fill weighted by want
    for (const c of cs) {
      const B = c.basket;
      if (B) for (const [k, w] of Object.entries(B.want)) {
        const tier = ['spice', 'finery'].includes(k) ? 'l' : 'c';
        if (tier === 'c') { cW += w; cG += B.got[k] || 0; } else { lW += w; lG += B.got[k] || 0; }
      }
      if (g.rioting(c)) rioting++; else if (g.unrest(c).net > 0) restless++;
    }
    for (const c of cs) {
      if (jobs) {
        food += g.cityFood(c); eat += g.foodUse(c);
        const j = g.jobs(c);
        worked += j.tiles.length;
        specialists += Object.values(j.staff).reduce((a, n) => a + n, 0);
        laborers += g.laborers(c);
        stored += c.food || 0;
      }
      if (c.hunger > 0.3) hungry++;
    }
    const st = g.stock(p.id);
    row.p.push({
      cities: cs.length,
      citizens: cs.reduce((a, c) => a + c.level, 0),
      maxLv: Math.max(0, ...cs.map(c => c.level)),
      food, eat, stored, foodStock: st.food || 0,
      goods, lost: p.lastOverflow || 0,
      stock: GOOD_KEYS.reduce((a, k) => a + (st[k] || 0), 0),
      gold: Math.round(p.gold), income: g.income(p.id), upkeep: g.upkeep(p.id), giftsIn: gifts[p.id]?.in || 0, giftsOut: gifts[p.id]?.out || 0,
      gov: g.govOf && g.jobsOn() ? g.govOf(p.id) : null, govChanges: p.govChanges || 0, classes: g.classMood && g.jobsOn() ? Object.fromEntries(Object.entries(g.classMood(p.id)).map(([k, v]) => [k, [Math.round(v.n), +v.mood.toFixed(2)]])) : null,
      buildings: cs.reduce((a, c) => a + c.buildings.length, 0), idle: cs.reduce((a, c) => a + Object.keys(c.idleB || {}).length, 0), ruined: cs.reduce((a, c) => a + Object.keys(c.ruinB || {}).length, 0),
      know: +g.knowledgeRate(p.id).total.toFixed(1), techs: p.techs.length,
      labor: Math.round(cs.reduce((a, c) => a + g.laborRate(c), 0)),
      laborers, specialists, worked, hungry, restless, rioting,
      comfort: cW ? +(cG / cW).toFixed(2) : null, luxury: lW ? +(lG / lW).toFixed(2) : null,
      made: Object.fromEntries(Object.entries(made).filter(([, n]) => n)),
      units: g.units.filter(u => u.owner === p.id).length,
      wars: g.players.filter(q => q.id !== p.id && q.alive && g.hasMet(p.id, q.id) && g.relation(p.id, q.id).state === 'war').length,
      vassal: g.isVassal(p.id) ? 1 : 0,
      armyFood: g.armyFood(p.id), armyHunger: p.armyHunger || 0, deserted: p.deserted || 0,
      tileUse: p.lastTileUse || {}, ...fedCounts(cs),
      unrest: cs.length ? +(cs.reduce((a, c) => a + (c.unrest || 0), 0) / cs.length).toFixed(2) : 0,
      lossUnrest: cs.reduce((a, c) => a + g.unrest(c).pressure.filter(x => /^Lost |sent elsewhere/.test(x[0])).reduce((s, x) => s + x[1], 0), 0),
      sprawlFree: g.sprawlFree?.(p.id) ?? 4, foodSold: p.lastFoodSold || 0, foodSpoiled: p.lastFoodSpoiled || 0,
      short: g.shortGoods?.(p.id) || [], paying: (g.levies || []).filter(l => l.from === p.id).length, receiving: (g.levies || []).filter(l => l.to === p.id).length,
    });
  }
  row.trade = (g.routes || []).reduce((a, r) => a + Object.values(r.last?.ab || {}).reduce((x, y) => x + y, 0) + Object.values(r.last?.ba || {}).reduce((x, y) => x + y, 0), 0);
  row.routes = (g.routes || []).length;
  out.series.push(row);
}
// tile buildings with an input: how many are worked, and how many were fed in full or with a substitute
function fedCounts(cs) {
  const r = { bigfarms: 0, mines: 0, fedFull: 0, fedSub: 0, workedInput: 0 };
  for (const t of g.tiles) if (t.owner >= 0 && cs.some(c => c.owner === t.owner) && t.imp === 'bigfarm') r.bigfarms++;
  if (!jobs) return r;
  for (const c of cs) for (const t of g.jobs(c).tiles) {
    const tl = g.tiles[t];
    if (tl.imp === 'mine') r.mines++;
    if (tl.imp !== 'mine' && tl.imp !== 'bigfarm') continue;
    r.workedInput++;
    if (tl.fedTurn >= g.turn - 1 && tl.fed === 'full') r.fedFull++;
    if (tl.fedTurn >= g.turn - 1 && tl.fed === 'sub') r.fedSub++;
  }
  return r;
}
function frame() {
  out.frames.push({
    turn: g.turn,
    own: g.tiles.map(t => t.owner >= 0 ? String.fromCharCode(97 + t.owner) : '.').join(''), // owner id = char code - 97
    cities: g.cities.map(c => [c.idx, c.owner, c.level]),
  });
}

let last = -1, steps = 0;
while (!g.winner && steps < 20000) {
  if (g.turn !== last) {
    last = g.turn;
    sampleTurn();
    if (g.turn % frameEvery === 1 || g.turn === 1) frame();
  }
  runAI(g, g.current); g.endTurn(); steps++;
}
sampleTurn(); frame();
out.players = g.players.map(p => ({ id: p.id, name: p.name, color: p.color, home: p.home, temper: p.temper?.key, alive: !!p.alive }));
out.end = { turn: g.turn, winner: g.winner ? { pid: g.winner.pid, how: g.winner.how } : null, ms: Date.now() - t0 };
writeFileSync(args.out || `/tmp/econ-${size}-${economy}-${seed}.json`, JSON.stringify(out));
console.log(`${size} ${economy} ${seed}: ended turn ${g.turn}, winner ${g.winner ? g.players[g.winner.pid].name + ' by ' + g.winner.how : 'none'}, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
