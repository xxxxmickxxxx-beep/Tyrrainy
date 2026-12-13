// Strategic goods: production at deposits, a capped national stockpile, connectivity to the
// capital, and hard requirements for advanced units and buildings. Mixed into Game.prototype.
import { CLASSES, GOVERNMENTS } from './classes.js';
import { TERRAIN, STRATEGIC, GOOD_KEYS, GOOD_DOUBLER, UNITS, RECIPES, INPUT_GOODS, LUXURIES, GROUPS, GOOD_TECH, goodName, impYield, BASKET, TILE_INPUTS } from './data.js';
import { PRICE } from './trade.js';

export const CITY_GOOD_CAP = 2; // per good per city, before its specialty building doubles it
export const SUPPLY_PER = 4;
export const USED_TO_TURNS = 20; // how long cities take to get used to more, or less, of their goods // each 4 units needing a good consume 1 of it per turn

export const economyMethods = {
  stock(pid) {
    const pl = this.players[pid];
    if (!pl.stock) pl.stock = {};
    for (const k of GOOD_KEYS) if (pl.stock[k] == null) pl.stock[k] = 0;
    return pl.stock;
  },
  // share of a city's labor and goods lost to unrest (jobs economy): 10% per point of unrest above 2, at most 60%
  unrestLoss(c) { return this.jobsOn?.() ? Math.min(0.6, 0.1 * Math.max(0, (c.unrest || 0) - 2)) : 0; },
  stockCap(pid, k) { return k === 'food' && this.jobsOn?.() ? this.foodCap(pid) : 8 + 2 * this.cities.filter(c => c.owner === pid).length; },
  // jobs economy: the stockpile keeps one turn's worth of surplus food (at least 4), +5 for each Granary
  foodCap(pid) {
    const gran = this.cities.filter(c => c.owner === pid && c.buildings.includes('granary')).length;
    return Math.max(4, this.players[pid].lastFoodExport || 0) + 5 * gran;
  },
  // jobs economy: food past the cap is sold along trade routes to partners short of it (up to the
  // route's capacity, at the food price, no tolls); what no one buys spoils. Returns what was left.
  sellFood(pid, n) {
    const pl = this.players[pid];
    pl.lastFoodSold = 0;
    for (const r of this.routesOf?.(pid) || []) {
      if (n <= 0) break;
      const to = r.a === pid ? r.b : r.a;
      if (!r.path || this.atWar(pid, to) || !this.players[to]?.alive) continue;
      const price = PRICE.food;
      const k = Math.min(n, this.routeCap(), this.deficit(to, 'food'), Math.floor(this.players[to].gold / price));
      if (k <= 0) continue;
      n -= k; pl.lastFoodSold += k;
      this.stock(to).food += k;
      this.players[to].gold -= k * price; pl.gold += k * price;
      r.foodSold = (r.foodSold || {}); r.foodSold[pid] = { turn: this.turn, n: k };
    }
    return n;
  },
  // Ongoing supply for armies: units that needed a good to train keep consuming it.
  supplyNeed(pid) {
    const n = {};
    for (const u of this.units) {
      if (u.owner !== pid) continue;
      for (const k of Object.keys(UNITS[u.type].needs || {})) n[k] = (n[k] || 0) + 1;
    }
    const per = this.hasGrand?.(pid, 'arsenal') ? SUPPLY_PER + 1 : SUPPLY_PER;
    for (const k in n) n[k] = Math.ceil(n[k] / per);
    return n;
  },
  unsupplied(u) {
    const un = this.players[u.owner].unsupplied;
    if (!un) return false;
    if (un.food && !UNITS[u.type].traits?.includes('settler')) return true; // jobs economy: the army went hungry
    for (const k of Object.keys(UNITS[u.type].needs || {})) if (un[k]) return true;
    return false;
  },

  // The good a tile yields this turn, or null. Damaged or enemy-held tiles yield nothing.
  tileYield(i) {
    const tl = this.tiles[i];
    const good = impYield(tl.imp, tl.res);
    if (!good || tl.damaged || tl.owner < 0) return null;
    if (GOOD_TECH[good] && !this.has(tl.owner, GOOD_TECH[good])) return null;
    const u = this.unitAt(i);
    if (u && u.owner !== tl.owner && this.atWar(u.owner, tl.owner)) return null;
    return good;
  },
  cityProduction(city) {
    const out = {};
    // jobs economy: only worked tiles yield, and food is eaten in the city before any is sent on
    const tiles = this.jobsOn?.() ? this.jobs(city).tiles.filter(t => this.tileYield(t) !== 'food') : this.cityTiles(city);
    for (const t of tiles) {
      const g = this.tileYield(t);
      if (g) out[g] = (out[g] || 0) + 1;
    }
    // a city can only work so much of one good: supply depends on how many places produce it
    for (const g in out) out[g] = Math.min(STRATEGIC[g].cityCap || CITY_GOOD_CAP, out[g]);
    for (const b of city.buildings) for (const g of GOOD_DOUBLER[b] || []) if (out[g]) out[g] *= 2;
    return out;
  },

  // ---- connectivity: a city trades with the national stockpile only if a path links it to
  // the capital through land (or, with Sailing, shallow water) that isn't hostile or blocked.
  hubCity(pid) {
    const mine = this.cities.filter(c => c.owner === pid);
    return mine.find(c => c.capital) || mine.sort((a, b) => b.level - a.level)[0] || null;
  },
  connectedCities(pid) {
    const key = this.turn + ':' + this.current + ':' + (this._moves || 0) + ':' + this.cities.length + ':' + this.units.length;
    this._conn = this._conn || {};
    if (this._conn[pid]?.key === key) return this._conn[pid].set;
    const set = new Set();
    const hub = this.hubCity(pid);
    if (hub) {
      const sail = this.has(pid, 'sailing'), nav = this.has(pid, 'navigation');
      const seen = new Uint8Array(this.tiles.length);
      const q = [hub.idx]; seen[hub.idx] = 1;
      while (q.length) {
        const cur = q.pop();
        const tl = this.tiles[cur];
        if (tl.city >= 0) { const c = this.cityAt(cur); if (c && c.owner === pid) set.add(c.id); }
        for (const n of this.neighbors(cur)) {
          if (seen[n]) continue;
          const nt = this.tiles[n], T = TERRAIN[nt.t];
          if (T.water && !(sail && (!T.deep || nav))) continue;
          if (nt.owner >= 0 && nt.owner !== pid && this.atWar(pid, nt.owner)) continue;
          if (nt.city >= 0 && this.cityAt(n)?.owner !== pid) continue;
          const u = this.unitAt(n);
          if (u && u.owner !== pid && this.atWar(pid, u.owner)) continue;
          seen[n] = 1; q.push(n);
        }
      }
    }
    this._conn[pid] = { key, set };
    return set;
  },
  isConnected(city) { return this.connectedCities(city.owner).has(city.id); },
  production(pid) {
    const out = Object.fromEntries(GOOD_KEYS.map(k => [k, 0]));
    const conn = this.connectedCities(pid);
    for (const c of this.cities) {
      if (c.owner !== pid || !conn.has(c.id)) continue;
      for (const [k, n] of Object.entries(this.cityProduction(c))) out[k] += n;
    }
    return out;
  },
  // Goods lost to a lack of connection (shown to players so a cut-off city is felt).
  stranded(pid) {
    const out = {};
    const conn = this.connectedCities(pid);
    for (const c of this.cities) {
      if (c.owner !== pid || conn.has(c.id)) continue;
      for (const [k, n] of Object.entries(this.cityProduction(c))) out[k] = (out[k] || 0) + n;
    }
    return out;
  },
  collectGoods(pid) {
    const pl = this.players[pid];
    const st = this.stock(pid), prod = this.production(pid), cap = this.stockCap(pid), need = this.supplyNeed(pid);
    const was = pl.unsupplied || {};
    pl.unsupplied = {};
    for (const k of GOOD_KEYS) st[k] += prod[k];
    // jobs economy: restless cities work less, so a shock that stirs unrest also cuts output
    if (this.jobsOn?.()) {
      const conn = this.connectedCities(pid), carry = (pl.unrestLoss ||= {});
      for (const c of this.cities) {
        const f = c.owner === pid && conn.has(c.id) ? this.unrestLoss(c) : 0;
        if (f) for (const [k, n] of Object.entries(this.cityProduction(c))) carry[k] = (carry[k] || 0) + n * f;
      }
      for (const k of Object.keys(carry)) {
        const whole = Math.min(st[k], Math.floor(carry[k] + 1e-9));
        st[k] -= whole; prod[k] -= whole; carry[k] -= whole;
        if (carry[k] < 1e-9) delete carry[k];
      }
    }
    // processing: workshops in connected cities turn inputs into products
    const made = this.process(pid);
    // group needs (e.g. metal) draw on their members in order: iron first, then bronze
    for (const [gk, members] of Object.entries(GROUPS)) {
      let left = need[gk] || 0;
      for (const m of members) { const take = Math.min(left, st[m]); st[m] -= take; left -= take; }
      if (left > 0) { pl.unsupplied[gk] = true; if (!was[gk]) this.addLog(`${pl.name} has run out of metal: units that need it are unsupplied.`, pid); }
    }
    for (const k of GOOD_KEYS) {
      let v = st[k] - (need[k] || 0);
      if (v < 0) { pl.unsupplied[k] = true; v = 0; }
      st[k] = v;
      if (pl.unsupplied[k] && !was[k]) this.addLog(`${pl.name} has run out of ${STRATEGIC[k].name.toLowerCase()}: units that need it are unsupplied.`, pid);
    }
    // jobs economy: tile buildings draw their inputs (after workshops, before cities eat)
    if (this.jobsOn?.()) for (const [k, n] of Object.entries(this.supplyTiles(pid))) prod[k] = (prod[k] || 0) + n;
    const eaten = this.jobsOn?.() ? this.feedAndGrow(pid) : this.feedCities(pid);
    if (this.jobsOn?.()) this.feedArmy(pid, was);
    const lux = this.jobsOn?.() ? this.supplyBaskets(pid) : this.supplyLuxuries(pid);
    let lost = 0;
    if (this.jobsOn?.()) pl.lastFoodSold = 0;
    for (const k of GOOD_KEYS) {
      const ck = this.stockCap(pid, k);
      if (st[k] <= ck) continue;
      let over = st[k] - ck;
      st[k] = ck;
      if (k === 'food' && this.jobsOn?.()) over = this.sellFood(pid, over);
      lost += over;
      if (k === 'food') pl.lastFoodSpoiled = over;
    }
    pl.lastOverflow = lost;
    pl.lastProd = prod;
    pl.lastMade = made;
    pl.lastNeed = need;
    pl.lastEaten = eaten;
    pl.lastLux = lux;
  },

  // ---- jobs economy: tile buildings with an input (TILE_INPUTS) take it from the stockpile,
  // Large Farms first, then mines: the wanted good if there is one, else a substitute (half the
  // boost). Cut-off cities get nothing. Returns the extra goods mined.
  supplyTiles(pid) {
    const st = this.stock(pid), pl = this.players[pid];
    const conn = this.connectedCities(pid);
    const list = [], used = {}, extra = {};
    for (const c of this.cities) {
      if (c.owner !== pid) continue;
      for (const t of this.jobs(c).tiles) {
        const tl = this.tiles[t], TI = TILE_INPUTS[tl.imp];
        if (!TI) continue;
        tl.fed = null; tl.fedTurn = this.turn;
        if (conn.has(c.id) && this.impWorks(t)) list.push([c, t, TI]);
      }
    }
    list.sort((a, b) => (b[2].food ? 1 : 0) - (a[2].food ? 1 : 0));
    for (const [c, t, TI] of list) {
      const tl = this.tiles[t];
      const k = st[TI.want] >= 1 ? TI.want : TI.subs.find(x => st[x] >= 1);
      if (!k) continue;
      st[k]--; used[k] = (used[k] || 0) + 1;
      this.markUsed(c, k);
      tl.fed = k === TI.want ? 'full' : 'sub';
      const g = this.tileYield(t);
      if (TI.good && g) { // (a mine with no ore gets its boost as labor, in tileOut)
        tl.boostCarry = (tl.boostCarry || 0) + TI.good * (tl.fed === 'full' ? 1 : 0.5);
        const whole = Math.floor(tl.boostCarry + 1e-9);
        if (whole) { st[g] += whole; extra[g] = (extra[g] || 0) + whole; tl.boostCarry -= whole; }
      }
    }
    pl.lastTileUse = used;
    return extra;
  },
  // what tile buildings in connected cities would use of a good each turn (for demand)
  tileInputDemand(pid, k) {
    let d = 0;
    const conn = this.connectedCities(pid);
    for (const c of this.cities) {
      if (c.owner !== pid || !conn.has(c.id) || !c.jobs) continue;
      for (const t of c.jobs.tiles) if (TILE_INPUTS[this.tiles[t].imp]?.want === k) d++;
    }
    return d;
  },
  // a city used a good this turn (for knowledge from variety)
  markUsed(c, k) { (c.usedAt ||= {})[k] = this.turn; },
  // ---- jobs economy: armies eat food from the stockpile, 1 for every 2 units (settlers don't
  // count). Short of it, units fight weaker and don't heal; after 3 hungry turns one deserts each turn.
  armyFood(pid) {
    if (!this.jobsOn?.()) return 0;
    let n = 0;
    for (const u of this.units) if (u.owner === pid && !UNITS[u.type].traits?.includes('settler')) n++;
    // each city feeds one soldier from its own fields: only the rest draw on the stockpile
    const free = this.cities.filter(c => c.owner === pid).length * (this.govIs(pid, 'chiefdom') ? 2 : 1);
    return Math.ceil(Math.max(0, n - free) / 2);
  },
  // How many more units the realm's food can carry: twice the spare food a turn (stockpile
  // exports less what hungry cities draw and what the army eats), plus a little for a full store.
  armyRoom(pid) {
    const pl = this.players[pid], st = this.stock(pid);
    const net = (pl.lastFoodExport || 0) - (pl.lastEaten || 0) - this.armyFood(pid);
    // each spare food feeds 2 soldiers, but the realm keeps half its spare food for reserve and trade
    return Math.floor(net + st.food / 10);
  },
  feedArmy(pid, was = {}) {
    const st = this.stock(pid), pl = this.players[pid];
    const need = this.armyFood(pid);
    const take = Math.min(st.food, need);
    st.food -= take;
    pl.lastArmyFood = take;
    if (take >= need) { pl.armyHunger = 0; return; }
    pl.unsupplied.food = true;
    pl.armyHunger = (pl.armyHunger || 0) + 1;
    if (!was.food) this.addLog(`${pl.name}'s army is going hungry: units fight weaker and don't heal.`, pid);
    if (pl.armyHunger >= 3) {
      const u = this.units.filter(u => u.owner === pid && !UNITS[u.type].traits?.includes('settler')).sort((a, b) => UNITS[a.type].cost - UNITS[b.type].cost || a.id - b.id)[0];
      if (u) {
        this.addLog(`A hungry ${UNITS[u.type].name} of ${pl.name} deserted.`, pid, u.idx);
        pl.deserted = (pl.deserted || 0) + 1;
        this.disband(u);
      }
    }
  },
  // ---- sustenance: cities of level 3+ eat (level - 2) food a turn. Connected cities eat from
  // the stockpile; cut-off cities only what they grow themselves. Hungry cities stop growing
  // and grow restless.
  foodDemand(city) {
    if (this.jobsOn?.()) return Math.max(0, -(city.lastFood ?? 0)); // what it must draw from the stockpile
    return Math.max(0, city.level - (this.hasGrand?.(city.owner, 'granaries') ? 3 : 2));
  },
  feedCities(pid) {
    const st = this.stock(pid);
    const conn = this.connectedCities(pid);
    const mine = this.cities.filter(c => c.owner === pid);
    let demand = 0;
    for (const c of mine) if (conn.has(c.id)) demand += this.foodDemand(c);
    const eaten = Math.min(st.food, demand);
    st.food -= eaten;
    const fed = demand ? eaten / demand : 1;
    for (const c of mine) {
      const d = this.foodDemand(c);
      const was = c.hunger || 0;
      if (!d) c.hunger = 0;
      else if (conn.has(c.id)) c.hunger = 1 - fed;
      else c.hunger = Math.max(0, 1 - (this.cityProduction(c).food || 0) / d);
      if (c.hunger > 0.3 && was <= 0.3) this.addLog(`${c.name} is going hungry.`, pid, c.idx);
      if (c.hunger <= 0.3 && was > 0.3) this.addPop(c, 0); // growth resumes
    }
    return eaten;
  },
  // ---- luxuries: each city of level 4+ takes up to 1 of each luxury; each calms it (-1).
  // Larger cities are served first. Level 6+ cities with none grumble.
  supplyLuxuries(pid) {
    const st = this.stock(pid);
    const conn = this.connectedCities(pid);
    const used = {};
    const mine = this.cities.filter(c => c.owner === pid).sort((a, b) => b.level - a.level);
    for (const c of mine) {
      c.lux = [];
      if (c.level < 4 || !conn.has(c.id)) continue;
      for (const k of LUXURIES) if (st[k] > 0) { st[k]--; c.lux.push(k); used[k] = (used[k] || 0) + 1; }
    }
    return used;
  },
  // ---- baskets (jobs economy): each class of each connected city wants goods (CLASS_BASKET).
  // The government's base class is served first; the rest share what is left in proportion to
  // their wants. c.basket records each tier's fill for the city (0..1, null if nothing wanted),
  // averaged over classes by head count and government weight; c.classFill has each class's.
  basketOf(c) {
    const want = {};
    for (const w of Object.values(this.classWants(c))) for (const [k, n] of Object.entries(w)) want[k] = (want[k] || 0) + n;
    return want;
  },
  // the goods of a tier a city lacks (comfort) or gets (luxury), for the unrest breakdown
  basketText(c, tier) {
    const B = c.basket; if (!B) return '';
    const ks = BASKET.filter(b => b.tier === tier && B.want[b.good]).filter(b => tier === 'comfort' ? (B.got[b.good] || 0) < B.want[b.good] - 1e-9 : (B.got[b.good] || 0) > 0);
    return ks.map(b => STRATEGIC[b.good].name.toLowerCase()).join(', ');
  },
  supplyBaskets(pid) {
    const st = this.stock(pid), pl = this.players[pid];
    const conn = this.connectedCities(pid);
    const mine = this.cities.filter(c => c.owner === pid);
    const gov = GOVERNMENTS[this.govOf(pid)], base = gov.base;
    for (const c of mine) this.classTick(c);
    const wants = new Map(mine.map(c => [c, this.classWants(c)]));
    const total = {}, first = {}, used = {}, ratio = {}, rFirst = {}, rRest = {};
    pl.basketCarry = pl.basketCarry || {};
    for (const c of mine) if (conn.has(c.id)) for (const [cls, w] of Object.entries(wants.get(c))) for (const [k, n] of Object.entries(w)) {
      total[k] = (total[k] || 0) + n;
      if (cls === base) first[k] = (first[k] || 0) + n;
    }
    for (const [k, w] of Object.entries(total)) {
      // wants are fractional: the remainder carries to next turn while the realm keeps up
      const due = w + (pl.basketCarry[k] || 0), whole = Math.floor(due + 1e-9);
      if (st[k] >= whole) { st[k] -= whole; pl.basketCarry[k] = due - whole; ratio[k] = rFirst[k] = rRest[k] = 1; if (whole) used[k] = whole; continue; }
      const n = st[k]; st[k] = 0; pl.basketCarry[k] = 0; ratio[k] = n / due; if (n) used[k] = n;
      // short: the government's base takes its share first
      const f = first[k] || 0, toFirst = Math.min(n, f);
      rFirst[k] = f ? toFirst / f : 1;
      rRest[k] = w - f > 1e-9 ? (n - toFirst) / (w - f) : 1;
    }
    for (const k of Object.keys(pl.basketCarry)) if (!total[k]) delete pl.basketCarry[k];
    for (const c of mine) {
      const W = wants.get(c), C = this.classesOf(c), want = {}, got = {};
      const fill = { comfort: [0, 0], luxury: [0, 0] };
      c.classFill = {};
      for (const cls of CLASSES) {
        const r = cls === base ? rFirst : rRest, F = { comfort: [0, 0], luxury: [0, 0] };
        for (const [k, w] of Object.entries(W[cls])) {
          const g = conn.has(c.id) ? w * r[k] : 0;
          want[k] = (want[k] || 0) + w; got[k] = (got[k] || 0) + g;
          if (g > 0) this.markUsed(c, k);
          const t = BASKET.find(b => b.good === k).tier;
          F[t][0] += g; F[t][1] += w;
        }
        const cf = { comfort: F.comfort[1] ? F.comfort[0] / F.comfort[1] : null, luxury: F.luxury[1] ? F.luxury[0] / F.luxury[1] : null };
        c.classFill[cls] = cf;
        const wt = (C[cls] || 0) * gov.w[cls];
        for (const t of ['comfort', 'luxury']) if (cf[t] != null && wt > 0) { fill[t][0] += wt * cf[t]; fill[t][1] += wt; }
      }
      c.lux = [];
      c.basket = {
        want, got,
        comfort: fill.comfort[1] ? fill.comfort[0] / fill.comfort[1] : null,
        luxury: fill.luxury[1] ? fill.luxury[0] / fill.luxury[1] : null,
      };
      // what the city has grown used to: a running average of each tier's fill over about 20 turns.
      // Losing goods hurts while the memory is fresh, then people get used to less.
      const U = (c.usedTo ||= {});
      for (const t of ['comfort', 'luxury']) {
        const now = c.basket[t];
        if (now == null) { delete U[t]; continue; }
        U[t] = U[t] == null ? now : U[t] + (now - U[t]) / USED_TO_TURNS;
      }
      // goods this city makes or digs that it wants and goes short of: the realm took them elsewhere
      c.extracted = BASKET.filter(b => (want[b.good] || 0) > (got[b.good] || 0) + 1e-9 && this.cityMakes(c, b.good)).map(b => b.good);
    }
    // the realm's supply of each basket good, and how long it has gone short (for the AI)
    pl.basketRatio = ratio;
    pl.shortTurns = pl.shortTurns || {};
    for (const b of BASKET) pl.shortTurns[b.good] = total[b.good] && ratio[b.good] < 0.7 ? (pl.shortTurns[b.good] || 0) + 1 : 0;
    this.govTick(pid);
    return used;
  },
  // does this city produce good k itself: from its worked tiles, or with staff in the workshop that makes it
  cityMakes(c, k) {
    if (this.cityProduction(c)[k]) return true;
    const R = RECIPES[k];
    return !!(R && this.staffOf(c, R.building));
  },
  // Everything a tribe uses of a good per turn: army supply, food, luxuries, workshop inputs.
  goodDemand(pid, k) {
    const sn = this.supplyNeed(pid);
    let d = sn[k] || 0;
    for (const [gk, members] of Object.entries(GROUPS)) if (members.includes(k) && this.preferredMember(pid, gk) === k) d += sn[gk] || 0;
    if (k === 'food') { for (const c of this.cities) if (c.owner === pid) d += this.foodDemand(c); d += this.armyFood(pid); }
    if (this.jobsOn?.()) d += this.tileInputDemand(pid, k);
    if (this.jobsOn?.()) { if (BASKET.some(b => b.good === k)) { let w = 0; for (const c of this.cities) if (c.owner === pid) w += this.basketOf(c)[k] || 0; d += Math.ceil(w - 1e-9); } }
    else if (LUXURIES.includes(k)) d += this.cities.filter(c => c.owner === pid && c.level >= 4).length;
    d += this.inputDemand(pid, k);
    return d;
  },
  // Workshop capacity per product for a tribe (connected cities only).
  workshops(pid) {
    const out = {};
    const conn = this.connectedCities(pid);
    for (const [prod, R] of Object.entries(RECIPES)) {
      const cs = this.cities.filter(c => c.owner === pid && conn.has(c.id) && c.buildings.includes(R.building));
      let n = this.jobsOn?.() ? cs.reduce((a, c) => a + (c.jobs?.staff?.[R.building] || 0), 0) : cs.length * R.rate;
      if (this.govIs?.(pid, 'council')) n += Math.floor(n / 3); // a merchant council's workshops make 1 extra per 3 staff // jobs: one conversion per worker
      if (n) out[prod] = n;
    }
    return out;
  },
  process(pid) {
    const st = this.stock(pid), made = {}, used = {};
    for (const [prod, cap] of Object.entries(this.workshops(pid))) {
      const R = RECIPES[prod];
      let n = cap;
      for (const [k, q] of Object.entries(R.inputs)) n = Math.min(n, Math.floor(st[k] / q));
      if (n <= 0) continue;
      for (const [k, q] of Object.entries(R.inputs)) { st[k] -= n * q; used[k] = (used[k] || 0) + n * q; }
      const out = this.jobsOn?.() ? n * (R.jobsOut || 1) : n;
      st[prod] += out;
      made[prod] = out;
      if (this.jobsOn?.()) for (const c of this.cities) if (c.owner === pid && c.jobs?.staff?.[R.building]) for (const k of Object.keys(R.inputs)) this.markUsed(c, k);
    }
    this.players[pid].lastUsed = used;
    return made;
  },
  // How much of a raw input a tribe can use per turn (0 without a workshop).
  inputDemand(pid, k) {
    let d = 0;
    for (const [prod, cap] of Object.entries(this.workshops(pid))) d += cap * (RECIPES[prod].inputs[k] || 0);
    return d;
  },
  goodsText(needs) { return Object.entries(needs || {}).map(([k, n]) => `${n} ${GROUPS[k] ? 'metal' : goodName(k).toLowerCase()}`).join(', '); },
  // stock available for a good or a group of interchangeable goods
  avail(pid, k) { const st = this.stock(pid); return GROUPS[k] ? GROUPS[k].reduce((a, m) => a + st[m], 0) : st[k]; },
  canPay(pid, needs, city) {
    if (!needs) return { ok: true };
    if (city && !this.isConnected(city)) return { ok: false, why: 'Cut off from the capital: no access to the stockpile' };
    for (const [k, n] of Object.entries(needs)) { const a = this.avail(pid, k); if (a < n) return { ok: false, why: `Needs ${n} ${GROUPS[k] ? 'metal (iron or bronze)' : goodName(k).toLowerCase()} (have ${a})` }; }
    return { ok: true };
  },
  pay(pid, needs) {
    const st = this.stock(pid);
    for (const [k, n] of Object.entries(needs || {})) {
      if (!GROUPS[k]) { st[k] -= n; continue; }
      let left = n;
      for (const m of GROUPS[k]) { const take = Math.min(left, st[m]); st[m] -= take; left -= take; }
    }
  },
  // which member of a group a tribe will lean on (for demand and trade)
  preferredMember(pid, gk) { return gk === 'metal' && this.has(pid, 'ironworking') ? 'iron' : GROUPS[gk][GROUPS[gk].length - 1]; },
};
