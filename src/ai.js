// Computer opponents. Greedy heuristics, fast enough for 8 tribes on huge maps.
import { UNITS, TECHS, IMPROVEMENTS, BUILDINGS, WONDERS, KIN_DIST, TERRAIN, SPECIALTY, impYield, INPUT_GOODS, RECIPES, GROUPS, GOOD_DOUBLER, feedsGrowth } from './data.js';
import { SLOTS } from './jobs.js';
import { CLASSES, GOVERNMENTS, GOV_FALL } from './classes.js';
import { UPKEEP_PER_COST } from './buildings.js';
import { REVOLT_AT } from './game.js';
import { SUBSIDIES, GRAND } from './data.js';

const HOME_TECH_BIAS = {
  plains: { agriculture: 4, husbandry: 2, riding: 3 },
  hilltop: { mining: 4, masonry: 3, archery: 1, shieldwall: 1 },
  coastal: { fishing: 4, sailing: 4, navigation: 2 },
  riverside: { agriculture: 4, irrigation: 2, trade: 3, bronze: 2, metalarms: 1 },
  forest: { forestry: 4, archery: 3, roads: 2 },
  desert: { husbandry: 3, riding: 4, irrigation: 3 },
  steppe: { husbandry: 4, riding: 4, chivalry: 2 },
  marsh: { drainage: 3, agriculture: 2, fishing: 2 },
  mountain: { mining: 4, climbing: 4, masonry: 3, shieldwall: 2 },
};

function profile(g, pid) {
  const pl = g.players[pid];
  if (!pl.ai) {
    const r = g.rng;
    pl.ai = { aggression: 0.35 + r() * 0.55, expansion: 0.6 + r() * 0.6 };
  }
  return pl.ai;
}

// Dijkstra distance field to target for a unit's movement rules (ignores units).
export function field(g, target, u, cache) {
  const key = target + ':' + u.type + ':' + u.owner;
  if (cache.has(key)) return cache.get(key);
  const N = g.W * g.H;
  const dist = new Float32Array(N).fill(Infinity);
  dist[target] = 0;
  const heap = [[0, target]];
  const push = (d, i) => {
    heap.push([d, i]); let k = heap.length - 1;
    while (k > 0) { const p = (k - 1) >> 1; if (heap[p][0] <= heap[k][0]) break; [heap[p], heap[k]] = [heap[k], heap[p]]; k = p; }
  };
  const pop = () => {
    const top = heap[0]; const last = heap.pop();
    if (heap.length) {
      heap[0] = last; let k = 0;
      for (;;) {
        const l = 2 * k + 1, r = l + 1; let m = k;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === k) break; [heap[m], heap[k]] = [heap[k], heap[m]]; k = m;
      }
    }
    return top;
  };
  while (heap.length) {
    const [d0, cur] = pop();
    if (d0 > dist[cur]) continue;
    for (const n of g.neighbors(cur)) {
      let c = g.moveCost(u, n, cur); // cost to step n -> cur
      if (c === Infinity) continue;
      if (c >= 99) c = 3;
      const nd = d0 + Math.max(0.5, c);
      if (nd < dist[n]) { dist[n] = nd; push(nd, n); }
    }
  }
  cache.set(key, dist);
  return dist;
}

function enemiesNear(g, pid, i, rad) {
  let n = 0;
  for (const u of g.units) if (u.owner !== pid && g.atWar(pid, u.owner) && g.dist(u.idx, i) <= rad && UNITS[u.type].atk > 0) n++;
  return n;
}

function unitValue(type) { const U = UNITS[type]; return U.cost; }

export function runAI(g, pid) {
  if (g.winner) return;
  const pl = g.players[pid];
  const prof = profile(g, pid);
  const cache = new Map();
  g.rebuildUnitMap();
  diplomacyAct(g, pid);

  const myCities = () => g.cities.filter(c => c.owner === pid);
  const military = () => g.units.filter(u => u.owner === pid && u.type !== 'settler');

  // ---------------- units
  const units = g.units.filter(u => u.owner === pid);
  // settlers last so military clears paths
  units.sort((a, b) => (a.type === 'settler') - (b.type === 'settler'));
  for (const u of units) {
    if (!g.units.includes(u)) continue;
    if (u.type === 'settler') settlerAct(g, u, cache);
    else militaryAct(g, u, cache, prof);
    if (g.winner) return;
  }

  // ---------------- spending
  spend(g, pid, prof);
  projectsAct(g, pid);
}

// ---------------- diplomacy
// War thresholds by temperament: the hostility at which a tribe at peace reaches for the sword.
const WAR_AT = { opportunist: 1.9, vengeful: 2.0, balancer: 2.2, steadfast: 2.4, appeaser: 2.7 };

function diplomacyAct(g, pid) {
  const pl = g.players[pid];
  const T = pl.temper;
  if (!T || !g.cities.some(c => c.owner === pid)) return;
  pl.lastOffer = pl.lastOffer || {};
  const myP = g.power(pid);
  const others = g.contenders().filter(p => p.id !== pid && g.hasMet(pid, p.id));
  const offerOk = (o, type) => (g.turn - (pl.lastOffer[o + type] ?? -99)) >= 5;
  const offer = (o, type, extra) => { pl.lastOffer[o + type] = g.turn; return g.offer(pid, o, type, extra); };
  releaseRestless(g, pid);
  manageSubjects(g, pid);
  // vassals: bide their time, break free when liberty peaks and they can stand alone (with
  // their fellow conspirators). A free-hand subject also wages its own wars.
  const lord = g.overlordOf(pid);
  if (lord != null) {
    const r = g.vassalRel(pid);
    if (r.liberty >= 100 && g.standRatio(pid) >= 0.5) { g.riseAgainst(pid); return; }
    if (!g.terms(pid).free) return;
  }
  // overlords absorb vassals when they can, but not past the size they can govern directly
  // (beyond that, sprawl unrest outweighs direct rule: subjects are the better deal)
  const nMine = () => g.cities.filter(c => c.owner === pid).length;
  for (const v of g.vassalsOf(pid)) if (g.canAnnex(pid, v).ok && nMine() + g.cities.filter(c => c.owner === v).length <= 12) g.annexVassal(pid, v);
  // under attack and outmatched: seek a protector
  const threats = g.warsOf(pid).filter(e => g.power(e) > myP * 2);
  if (lord == null && threats.length && !g.vassalsOf(pid).length && offerOk(-1, 'protect')) {
    const protector = others.filter(o => !g.atWar(pid, o.id) && !g.isVassal(o.id) && g.power(o.id) > Math.max(...threats.map(e => g.power(e))) * 0.9)
      .sort((a, b) => g.hostility(pid, a.id) - g.hostility(pid, b.id))[0];
    if (protector) { pl.lastOffer['-1protect'] = g.turn; g.offer(pid, protector.id, 'protect'); }
  }
  const dom = g.dominance();
  if (T.key === 'appeaser' && dom.leader >= 0 && dom.leader !== pid && dom.d > 0.3 && pl.gold > 120 && !g.atWar(pid, dom.leader) && offerOk(dom.leader, 'gift')) {
    pl.lastOffer[dom.leader + 'gift'] = g.turn;
    g.giveGold(pid, dom.leader, Math.floor(pl.gold * 0.15));
  }
  for (const o of others) {
    const r = g.relation(pid, o.id);
    const h = g.hostility(pid, o.id);
    const theirP = g.power(o.id);
    const wars = g.warsOf(pid).length;
    if (r.state === 'vassal') continue;
    if (r.state === 'war') {
      const age = g.turn - (r.since || 0);
      // a crushing advantage: demand submission rather than grind out a conquest
      if (age >= 5 && myP >= theirP * 2 && !g.isVassal(o.id) && offerOk(o.id, 'vassal')) {
        const res = offer(o.id, 'vassal');
        if (res.accepted) continue;
      }
      const losing = myP < theirP * 0.6;
      const containing = T.joined === o.id;
      const weary = age >= 25;
      if (offerOk(o.id, 'peace') && ((age >= 8 && h < 1.5 && !containing) || (losing && age >= 5) || (wars >= 3 && h < 2) || (weary && h < 2.2))) {
        const res = offer(o.id, 'peace');
        // refused? sweeten it: buy peace with a gift and ask again
        if (res.ok && res.accepted === false && pl.gold > 60) {
          g.giveGold(pid, o.id, Math.min(150, Math.floor(pl.gold * 0.25)));
          g.offer(pid, o.id, 'peace');
        }
      }
      continue;
    }
    if (r.state === 'truce') continue;
    // peace or alliance
    if (r.state === 'alliance') {
      if (h > 2.1) g.breakAlliance(pid, o.id);
      continue;
    }
    // jobs economy: short of a good its cities want, a much stronger tribe demands it from one that has it
    // (anyone else tries trade first; a long shortage or a refused demand stokes hostility: see needW)
    if (g.jobsOn() && wars === 0 && !g.routeBetween(pid, o.id) && (g.turn - (pl.lastOffer[o.id + 'extort'] ?? -99)) >= 15) {
      const k = g.shortGoods(pid).find(k => g.holdsGood(o.id, k));
      if (k && myP >= 1.5 * g.alliancePower(o.id)) { const res = offer(o.id, 'extort', { good: k }); if (res.accepted) continue; }
    }
    const thr = (WAR_AT[T.key] ?? 2.2) - (T.joined === o.id ? 0.6 : 0);
    // 1. hostile and able
    if (h > thr && myP >= theirP * 0.8 && wars < 2) { g.declareWar(pid, o.id); continue; }
    // 2. tempting prey: a much weaker neighbour on our border, weighed by appetite
    const x = g.threats(pid).by[o.id];
    const near = x && x.dmin <= 8;
    const appetite = (T.opportunism ?? 0.8) * 0.5 + (T.bully ?? 0) + ((T.grudges[o.id] || 0) > 20 ? 0.4 : 0);
    if (near && wars === 0 && myP >= theirP * 1.5 && g.rng() < 0.05 * appetite) { g.declareWar(pid, o.id); continue; }
    // 3. idle riches: a large treasury and a standing army look for a use
    if (near && wars === 0 && pl.gold > 250 && myP >= theirP * 1.1 && g.rng() < 0.03 * (0.5 + appetite)) { g.declareWar(pid, o.id); continue; }
    if (offerOk(o.id, 'alliance') && g.aiAccepts(pid, o.id, 'alliance')) offer(o.id, 'alliance');
    // close routes that have carried nothing for a while: they cost upkeep and a route slot
    const rt = g.routeBetween(pid, o.id);
    if (rt && (rt.idle || 0) >= 8) g.closeRoute(pid, o.id);
    // trade routes where they pay; close our land to the trade of tribes we loathe
    if (offerOk(o.id, 'route') && h < 1.8) {
      const gain = g.routeGain(pid, o.id);
      if ((gain.buy > 0 || gain.sell > 1) && g.canOpenRoute(pid, o.id).ok) offer(o.id, 'route');
    }
    g.setTransit(pid, o.id, h > 2.3);
  }
}

// An overlord's handling of its subjects, reviewed every few turns per subject:
//  - strong or restless subjects are kept bound and lightly taxed (bound keeps them small,
//    light tribute keeps them loyal); weak, loyal ones get a free hand and pay the standard rate
//  - a weak subject losing a war to a strong fellow subject is propped up with a subsidy
//  - wars between subjects are stopped by arbitration when the winner will accept it cheaply
// Demands the subject would refuse are never sent.
function manageSubjects(g, pid) {
  const subs = g.vassalsOf(pid);
  if (!subs.length) return;
  const pl = g.players[pid];
  const myP = Math.max(1, g.power(pid));
  const tryTerms = (v, change) => {
    const to = { ...g.terms(v), ...change };
    const pre = g.previewTerms(pid, v, to);
    if (!pre.ok || (pre.tighten && !pre.human && !pre.accept)) return false;
    return g.setTerms(pid, v, change).ok;
  };
  for (const v of subs) {
    const r = g.vassalRel(v), T = g.terms(v);
    if (g.turn - (r.termsTurn ?? -99) < 5) continue;
    r.termsTurn = g.turn;
    const ratio = g.power(v) / myP;
    const strong = ratio > 0.5 || r.liberty > 60;
    // a conspirator is bought back: no tribute, and a subsidy if the treasury allows
    if (r.pact && T.tribute > 0) tryTerms(v, { tribute: 0 });
    else if (r.pact && T.subsidy < 3 && pl.gold > 60 + 30 * T.subsidy) tryTerms(v, { subsidy: T.subsidy + 1 });
    else if (r.liberty > 60 && T.tribute > 1) tryTerms(v, { tribute: T.tribute - 1 });
    else if (strong && T.free && r.liberty < 50) tryTerms(v, { free: false });
    else if (!strong && ratio < 0.3 && !T.free) tryTerms(v, { free: true });
    else if (r.liberty < 30 && ratio < 0.4 && T.tribute < 2) tryTerms(v, { tribute: T.tribute + 1 });
    // subsidise a weak subject holding off a strong fellow subject
    const bully = subs.find(w => w !== v && g.atWar(v, w) && g.power(w) > g.power(v) * 1.5 && g.power(w) / myP > 0.35);
    if (bully != null && !T.subsidy && pl.gold > 80) tryTerms(v, { subsidy: 2 });
    else if (bully == null && !r.pact && r.liberty < 40 && T.subsidy && pl.gold < 60) tryTerms(v, { subsidy: 0 });
  }
  for (let i = 0; i < subs.length; i++) for (let j = i + 1; j < subs.length; j++) {
    const pre = g.previewArbitration(pid, subs[i], subs[j]);
    if (!pre.ok || pre.human) continue;
    const rw = g.vassalRel(pre.winner);
    if (pre.accept && rw.liberty + pre.spike < 70) g.arbitrate(pid, subs[i], subs[j]);
  }
}

// A recent conquest about to revolt is better released as a client than lost to rebels; a
// kindred subject nearby can take it instead. (Long-held cities that boil over still rise as
// rebellions.) At most one a turn.
function releaseRestless(g, pid) {
  for (const c of g.cities) {
    if (c.owner !== pid || c.capital || c.level < 2 || c.capturedFrom == null || (c.held || 0) >= 25) continue;
    if ((c.unrest || 0) < REVOLT_AT - 3 || g.unrest(c).net <= 0) continue;
    const kin = g.grantTargets(c).find(v => g.related(c.culture, g.players[v].culture));
    if (kin != null && g.grantCity(c, kin).ok) return;
    if (g.releaseCity(c).ok) return;
  }
}

function opportunism(g, pid) { return g.players[pid].temper?.opportunism ?? 0.8; }

// Is enemy unit e threatening one of pid's cities? Self-defence ignores diplomacy.
function threatensUs(g, pid, e) {
  if (!g.atWar(pid, e.owner)) return false;
  for (const c of g.cities) if (c.owner === pid && g.dist(c.idx, e.idx) <= 1) return true;
  return false;
}

// Targeting gradient: hostility (from game.hostility) scales the *gain* of an attack,
// so AIs still take easy kills on anyone but grind sieges mostly against the leader.
function targetWeight(g, pid, e, kill) {
  let w = g.hostility(pid, e.owner);
  if (threatensUs(g, pid, e)) w = Math.max(w, 1);
  if (kill) w = Math.max(w, opportunism(g, pid) * 0.85);
  return w;
}

function tryAttack(g, u) {
  const targets = g.attackTargets(u);
  let best = null, bestV = 0;
  for (const t of targets) {
    const d = g.unitAt(t);
    const { dmg, ret } = g.combatPreview(u, d);
    const kill = dmg >= d.hp;
    const die = !kill && ret >= u.hp;
    let gain = dmg + (kill ? 8 + unitValue(d.type) : 0);
    const loss = ret * 1.1 + (die ? 15 + unitValue(u.type) : 0);
    const ec = g.cityAt(t);
    if (ec && ec.owner === d.owner) {
      // siege: wearing down garrisons is worth it if we have friends nearby
      const friends = g.units.filter(x => x.owner === u.owner && x !== u && g.dist(x.idx, t) <= 2).length;
      gain += 3 + dmg * 0.4 + friends * 1.5;
    }
    if (g.stats(u).rng > 1 && ret === 0) gain += 2;
    const v = gain * targetWeight(g, u.owner, d, kill) - loss;
    if (v > bestV) { bestV = v; best = t; }
  }
  if (best !== null) { g.attack(u, best); return true; }
  return false;
}

export function bestStep(g, u, dist, avoidDanger) {
  const reach = g.reachable(u);
  let best = null, bestS = dist[u.idx] === Infinity ? Infinity : dist[u.idx] - 0.01;
  for (const [i] of reach) {
    let s = dist[i];
    if (s === Infinity) continue;
    if (avoidDanger) s += enemiesNear(g, u.owner, i, 1) * 2;
    s -= (TERRAIN[g.tiles[i].t].def - 1) * 0.5;
    if (s < bestS) { bestS = s; best = i; }
  }
  return best;
}

function militaryAct(g, u, cache, prof) {
  const pid = u.owner;
  // 1. attack opportunities from where we stand
  if (tryAttack(g, u)) {
    if (!g.units.includes(u) || u.mvLeft <= 0) return;
  }
  if (u.mvLeft <= 0) return;

  // 2. capture empty adjacent/reachable enemy cities
  const reach = g.reachable(u);
  for (const [i] of reach) {
    const c = g.cityAt(i);
    if (c && c.owner !== pid && !g.has_(u, 'naval')) { g.moveUnit(u, i); tryAttack(g, u); return; }
  }

  // 3. garrison duty
  const here = g.cityAt(u.idx);
  if (here && here.owner === pid) {
    const others = g.units.filter(x => x !== u && x.owner === pid && g.dist(x.idx, here.idx) <= 1).length;
    if (enemiesNear(g, pid, here.idx, 3) > 0 && others < 1) { return; }
    // keeping order: stay if leaving would make the city restless
    const un = g.unrest(here);
    if (un.total > 0 && un.net + 1 > 0) return;
  }
  // threatened own city without defender -> go there
  let target = null;
  for (const c of g.cities) {
    if (c.owner !== pid) continue;
    if (g.dist(c.idx, u.idx) > 5) continue;
    if (enemiesNear(g, pid, c.idx, 3) > 0 && !g.unitAt(c.idx)) { target = c.idx; break; }
  }
  // offensive: nearest known enemy city / unit
  const mil = g.units.filter(x => x.owner === pid && x.type !== 'settler').length;
  const nCities = g.cities.filter(c => c.owner === pid).length;
  const inCoalition = (g.players[pid].temper?.joined ?? -1) >= 0;
  const aggressive = mil >= nCities * (inCoalition ? 1 : 2.2 - prof.aggression * 1.4) || g.turn > 25;
  if (target === null && aggressive) {
    // pick the objective with the best (hostility x ease) / distance
    let bs = 0;
    const pl = g.players[pid];
    for (const c of g.cities) {
      if (c.owner === pid || !pl.explored[c.idx] || !g.atWar(pid, c.owner)) continue;
      const d = g.dist(c.idx, u.idx);
      const gar = g.unitAt(c.idx);
      const ease = !gar ? 2.5 * opportunism(g, pid) : 1.6 / (1 + g.stats(gar).def * gar.hp / g.maxHp(gar) * g.defenseBonus(gar) * 0.4);
      let sc = (gar ? g.hostility(pid, c.owner) : Math.max(g.hostility(pid, c.owner), opportunism(g, pid))) * ease / (d + 4);
      // war aims: cities sitting on goods we lack are worth more
      const yields = g.cityProduction(c);
      let hunger = 0;
      for (const k in yields) hunger += goodHunger(g, pid, k) > 1 ? 1 : 0;
      sc *= 1 + 0.4 * hunger;
      if (sc > bs) { bs = sc; target = c.idx; }
    }
    for (const e of g.units) {
      if (e.owner === pid || g.isHiddenFrom(e, pid) || !g.atWar(pid, e.owner)) continue;
      const d = g.dist(e.idx, u.idx);
      if (d > 4) continue;
      const sc = targetWeight(g, pid, e, e.hp <= 4) * 1.3 / (d + 4);
      if (sc > bs) { bs = sc; target = e.idx; }
    }
  }
  if (target === null) {
    // nearby enemy units within 3 - engage
    for (const e of g.units) {
      if (e.owner !== pid && g.atWar(pid, e.owner) && g.dist(e.idx, u.idx) <= 3 && !g.isHiddenFrom(e, pid) && targetWeight(g, pid, e, false) >= 0.8) { target = e.idx; break; }
    }
  }
  // raiding: stand on an enemy's trade route to seize its shipments
  if (target === null && !g.has_(u, 'naval')) target = raidTarget(g, u);
  if (target === null) target = exploreTarget(g, u);
  if (target === null) return;
  const dist = field(g, target, u, cache);
  const step = bestStep(g, u, dist, false);
  if (step !== null) g.moveUnit(u, step);
  if (g.units.includes(u)) tryAttack(g, u);
}

function raidTarget(g, u) {
  const pid = u.owner;
  let best = null, bd = 7;
  for (const r of g.routes || []) {
    if (!g.atWar(pid, r.a) && !g.atWar(pid, r.b)) continue;
    if (r.a === pid || r.b === pid) continue;
    for (const t of r.path || []) {
      const d = g.dist(t, u.idx);
      if (d >= bd || g.unitAt(t) || g.isWater(t)) continue;
      if (enemiesNear(g, pid, t, 1) > 1) continue;
      bd = d; best = t;
    }
  }
  return best;
}

function exploreTarget(g, u) {
  const pl = g.players[u.owner];
  const seen = new Set([u.idx]);
  const q = [u.idx];
  let n = 0;
  while (q.length && n < 900) {
    const cur = q.shift(); n++;
    if (!pl.explored[cur]) return cur;
    for (const nb of g.neighbors(cur)) {
      if (seen.has(nb)) continue;
      seen.add(nb);
      if (g.moveCost(u, cur, nb) === Infinity && pl.explored[nb]) continue;
      q.push(nb);
    }
  }
  return null;
}

function siteScore(g, pid, i) {
  const chk = g.canFoundAt(pid, i);
  if (!chk.ok) return -Infinity;
  const pl = g.players[pid];
  let s = 0;
  for (const t of g.within(i, 1)) {
    const tl = g.tiles[t];
    if (tl.owner >= 0 && tl.owner !== pid) s -= 1;
    if (TERRAIN[tl.t].water) s += 0.4;
    else if (tl.t !== 'mountain') s += 1;
    if (tl.res) s += 1.3;
    if (tl.res === 'copper' || tl.res === 'tin' || tl.res === 'horses') s += 1.2; // strategic deposits draw settlers
    if (tl.res === 'iron') s += g.has(pid, 'ironworking') ? 1 : 0.4;
    if (tl.res === 'spices' || tl.res === 'sheep') s += 0.8;
    if (tl.river) s += 0.4;
  }
  const spec = g.specialtyAt(i);
  const kd = g.kinDist(pid, spec);
  s += [4, 2.5, 0.5, -1.5][Math.min(3, kd)];
  for (const c of g.cities) if (c.owner !== pid && g.dist(c.idx, i) <= 4) s -= 4;
  if (g.jobsOn()) { // jobs: a city needs land that feeds growth; a site with almost none would never grow
    const food = g.within(i, 2).filter(t => t !== i && (g.tiles[t].owner < 0 || g.tiles[t].owner === pid) && feedsGrowth(g.tiles[t])).length;
    if (food < 2) return -Infinity;
    s += 0.4 * Math.min(food, 8);
  }
  return s;
}

// Colonies: beyond the land it means to rule directly, a tribe may plant a city on good distant
// land, weighted toward goods it lacks, and charter it at once as a client. How keen a tribe is
// on this varies (pl.colonial), so some stay compact and others spread subjects across the map.
const RES_GOOD = { copper: 'copper', tin: 'tin', iron: 'ironore', horses: 'horses', sheep: 'wool', spices: 'spice', fish: 'food', wheat: 'food' };
function colonySite(g, pid) {
  const pl = g.players[pid];
  if (pl._colony?.turn === g.turn) return pl._colony.i;
  const mine = g.cities.filter(c => c.owner === pid);
  let best = null, bestS = 5;
  for (let i = 0; i < g.tiles.length; i++) {
    const t = g.tiles[i];
    if (!pl.explored[i] || t.owner >= 0 || t.city >= 0 || TERRAIN[t.t].water) continue;
    let dmin = 99;
    for (const c of mine) dmin = Math.min(dmin, g.dist(c.idx, i));
    if (dmin < 6 || dmin > 22) continue;
    let s = siteScore(g, pid, i);
    if (s === -Infinity) continue;
    for (const n of g.within(i, 1)) { const good = RES_GOOD[g.tiles[n].res]; if (good) s += goodHunger(g, pid, good) * 1.5; }
    s -= dmin * 0.1;
    if (s > bestS) { bestS = s; best = i; }
  }
  pl._colony = { turn: g.turn, i: best };
  return best;
}
function found(g, u) {
  const pid = u.owner, idx = u.idx, colony = u.colony;
  g.settle(u);
  const c = g.cityAt(idx);
  if (colony && c && c.owner === pid && g.releaseCity(c).ok) g.addLog(`It is a colony: ${c.name} is chartered as a client realm.`, pid, idx);
}

// Moves one of our own soldiers off a city tile onto a free neighbouring tile it can reach this turn, so the
// city can train; returns that city, or undefined when none can be cleared.
function stepOutGarrison(g, pid, cities) {
  for (const c of cities.sort((a, b) => b.level - a.level)) {
    const u = g.unitAt(c.idx);
    if (!u || u.owner !== pid || UNITS[u.type].traits?.includes('settler') || !(u.mvLeft > 0)) continue;
    if (enemiesNear(g, pid, c.idx, 3) > 0) continue;
    const reach = g.reachable(u);
    const n = g.neighbors(c.idx).find(n => reach.has(n) && !g.unitAt(n) && !g.isWater(n));
    if (n != null && g.moveUnit(u, n).ok !== false) return c;
  }
}

function settlerAct(g, u, cache) {
  const pid = u.owner;
  const pl = g.players[pid];
  if (u.goal != null && g.canFoundAt(pid, u.goal).ok !== true) u.goal = null;
  // a colonist stays a colonist: it looks for another colony site, and whatever it founds is chartered
  if (u.colony && u.goal == null) { pl._colony = null; u.goal = colonySite(g, pid); }
  if (u.goal === u.idx) { found(g, u); return; }
  if (u.goal == null) {
    let best = null, bestS = -Infinity;
    for (const i of g.within(u.idx, 9)) {
      if (!pl.explored[i]) continue;
      const s = siteScore(g, pid, i) - g.dist(i, u.idx) * 0.55;
      if (s > bestS) { bestS = s; best = i; }
    }
    u.goal = best;
    u.age = 0;
  }
  u.age = (u.age || 0) + 1;
  if (u.goal == null || u.age > (u.colony ? 30 : 12)) {
    if (g.canSettle(u).ok) { found(g, u); return; }
    const t = exploreTarget(g, u);
    const step = t !== null ? bestStep(g, u, field(g, t, u, cache), true) : null;
    if (step !== null) { g.moveUnit(u, step); return; }
    // jobs: a settler with nowhere to go is a citizen standing idle; it rejoins the city it stands in,
    // and the realm stops training settlers for a while
    const home = g.jobsOn() && !u.colony && g.cities.find(c => c.idx === u.idx && c.owner === pid);
    if (home) { g.disband(u); home.level++; g.assignJobs?.(home); pl.noSiteTurn = g.turn; }
    return;
  }
  const dist = field(g, u.goal, u, cache);
  if (dist[u.idx] === Infinity) {
    u.goal = null;
    // jobs: a settler whose every good site lies out of reach (another shore) rejoins its city after a few tries
    u.stuck = (u.stuck || 0) + 1;
    const home = g.jobsOn() && !u.colony && u.stuck >= 3 && g.cities.find(c => c.idx === u.idx && c.owner === pid);
    if (home) { g.disband(u); home.level++; g.assignJobs?.(home); pl.noSiteTurn = g.turn; }
    return;
  }
  const step = bestStep(g, u, dist, true);
  if (step !== null) g.moveUnit(u, step);
  if (g.units.includes(u) && u.idx === u.goal) found(g, u);
}

// ---------------- economy
function techValue(g, pid, t) {
  const pl = g.players[pid];
  let v = (HOME_TECH_BIAS[pl.home]?.[t] || 0) + 1;
  // improvements this tech unlocks in our territory
  for (const [k, I] of Object.entries(IMPROVEMENTS)) {
    if (I.tech !== t || (I.jobsOnly && !g.jobsOn())) continue;
    for (let i = 0; i < g.tiles.length; i++) {
      const tl = g.tiles[i];
      if (tl.owner !== pid || tl.city >= 0 || (I.upgradeOf ? tl.imp !== I.upgradeOf : tl.imp)) continue;
      if (I.terrain.includes(tl.t) && (!I.consume || tl.res === I.resource)) v += 0.8;
    }
  }
  // unique units unlocked for our cities
  for (const c of g.cities) {
    if (c.owner !== pid) continue;
    const un = SPECIALTY[c.specialty].unit;
    if (UNITS[un].tech === t) v += 1.5;
  }
  if (t === 'ironworking') {
    const ironTiles = g.tiles.filter(tl => tl.owner === pid && tl.res === 'iron').length;
    v += 1 + 0.4 * ironTiles + (g.avail(pid, 'metal') < 3 ? 1.5 : 0); // the way out of a tin shortage
  }
  if (t === 'climbing') v += g.tiles.some((tl, i) => tl.owner === pid && tl.t === 'mountain') ? 1 : -1;
  if (t === 'sailing' || t === 'navigation') v += g.cities.some(c => c.owner === pid && c.specialty === 'coastal') ? 1.5 : -0.5;
  // arms are worth learning when the materials can be had, made or bought
  const canGet = (k) => g.avail(pid, k) > 0 || supplyRate(g, pid, k) > 0 || g.routesOf(pid).length > 0;
  if (t === 'shieldwall') v += 1.5 + g.turn / 25;
  if (t === 'metalarms') v += (canGet('metal') ? 1.5 : 0.3) + g.turn / 25;
  if (t === 'legions') v += (canGet('iron') ? 1.5 : 0) + g.turn / 25;
  if (t === 'siegecraft') v += (canGet('timber') ? 1 : 0) + g.turn / 30;
  if (t === 'chivalry') v += (canGet('horses') ? 1 : 0) + g.turn / 30;
  if (['masonry', 'bronze', 'engineering'].includes(t)) v += 1 + g.turn / 25;
  if (['philosophy', 'assimilation', 'trade'].includes(t)) v += g.turn / 20;
  return v / TECHS[t].tier;
}

// How badly a tribe wants more of a good: high when its stockpile is low and it isn't producing any.
function goodHunger(g, pid, good) {
  if (INPUT_GOODS.has(good)) return g.inputDemand(pid, good) && g.stock(pid)[good] < g.inputDemand(pid, good) ? 1.2 : 0.1;
  const st = g.stock(pid)[good], prod = (g.players[pid].lastProd?.[good] || 0) + (g.players[pid].lastMade?.[good] || 0);
  const demand = g.goodDemand(pid, good);
  if (demand > 0 && prod < demand && st < demand * 3) return 1.2; // consuming faster than we make it
  if (prod === 0 && st < 4) return 1.2;
  if (st < 6) return 0.6;
  return 0.15;
}

// per-turn inflow of a good (or group): production + workshop output
function supplyRate(g, pid, k) {
  const pl = g.players[pid];
  const one = (m) => (pl.lastProd?.[m] || 0) + (pl.lastMade?.[m] || 0);
  return GROUPS[k] ? GROUPS[k].reduce((a, m) => a + one(m), 0) : one(k);
}

function bestMilitary(g, city, gold) {
  let best = null, bestS = -Infinity;
  for (const k of g.trainable(city)) {
    if (k === 'settler') continue;
    const U = UNITS[k];
    const cost = g.unitCost(city, k);
    if (!g.workCheck(city, cost).ok) continue;
    if (!g.canPay(city.owner, U.needs, city).ok) continue;
    // don't field more of an army than our supply can feed
    if (U.needs && Object.keys(U.needs).some(k => supplyRate(g, city.owner, k) < (g.supplyNeed(city.owner)[k] || 0) + 0.5 && g.avail(city.owner, k) < 6)) continue;
    if (U.traits?.includes('naval') && g.rng() < 0.6) continue;
    const s = (U.atk * 1.1 + U.def) * U.hp / 10 + (U.mv - 1) * 0.8 + (U.rng - 1) * 0.6 + (U.unique ? 1 : 0) + g.rng() * 1.5 - cost * (gold > 30 ? 0.02 : 0.15);
    if (s > bestS) { bestS = s; best = k; }
  }
  return best;
}

// Research no longer competes with gold: learn the best affordable tech whenever knowledge allows.
function researchAct(g, pid) {
  for (let n = 0; n < 3; n++) {
    let bestT = null, bestTV = -Infinity;
    for (const t of Object.keys(TECHS)) {
      if (!g.canResearch(pid, t).ok) continue;
      const v = techValue(g, pid, t);
      if (v > bestTV) { bestTV = v; bestT = t; }
    }
    if (!bestT) return;
    g.research(pid, bestT);
  }
}

// Re-equip idle units standing in cities whose labor would otherwise go to waste, or anyone at war.
function upgradeAct(g, pid) {
  const atWar = g.warsOf(pid).length > 0;
  for (const u of g.units.filter(x => x.owner === pid)) {
    const opts = g.upgradeOptions(u);
    if (!opts.length) continue;
    const c = g.cityAt(u.idx);
    if (!c || c.owner !== pid) continue;
    if (!atWar && (c.labor || 0) < g.laborCap(c) * 0.35) continue;
    for (const to of opts.slice().reverse()) if (g.canUpgrade(u, to).ok) { g.upgrade(u, to); break; }
  }
}

// Labor left after spending: join cities by road, drill threatened garrisons, and turn what
// would otherwise overflow into knowledge.
function projectsAct(g, pid) {
  const cities = g.cities.filter(c => c.owner === pid).sort((a, b) => b.level - a.level);
  let roads = 1 + Math.floor(cities.length / 3);
  const pl = g.players[pid];
  const wasHurry = pl.allowHurry; pl.allowHurry = false; // projects use banked labor only
  for (const c of cities) {
    if (roads <= 0) break;
    if ((c.labor || 0) < g.laborCap(c) * 0.4) continue;
    const plan = g.roadPlan(c);
    if (plan && g.buildRoad(pid, plan.next).ok) roads--;
  }
  grandAct(g, pid, cities);
  for (const c of cities) {
    if (enemiesNear(g, pid, c.idx, 4) > 0 && g.canDrill(c).ok) g.drill(c);
    if ((c.labor || 0) >= g.laborCap(c) - g.laborRate(c)) g.scholars(c); // about to overflow
  }
  pl.allowHurry = wasHurry;
}

// Grand projects: a settled realm (4+ cities, not at war) begins one at a time in its safest big
// city, then every connected city pours in labor above a third of its cap.
function grandAct(g, pid, cities) {
  if (cities.length < 4) return;
  const pl = g.players[pid];
  if (!g.grandInProgress(pid).length) {
    const site = cities.filter(c => g.isConnected(c) && enemiesNear(g, pid, c.idx, 5) === 0)
      .sort((a, b) => (b.capital ? 3 : 0) + b.level - (a.capital ? 3 : 0) - a.level)[0];
    if (site) {
      // what serves this realm best: food-short realms want granaries, scholars want the library
      const pref = { granaries: (pl.lastEaten || 0) >= 4 ? 3 : 1, library: 2, royalroad: (g.routesOf(pid).length >= 2 ? 2.5 : 1.5), arsenal: g.units.filter(u => u.owner === pid).length >= 10 ? 2 : 1 };
      const key = Object.keys(GRAND).filter(k => g.canStartGrand(site, k).ok).sort((a, b) => pref[b] - pref[a])[0];
      if (key) g.startGrand(site, key);
    }
  }
  for (const gp of g.grandInProgress(pid)) {
    for (const c of cities) {
      const spare = Math.floor((c.labor || 0) - g.laborCap(c) / 3);
      if (spare > 0 && g.canContribute(c, gp.key).ok) g.contribute(c, gp.key, spare);
      if (!pl.grandWork?.[gp.key] || g.grandRoom(pl.grandWork[gp.key], gp.siteCity) < 1) break; // done, or full this turn
    }
  }
}

// ---- jobs economy: the AI steers its cities through the same governor the player uses
// Pick each city's focus from its situation: feed a hungry city, grow small ones, arm threatened
// ones, refill an empty treasury, run workshops that have inputs, otherwise stay balanced.
function chooseFocus(g, pid, c, prof) {
  const pl = g.players[pid];
  if (c.hunger > 0 || g.foodSurplus(c) < 0) return 'growth';
  if (enemiesNear(g, pid, c.idx, 4) > 0) return 'labor';
  if (c.level <= 3) return 'growth';
  if (pl.gold < 10 && g.income(pid) < 0) return 'gold';
  const shops = g.slotsIn(c).filter(b => SLOTS[b].makes && g.inputsFor(pid, SLOTS[b].makes));
  if (shops.length) return 'goods';
  if (c.capital && c.level >= 6 && prof.aggression < 0.5) return 'knowledge';
  return 'balanced';
}
function setFoci(g, pid, prof) {
  for (const c of g.cities) if (c.owner === pid) {
    const f = chooseFocus(g, pid, c, prof);
    if ((c.focus || 'balanced') !== f) g.setFocus(c, f);
  }
}
// What a building adds to this city under the jobs economy, per point of labor. Slot buildings
// are worth only the citizens free to staff them; doublers only the goods the city works now.
function jobsBuildValue(g, c, b) {
  const pid = c.owner, B = BUILDINGS[b], S = SLOTS[b];
  // citizens free to staff it: idle hands, and (jobs economy) those gathering from bare tiles
  const spare = g.laborers(c) + g.jobs(c).tiles.filter(t => !g.tiles[t].imp).length;
  let v = 0.15; // anything with an unmodelled effect still beats idle labor eventually
  if (S) {
    const n = Math.min(S.n, spare);
    if (S.makes) v += g.inputsFor(pid, S.makes) ? n * g.goodValue(pid, S.makes) * 1.1 : 0;
    else v += n * (S.gold || S.knowledge) * 0.5;
  }
  const worked = g.jobs(c).tiles;
  for (const k of GOOD_DOUBLER[b] || []) {
    if (k === 'food') { if (c.specialty === 'plains') v += worked.filter(t => g.tileYield(t) === 'food').length; } // +1 food a worked farm
    else v += worked.filter(t => g.tileYield(t) === k).length * g.goodValue(pid, k);
  }
  if (B.pop) v += B.pop * 0.4; // a one-off store of food
  if (b === 'granary') v += Math.min(5, g.players[pid].lastFoodSpoiled || 0) * 0.3; // a bigger food store, worth it while food spoils
  if (B.gold) v += B.gold * 0.5;
  if (b === 'market') v += Math.floor(c.level / 2) * 0.4 + 1;
  if (B.calm) v += g.unrest(c).net > -2 ? B.calm : B.calm * 0.2;
  return v / B.cost;
}

// Jobs economy: idle a building that isn't earning its upkeep while the treasury runs a deficit,
// and wake idle ones once there is gold to spare. One change a turn either way.
// an unstaffed workshop still earns its keep if the realm has its inputs and wants what it makes:
// the governor staffs it once a citizen is free, and idling it would cut the chain for good
function slotWanted(g, c, b) {
  const S = SLOTS[b], R = S?.makes && RECIPES[S.makes];
  if (!R) return false;
  const pid = c.owner, st = g.stock(pid);
  if (!Object.entries(R.inputs).every(([k, q]) => (st[k] || 0) >= q)) return false;
  return (g.players[pid].basketRatio?.[S.makes] ?? 1) < 1 || g.deficit(pid, S.makes) > 0;
}
function builtValue(g, c, b) {
  const B = BUILDINGS[b], S = SLOTS[b];
  if (S) return g.staffOf(c, b) ? 2 : slotWanted(g, c, b) ? 1.5 : 0;
  if (B.calm) return g.unrest(c).net > -B.calm - 1 ? 3 : 0.3; // still holding the peace?
  if (b === 'walls' || b === 'watchtower') return g.warsOf(c.owner).length || enemiesNear(g, c.owner, c.idx, 4) ? 3 : 0.6;
  return 1.5;
}
// Government: every so often, weigh how well each regime's weights would match how each class is
// served now (plus its perk), and reform when another is clearly better. The current regime's base
// is already served first, which gives it some inertia.
function chooseGov(g, pid) {
  const since = g.players[pid].govSince;
  if (!g.jobsOn() || (since != null && g.turn - since < 20) || g.turn % 5) return;
  const cities = g.cities.filter(c => c.owner === pid && c.classFill);
  if (!cities.length) return;
  const units = g.units.filter(u => u.owner === pid).length;
  const score = k => {
    const G = GOVERNMENTS[k];
    let s = 0;
    for (const c of cities) {
      const C = g.classesOf(c);
      let a = 0, b = 0;
      for (const cls of CLASSES) { const F = c.classFill[cls], wt = (C[cls] || 0) * G.w[cls]; if (!F || !wt) continue; a += wt * ((F.comfort ?? 1) + (F.luxury ?? 0)); b += wt; }
      s += b ? a / b : 0;
    }
    s /= cities.length;
    if (k === 'council' && g.routesOf(pid).length) s += 0.15;
    if (k === 'chiefdom' && units > cities.length) s += 0.15;
    if (k === 'assembly') s += 0.1;
    return s;
  };
  const cur = g.govOf(pid), now = score(cur);
  // elites shut out of power plot a coup: don't hand power away from them if they would
  const M = g.classMood(pid);
  const eliteMood = k => M.elites.mood + (k === 'assembly' ? 1 : 0) - (cur === 'assembly' ? 1 : 0);
  const safe = k => k === 'chiefdom' || !M.elites.n || eliteMood(k) < GOV_FALL.mood - 0.25;
  const best = Object.keys(GOVERNMENTS).filter(k => k !== cur && safe(k) && g.canReform(pid, k).ok).map(k => [k, score(k)]).sort((a, b) => b[1] - a[1])[0];
  if (best && best[1] - now >= 0.3) g.reform(pid, best[0]);
}

function manageBuildings(g, pid, reserve) {
  const pl = g.players[pid], net = g.income(pid);
  const cities = g.cities.filter(c => c.owner === pid);
  // idle only when the treasury would fall below the reserve within about 10 turns
  if (net < 0 && pl.gold + net * 10 < reserve) {
    let worst = null, wv = Infinity;
    for (const c of cities) for (const b of c.buildings) {
      if (BUILDINGS[b].calm) continue; // calm is cheap next to the revolts its loss can start
      const v = builtValue(g, c, b) / Math.max(0.1, g.upkeepOf(c, b));
      if (v < wv) { wv = v; worst = [c, b]; }
    }
    if (worst && wv < 4) g.idleBuilding(worst[0], worst[1]);
    return;
  }
  // idle calming buildings (from before this rule, or a captured city) wake as soon as the city stirs
  for (const c of cities) for (const b in c.idleB || {}) {
    if (BUILDINGS[b].calm && g.unrest(c).net > -2 && g.canWake(c, b).ok) { g.wakeBuilding(c, b); return; }
  }
  if (pl.gold < reserve) return;
  let best = null, bv = 0;
  for (const c of cities) for (const b in c.idleB || {}) {
    const B = BUILDINGS[b];
    const spare = g.laborers(c) + g.jobs(c).tiles.filter(t => !g.tiles[t].imp).length;
    const v = SLOTS[b] ? (spare > 0 || slotWanted(g, c, b) ? 2 : 0)
      : B.calm ? (g.unrest(c).net > -2 ? 3 : 0)
      : builtValue(g, c, b) - 0.5;
    // a valuable building wakes while the realm can carry its upkeep; anything else only when rich
    const add = B.cost * UPKEEP_PER_COST / 2;
    const ok = v >= 2 ? net - add >= -2 : pl.gold >= 2 * reserve && net - add >= -1;
    if (ok && v > bv && g.canWake(c, b).ok) { bv = v; best = [c, b]; }
  }
  if (best && bv >= 1) g.wakeBuilding(best[0], best[1]);
}

function spend(g, pid, prof) {
  const pl = g.players[pid];
  researchAct(g, pid);
  if (g.jobsOn()) { setFoci(g, pid, prof); chooseGov(g, pid); }
  // hurry policy: spend gold on labor only above a reserve (upkeep, subsidies, emergencies),
  // or when a city is threatened
  const nC = g.cities.filter(c => c.owner === pid).length;
  const reserve = 25 + 6 * nC + 5 * g.subsidyCost(pid);
  const threatened = g.cities.some(c => c.owner === pid && enemiesNear(g, pid, c.idx, 3) > 0);
  pl.allowHurry = pl.gold > reserve || (threatened && pl.gold > 15);
  // a fuller treasury accepts the steeper prices of hurrying several projects in one city
  pl.hurryMaxMult = threatened ? 2 : pl.gold > reserve * 4 ? 3 : pl.gold > reserve * 2 ? 2 : 1;
  upgradeAct(g, pid);
  if (g.jobsOn()) manageBuildings(g, pid, reserve);
  for (let iter = 0; iter < 30; iter++) {
    const cities = g.cities.filter(c => c.owner === pid);
    if (!cities.length) return;
    const units = g.units.filter(u => u.owner === pid);
    const mil = units.filter(u => u.type !== 'settler').length;
    const settlers = units.filter(u => u.type === 'settler').length;
    const net = g.grossIncome(pid) - g.upkeep(pid);
    // (jobs economy: soldiers cost food, not gold, so building upkeep doesn't hold back the army)
    const capLeft = Math.min(g.unitCap(pid) - units.length, g.jobsOn() || net >= 3 || pl.gold > 40 ? 99 : 0);
    // jobs economy: soldiers eat, so the army grows only as far as spare food carries it
    // (one garrison per city is always allowed: each city feeds one soldier for free)
    const milLeft = g.jobsOn() ? Math.min(capLeft, Math.max(g.armyRoom(pid), cities.length - mil)) : capLeft;
    let acted = false;
    let saving = null; // a city putting its labor aside for a settler

    // 0) keep the peace: compliance buildings first, festivals when revolt is near,
    //    tax relief as the reliable fallback; lift relief once the city would be fine without it
    for (const c of cities) {
      const un = g.unrest(c);
      // step subsidies down once the city would stay calm without the current tier
      const t = c.subsidy || 0;
      if (t && (c.unrest || 0) === 0 && un.net + SUBSIDIES[t].calm - SUBSIDIES[t - 1].calm <= -1) c.subsidy = t - 1;
    }
    for (const c of cities) {
      const un = g.unrest(c);
      const cur = c.unrest || 0;
      if (un.net <= 0 && cur < 6) continue;
      const calmB = g.buildable(c).filter(b => BUILDINGS[b].calm && g.canBuild(c, b).ok).sort((a, b) => BUILDINGS[a].cost - BUILDINGS[b].cost)[0];
      if (calmB) { g.build(c, calmB); acted = true; break; }
      // festivals are a gamble: only take long odds when revolt is imminent
      const pc = g.canPlacate(c);
      const urgent = cur + Math.max(0, un.net) >= REVOLT_AT - 1;
      if (pc.ok && cur + Math.max(0, un.net) >= REVOLT_AT - 3 && (pc.risk < 0.35 || urgent && pc.risk < 0.5)) {
        // prefer public games paid in labor; fall back to gold
        if (g.canPlacate(c, 'labor').ok && !g.canPlacate(c, 'labor').work.hurried) g.placate(c, 'labor'); else g.placate(c);
        acted = true; break;
      }
      const t = c.subsidy || 0;
      if (t < SUBSIDIES.length - 1 && un.net > 0 && (cur >= 4 || urgent)) {
        const extra = SUBSIDIES[t + 1].cost - SUBSIDIES[t].cost;
        if (g.income(pid) - extra >= 0 || pl.gold > extra * 12) { g.setSubsidy(c, t + 1); acted = true; break; }
      }
    }
    if (acted) continue;

    // a) defend threatened cities
    for (const c of cities) {
      // jobs: a soldier the army can't feed is trained only as a last-ditch defense, with enemies next to the city
      const lastDitch = enemiesNear(g, pid, c.idx, 1) > 0;
      if (enemiesNear(g, pid, c.idx, 3) > 0 && !g.unitAt(c.idx) && capLeft > 0 && (g.jobsOn() ? milLeft > 0 || lastDitch : milLeft > -2)) {
        const k = bestMilitary(g, c, pl.gold);
        if (k && g.train(c, k).ok) { acted = true; break; }
      }
    }
    if (acted) continue;

    // b) expansion
    const restless = cities.filter(c => g.unrest(c).net > 0).length;
    const wantCities = Math.min(14, Math.round((3 + g.turn / 5) * prof.expansion)) - restless * 2;
    const siteless = g.jobsOn() && pl.noSiteTurn != null && g.turn - pl.noSiteTurn < 20;
    if (settlers < 2 && !siteless && cities.length + settlers < wantCities && capLeft > 0 && mil >= Math.min(2, cities.length)) {
      // under jobs a settler costs a citizen: only cities of 3 or more give one up
      let c = cities.filter(c => !g.unitAt(c.idx) && (!g.jobsOn() || c.level >= (g.settings.aiSettlerMin ?? 3))).sort((a, b) => b.level - a.level)[0];
      // jobs: a lone city whose only soldier stands in it would never train anything; step the soldier out
      if (!c && g.jobsOn()) c = stepOutGarrison(g, pid, cities.filter(c => c.level >= (g.settings.aiSettlerMin ?? 3) && g.canTrain(c, 'settler').why === 'City tile occupied'));
      if (c) {
        if (g.train(c, 'settler').ok) continue;
        // not enough labor yet: this city saves for the settler instead of spending on other things
        if (g.workCheck(c, g.unitCost(c, 'settler')).short <= g.laborRate(c) * 3) saving = c;
      }
    }

    // b2) colonies: at its comfortable size, a colonial tribe plants subjects on distant land
    pl.colonial = pl.colonial ?? 0.2 + g.rng() * 0.8;
    const colonists = units.filter(u => u.colony).length;
    // (only while the world has room for the new realm: an unchartered colony far from home revolts)
    if (colonists === 0 && settlers <= 1 && pl.colonial > 0.35 && g.tribeRoom() >= 3 && cities.length >= Math.min(6, wantCities - 1) && capLeft > 0 && pl.gold > 20
      && g.turn - (pl.lastColony ?? -99) >= 8 / pl.colonial && g.vassalsOf(pid).length < 1 + Math.floor(cities.length / 4)) {
      const site = colonySite(g, pid);
      const c = site != null && cities.filter(c => !g.unitAt(c.idx) && (!g.jobsOn() || c.level >= (g.settings.aiSettlerMin ?? 3))).sort((a, b) => g.dist(a.idx, site) - g.dist(b.idx, site))[0];
      if (c) {
        const r = g.train(c, 'settler');
        if (r.ok) { r.unit.colony = true; r.unit.goal = site; pl.lastColony = g.turn; continue; }
      }
    }

    // c0) repair war damage
    let repaired = false;
    for (const c of cities) {
      for (const t of g.cityTiles(c)) if (g.tiles[t].damaged && g.canRepair(pid, t).ok) { g.repair(pid, t); repaired = true; break; }
      if (repaired) break;
    }
    if (repaired) continue;

    // c) improvements (cheap growth)
    let bestImp = null, bestV = 0;
    for (const c of cities) {
      for (const t of g.cityTiles(c)) {
        if (c === saving) continue;
        for (const k of g.improvementsFor(pid, t)) {
          const chk = g.canImprove(pid, t, k);
          if (!chk.ok) continue;
          let v;
          if (g.jobsOn()) v = g.improveJobValue(t, k) / IMPROVEMENTS[k].cost; // jobs economy: worth only what a citizen can work
          else {
            v = g.improvePop(t, k) / IMPROVEMENTS[k].cost;
            const yg = impYield(k, g.tiles[t].res);
            if (yg) v += Math.max(goodHunger(g, pid, yg), INPUT_GOODS.has(yg) ? 0.5 : 0) / IMPROVEMENTS[k].cost; // raw metal sells even unused
          }
          if (v > bestV) { bestV = v; bestImp = [t, k]; }
        }
      }
    }
    if (bestImp && (bestV >= 0.3 || pl.gold > 15)) { g.improve(pid, bestImp[0], bestImp[1]); continue; }

    const wantMil = Math.ceil(cities.length * (1 + prof.aggression)) + 1;

    // e) military
    // build armies when below target, or when a city's labor would otherwise overflow
    const fullCity = cities.some(c => c !== saving && (c.labor || 0) >= g.laborCap(c) * 0.75 && !g.unitAt(c.idx));
    if ((mil < wantMil + (g.turn > 30 ? cities.length : 0) || fullCity) && milLeft > 0) {
      const c = cities.filter(c => c !== saving && !g.unitAt(c.idx)).sort((a, b) => enemiesNear(g, pid, b.idx, 8) - enemiesNear(g, pid, a.idx, 8))[0];
      if (c) { const k = bestMilitary(g, c, pl.gold); if (k && g.train(c, k).ok) continue; }
    }

    // f0) processing: one workshop per recipe once we can feed it (own metal or a trade partner's)
    let built = false;
    for (const [prod, R] of Object.entries(RECIPES)) {
      const have = cities.filter(c => c.buildings.includes(R.building)).length;
      const st = g.stock(pid);
      const canFeed = g.jobsOn()
        // jobs: every input piling up at home (not all used already), or for sale from a trade partner
        ? Object.keys(R.inputs).every(k => st[k] >= 2 || g.routesOf(pid).some(r => g.surplus(r.a === pid ? r.b : r.a, k) > 0))
        : Object.keys(R.inputs).some(k => st[k] > 0 || (pl.lastProd?.[k] || 0) > 0) || g.routesOf(pid).length > 0;
      // jobs economy: a good the cities are short of is worth a second round of workshops
      const short = g.jobsOn() && g.goodDemand(pid, prod) > (pl.lastMade?.[prod] || 0) + 1
        && !cities.some(x => x.buildings.includes(R.building) && g.staffOf(x, R.building) < SLOTS[R.building].n);
      if (have >= Math.max(1, Math.ceil(cities.length / 6)) * (short ? 2 : 1) || !canFeed) continue;
      // under jobs a workshop needs hands: a city of 3 or more, the biggest first
      const c = cities.filter(c => g.isConnected(c) && g.canBuild(c, R.building).ok && (!g.jobsOn() || c.level >= 3))
        .sort((a, b) => b.level - a.level)[0];
      if (c) { g.build(c, R.building); built = true; break; }
    }
    if (built) continue;
    // f) wonders, then buildings
    for (const c of cities) {
      for (const w of Object.keys(WONDERS)) if (g.canBuildWonder(c, w).ok) { g.buildWonder(c, w); built = true; break; }
      if (built) break;
    }
    if (built) continue;
    if (g.jobsOn()) {
      // jobs economy: the best building per labor anywhere in the realm, if it beats saving labor
      let best = null, bv = 0;
      for (const c of cities) {
        if (c === saving) continue;
        for (const b of g.buildable(c)) {
          // a further workshop competes on value only while its product is short and its
          // inputs are piling up unused
          const prod = Object.keys(RECIPES).find(p => RECIPES[p].building === b), R = RECIPES[prod];
          if (R && (Object.keys(R.inputs).some(k => g.stock(pid)[k] < 4) || g.goodDemand(pid, prod) <= (pl.lastMade?.[prod] || 0) || g.stock(pid)[prod] >= g.stockCap(pid) / 2
            || cities.some(x => x.buildings.includes(b) && g.staffOf(x, b) < SLOTS[b].n))) continue; // not while one stands understaffed
          if (!g.canBuild(c, b).ok) continue;
          const full = (c.labor || 0) >= g.laborCap(c) * 0.6; // labor that would otherwise go to waste
          // every building costs gold each turn: a tight treasury builds only what pays its way
          const tight = g.income(pid) < 0 || pl.gold < reserve;
          const v = jobsBuildValue(g, c, b) - (tight ? 0.125 : 0.03) + (full && !tight ? 1 : 0);
          if (v > bv && (full || v >= 0.05)) { bv = v; best = [c, b]; }
        }
      }
      if (best) { g.build(best[0], best[1]); built = true; }
    } else for (const c of cities) {
      for (const b of g.buildable(c)) {
        if (Object.values(RECIPES).some(R => R.building === b)) continue; // workshops are placed deliberately above
        if (g.canBuild(c, b).ok) { g.build(c, b); built = true; break; }
      }
      if (built) break;
    }
    if (built) continue;
    break;
  }
}
