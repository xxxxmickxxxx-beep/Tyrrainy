// Citizens and jobs (economy option "jobs"). A city's level is its headcount. Each citizen
// works a tile of the city's land (a bare tile gives a little food or labor; an improvement on
// it gives more, often a good) or staffs a building slot. Cities grow from surplus food and
// make labor from what their worked tiles yield. Some tile buildings use a good each turn for a
// higher yield (TILE_INPUTS). A governor assigns the jobs every turn: the city's own needs
// first (no starvation, then growth), then the realm's shortages, then labor and value.
// The player steers with a focus and by pinning jobs; the AI and subjects use the same
// governor. Mixed into Game.prototype. With the "classic" economy none of this runs.
import { STRATEGIC, RECIPES, BUILDINGS, IMPROVEMENTS, TERRAIN, BARE_YIELD, TILE_INPUTS, impYield } from './data.js';
import { CITY_GOOD_CAP } from './economy.js';

// Building slots: workshops run only as fast as they are staffed (1 conversion per worker);
// a Shrine's scholar and a Market's clerk add knowledge or gold on top of the building's own.
export const SLOTS = {
  bronzeworks: { n: 2, job: 'Smith', makes: 'bronze' },
  bloomery: { n: 2, job: 'Smith', makes: 'iron' },
  weaver: { n: 2, job: 'Weaver', makes: 'cloth' },
  toolmaker: { n: 2, job: 'Toolmaker', makes: 'tools' },
  lumbermill: { n: 2, job: 'Sawyer', makes: 'planks' },
  artisans: { n: 2, job: 'Artisan', makes: 'finery' },
  temple: { n: 1, job: 'Scholar', knowledge: 2 },
  market: { n: 1, job: 'Clerk', gold: 2 },
};
// How each focus weighs the kinds of work: food, goods, labor (from tiles), gold and knowledge.
export const FOCUS = {
  balanced: { name: 'Balanced', wFood: 1, wGoods: 1, wLabor: 1, wGold: 0.8, wKnow: 0.8, surplus: 3 },
  growth: { name: 'Growth', wFood: 2, wGoods: 0.7, wLabor: 0.8, wGold: 0.5, wKnow: 0.5, surplus: 6 },
  goods: { name: 'Goods', wFood: 0.8, wGoods: 2, wLabor: 0.8, wGold: 0.5, wKnow: 0.5, surplus: 1 },
  labor: { name: 'Labor', wFood: 0.6, wGoods: 0.6, wLabor: 2, wGold: 0.5, wKnow: 0.5, surplus: 1 },
  gold: { name: 'Gold', wFood: 0.8, wGoods: 0.7, wLabor: 0.8, wGold: 2, wKnow: 1, surplus: 2 },
  knowledge: { name: 'Knowledge', wFood: 0.8, wGoods: 0.7, wLabor: 0.8, wGold: 1, wKnow: 2, surplus: 2 },
};
export const CENTER_FOOD = 3; // the city's own tile feeds three citizens
export const STARVE_TURNS = 3; // turns of hunger before a citizen is lost
export const GROWTH_CAP = { needs: 0.5 }; // share of the size-based growth cap that depends on needs being met

export const jobsMethods = {
  jobsOn() { return this.settings?.economy === 'jobs'; },
  // Each level costs more food than the last, so cities keep growing but slow down.
  // The most food a city can put into growth each turn: its size (a level 7 city up to 7). Half of that depends
  // on needs: comforts met give a quarter, luxuries met a quarter (a tier it doesn't want yet counts as met).
  // Growth focus ignores needs. Food past this goes to the stockpile.
  growthFactor(c) {
    if (c.focus === 'growth') return 1;
    const B = c.basket || {};
    const fill = (t) => B[t] ?? 1;
    return 1 - GROWTH_CAP.needs + GROWTH_CAP.needs * (fill('comfort') + fill('luxury')) / 2;
  },
  growthCap(c) { return Math.max(1, Math.round(c.level * this.growthFactor(c))) + (this.govIs(c.owner, 'assembly') ? 1 : 0); },
  growthNeed(c) { return Math.round(1 + c.level + 0.75 * c.level * c.level); },
  // ---- what a worked tile yields: { food, prod, good, n }. A bare tile gives its terrain's
  // small yield; an improvement keeps the tile's labor and adds food or a good. A food
  // improvement yields the bare food (at least 1, no river) + its quality (improvePop), +1 with
  // a Granary. A tile building with an input (TILE_INPUTS) adds its boost when it was supplied
  // this turn (fed: 'full' or 'sub' for half). Enemy-held or damaged improvements give the bare yield.
  tileOut(c, t, noBoost = false) {
    const tl = this.tiles[t];
    const B = BARE_YIELD[tl.t] || {};
    const river = tl.river && !TERRAIN[tl.t].water ? 1 : 0;
    const out = { food: (B.food || 0) + river, prod: B.prod || 0, good: null, n: 0 };
    const u = this.unitAt(t);
    if (u && u.owner !== tl.owner && this.atWar(u.owner, tl.owner)) return { food: 0, prod: 0, good: null, n: 0 };
    const g = tl.imp ? this.tileYield(t) : null;
    if (!g && tl.imp === 'mine' && this.impWorks(t)) { // a mine with no ore to work digs for the city: +1 labor
      out.prod += 1;
      const fed = tl.fedTurn >= this.turn - 1 ? tl.fed : null;
      if (fed && !noBoost) out.prod += TILE_INPUTS.mine.good * (fed === 'full' ? 1 : 0.5);
      return out;
    }
    if (!g) return out;
    const base = tl.imp === 'bigfarm' ? 'farm' : tl.imp;
    if (g === 'food') {
      out.food = Math.max(1, B.food || 0) + this.improvePop(t, base) + (c?.specialty === 'plains' && c.buildings.includes('granary') ? 1 : 0);
    } else { out.good = g; out.n = 1; }
    const TI = TILE_INPUTS[tl.imp];
    const fed = tl.fedTurn >= this.turn - 1 ? tl.fed : null;
    if (TI && fed && !noBoost) {
      const k = fed === 'full' ? 1 : 0.5;
      if (TI.food) out.food += TI.food * k;
      if (TI.good) out.n += TI.good * k;
    }
    return out;
  },
  tileFood(c, t) { return this.tileOut(c, t).food; },
  // an improvement that is standing, undamaged and not held by an enemy
  impWorks(t) {
    const tl = this.tiles[t];
    if (!tl.imp || tl.damaged || tl.owner < 0) return false;
    const u = this.unitAt(t);
    return !(u && u.owner !== tl.owner && this.atWar(u.owner, tl.owner));
  },
  // Tiles of this city's land a citizen can work now (every tile but the city's own).
  workable(c) {
    return this.cityTiles(c).filter(t => {
      if (t === c.idx) return false;
      const tl = this.tiles[t], u = this.unitAt(t);
      return !(u && u.owner !== tl.owner && this.atWar(u.owner, tl.owner));
    });
  },
  slotsIn(c) { return c.buildings.filter(b => SLOTS[b]); },
  jobs(c) {
    const key = this.jobsKey(c);
    if (!c.jobs || c.jobs.key !== key) this.assignJobs(c);
    return c.jobs;
  },
  jobsKey(c) {
    const w = this.workable(c);
    return `${c.owner}|${c.level}|${c.buildings.join(',')}|${w.join(',')}|${w.map(t => this.tiles[t].imp || '').join(',')}|${c.focus || ''}|${c.pinv || 0}`;
  },
  staffOf(c, b) { return this.jobsOn() ? this.jobs(c).staff[b] || 0 : 0; },
  // citizens with no tile and no slot (only when the city has run out of land): 1 labor each
  laborers(c) {
    if (!this.jobsOn()) return 0;
    const j = this.jobs(c);
    return Math.max(0, c.level - j.tiles.length - Object.values(j.staff).reduce((a, n) => a + n, 0));
  },
  // labor from the city's worked tiles (jobs economy)
  tileLabor(c) { return this.jobs(c).tiles.reduce((a, t) => a + this.tileOut(c, t).prod, 0); },
  // A citizen eats 1; past level 5 a crowded city eats 1 more for every 2 levels.
  foodUse(c) { return Math.max(1, c.level + Math.max(0, Math.floor((c.level - 5) / 2)) - (this.hasGrand?.(c.owner, 'granaries') ? 1 : 0)); },
  cityFood(c) { return CENTER_FOOD + this.jobs(c).tiles.reduce((a, t) => a + this.tileFood(c, t), 0); },
  foodSurplus(c) { return this.cityFood(c) - this.foodUse(c); },

  // ---- what a unit of each kind of work is worth to this tribe now (cached per turn)
  goodValue(pid, k) {
    const key = this.turn + ':' + this.current;
    this._gv = this._gv?.key === key ? this._gv : { key, v: {} };
    const vv = (this._gv.v[pid] ||= {});
    if (vv[k] != null) return vv[k];
    const pl = this.players[pid];
    const st = this.stock(pid), cap = this.stockCap(pid, k);
    const made = (pl.lastProd?.[k] || 0) + (pl.lastMade?.[k] || 0);
    let v;
    if (st[k] >= cap - 1) v = 0.1; // it would only overflow
    else if (this.goodDemand(pid, k) > made && st[k] < 6) v = 1.6; // the realm is short of it
    else if (st[k] < 4) v = 1.3;
    else if (st[k] < cap / 2) v = 1.05;
    else v = 0.7;
    // an input to a workshop the realm has, whose product it is short of, is worth that product
    for (const [prod, R] of Object.entries(RECIPES)) {
      if (!R.inputs[k] || v >= 1.4) continue;
      if (!this.cities.some(c => c.owner === pid && c.buildings.includes(R.building))) continue;
      const pm = (pl.lastMade?.[prod] || 0);
      if (this.goodDemand(pid, prod) > pm && this.stock(pid)[prod] < 6 && st[k] < cap / 2) v = 1.4;
    }
    vv[k] = v;
    return v;
  },
  // Can the realm feed one more worker at this workshop?
  inputsFor(pid, prod) {
    const st = this.stock(pid), pl = this.players[pid];
    return Object.keys(RECIPES[prod].inputs).every(k => st[k] + (pl.lastProd?.[k] || 0) >= 1);
  },
  // Inputs a city's workshops can count on this turn: stock plus last turn's output, less what
  // the realm's other workshops are staffed to use. Keeps the governor from filling workshops
  // that another city's workshop will starve.
  inputBudget(pid, city) {
    const st = this.stock(pid), pl = this.players[pid], b = {};
    for (const R of Object.values(RECIPES)) for (const k of Object.keys(R.inputs)) b[k] ??= st[k] + (pl.lastProd?.[k] || 0) + (pl.lastMade?.[k] || 0);
    for (const c of this.cities) {
      if (c.owner !== pid || c === city || !c.jobs) continue;
      for (const [bd, n] of Object.entries(c.jobs.staff)) {
        const R = SLOTS[bd]?.makes && RECIPES[SLOTS[bd].makes];
        if (R) for (const [k, q] of Object.entries(R.inputs)) b[k] -= n * q;
      }
    }
    return b;
  },

  // ---- the governor
  // What one more citizen on tile t is worth to this city, given its food balance s.
  tileValue(c, t, F, s, laborWorth, goodCount) {
    const o = this.tileOut(c, t);
    let v = o.prod * laborWorth;
    if (s < 0) v += o.food > 0 ? 10 + o.food : 0; // no starvation
    else v += o.food * F.wFood * (s >= F.surplus ? 0.3 : 1);
    if (o.good && (goodCount[o.good] || 0) < (STRATEGIC[o.good].cityCap || CITY_GOOD_CAP)) {
      let gv = this.goodValue(c.owner, o.good) * F.wGoods * o.n;
      if (s < 0) gv *= 0.5;
      v += gv;
    }
    return v;
  },
  assignJobs(c) {
    const F = FOCUS[c.focus] || FOCUS.balanced;
    const pid = c.owner, n = c.level;
    const pins = c.pins || { tiles: [], staff: {} };
    const valid = this.workable(c);
    const tiles = [], staff = {};
    const goodCount = {};
    const add = t => { tiles.push(t); const g = this.tileOut(c, t).good; if (g) goodCount[g] = (goodCount[g] || 0) + 1; };
    this.checkPins(c, valid);
    for (const t of pins.tiles || []) if (tiles.length < n && !tiles.includes(t) && valid.includes(t)) add(t);
    let used = tiles.length;
    for (const [b, k] of Object.entries(pins.staff || {})) {
      if (!SLOTS[b] || !c.buildings.includes(b)) continue;
      const m = Math.min(k, SLOTS[b].n, n - used);
      if (m > 0) { staff[b] = m; used += m; }
    }
    // labor is worth less when the city can't spend it: near its labor cap the surplus is lost
    const fill = (c.labor || 0) / this.capEstimate(c);
    const laborWorth = F.wLabor * (fill >= 0.9 ? 0.25 : fill >= 0.7 ? 0.6 : 1);
    const food = () => CENTER_FOOD + tiles.reduce((a, t) => a + this.tileFood(c, t), 0) - this.foodUse(c);
    const budget = this.inputBudget(pid, c);
    const canFeed = R => Object.entries(R.inputs).every(([k, q]) => budget[k] >= q);
    const feed = R => { for (const [k, q] of Object.entries(R.inputs)) budget[k] -= q; };
    for (const [b, m] of Object.entries(staff)) if (SLOTS[b].makes) for (let i = 0; i < m; i++) feed(RECIPES[SLOTS[b].makes]);
    while (used < n) {
      const s = food();
      let best = null, bestV = -Infinity;
      for (const t of valid) {
        if (tiles.includes(t)) continue;
        const v = this.tileValue(c, t, F, s, laborWorth, goodCount);
        if (v > bestV) { bestV = v; best = { t }; }
      }
      for (const b of this.slotsIn(c)) {
        const S = SLOTS[b];
        if ((staff[b] || 0) >= S.n) continue;
        let v;
        if (S.makes) v = this.inputsFor(pid, S.makes) && canFeed(RECIPES[S.makes]) ? this.goodValue(pid, S.makes) * F.wGoods * Math.max(1.5, RECIPES[S.makes].jobsOut || 1) * 1.1 : -1;
        else v = (S.gold ? S.gold * F.wGold : S.knowledge * F.wKnow) * 0.75;
        if (s < 0) v *= 0.5;
        if (v > bestV) { bestV = v; best = { b }; }
      }
      if (!best) break; // no land and no slot left: the rest are idle hands (1 labor each)
      if (best.t != null) add(best.t);
      else { staff[best.b] = (staff[best.b] || 0) + 1; if (SLOTS[best.b].makes) feed(RECIPES[SLOTS[best.b].makes]); }
      used++;
    }
    c.jobs = { key: this.jobsKey(c), tiles, staff };
    return c.jobs;
  },
  // The city's labor cap from its last job assignment (laborCap itself depends on the assignment).
  capEstimate(c) {
    const j = c.jobs;
    if (!j) return 4 * (2 + c.level);
    const idle = Math.max(0, c.level - j.tiles.length - Object.values(j.staff).reduce((a, n) => a + n, 0));
    return 4 * (2 + idle + j.tiles.reduce((a, t) => a + this.tileOut(c, t).prod, 0) + (c.capital ? 1 : 0));
  },
  reassignAll(pid) { for (const c of this.cities) if (c.owner === pid) this.assignJobs(c); },

  // ---- player steering
  setFocus(c, f) {
    if (!FOCUS[f]) return { ok: false, why: 'Unknown focus' };
    c.focus = f === 'balanced' ? undefined : f;
    this.assignJobs(c);
    return { ok: true };
  },
  // What a citizen on this tile makes now: its food + labor + goods, 0 if it can't be worked.
  tileWorth(c, t, noBoost = false) {
    if (!this.workable(c).includes(t)) return 0;
    const o = this.tileOut(c, t, noBoost);
    return o.food + o.prod + o.n;
  },
  // A placed citizen stays put until the tile stops paying: it is pillaged, occupied by an enemy,
  // lost to another city, or its yield falls below what it was when placed. Then the placement
  // is dropped and the governor takes the citizen back. A yield that rises is remembered.
  checkPins(c, valid = this.workable(c)) {
    const P = c.pins;
    if (!P?.tiles?.length) return;
    P.val = P.val || {};
    const keep = [];
    for (const t of P.tiles) {
      const w = valid.includes(t) ? this.tileWorth(c, t, true) : 0;
      const was = P.val[t] ?? w;
      if (w > 0 && w >= was) { keep.push(t); P.val[t] = w; continue; }
      delete P.val[t];
      const why = w === 0 ? (this.tiles[t].ownerCity !== c.id ? 'the tile now belongs elsewhere' : this.tiles[t].damaged ? 'it was pillaged' : 'it can no longer be worked') : `its yield fell from ${was} to ${w}`;
      this.addLog?.(`${c.name}: a placed citizen was moved off a tile because ${why}.`, c.owner, t);
    }
    if (keep.length !== P.tiles.length) { P.tiles = keep; c.pinv = (c.pinv || 0) + 1; }
  },
  // Place a citizen on a tile, or release one placed there (the governor may still choose it).
  // When every citizen is already placed, the earliest tile placement moves to this tile.
  togglePinTile(c, t) {
    c.pins = c.pins || { tiles: [], staff: {} };
    c.pins.val = c.pins.val || {};
    const i = c.pins.tiles.indexOf(t);
    if (i >= 0) { c.pins.tiles.splice(i, 1); delete c.pins.val[t]; }
    else {
      const w = this.tileWorth(c, t);
      if (!w) return { ok: false, why: 'Nothing to work there' };
      const pinned = c.pins.tiles.length + Object.values(c.pins.staff).reduce((a, k) => a + k, 0);
      if (pinned >= c.level) {
        if (!c.pins.tiles.length) return { ok: false, why: `All ${c.level} citizens are placed in buildings` };
        const old = c.pins.tiles.shift(); delete c.pins.val[old];
      }
      c.pins.tiles.push(t); c.pins.val[t] = this.tileWorth(c, t, true);
    }
    c.pinv = (c.pinv || 0) + 1;
    this.assignJobs(c);
    return { ok: true };
  },
  pinCount(c) { return c.pins ? c.pins.tiles.length + Object.values(c.pins.staff).reduce((a, k) => a + k, 0) : 0; },
  pinStaff(c, b, d) {
    if (!SLOTS[b] || !c.buildings.includes(b)) return { ok: false, why: 'No such building here' };
    c.pins = c.pins || { tiles: [], staff: {} };
    const cur = c.pins.staff[b] || 0;
    // pins are a floor: "+" starts from whoever already works there, so the click always adds someone
    const base = d > 0 ? Math.max(cur, this.staffOf(c, b)) : cur;
    const next = Math.max(0, Math.min(SLOTS[b].n, base + d));
    const pinned = c.pins.tiles.length + Object.values(c.pins.staff).reduce((a, k) => a + k, 0) - cur + next;
    if (pinned > c.level) return { ok: false, why: `All ${c.level} citizens are already pinned` };
    if (next) c.pins.staff[b] = next; else delete c.pins.staff[b];
    c.pinv = (c.pinv || 0) + 1;
    this.assignJobs(c);
    return { ok: true };
  },
  clearPins(c) { c.pins = undefined; c.pinv = (c.pinv || 0) + 1; this.assignJobs(c); return { ok: true }; },
  pinnedTile(c, t) { return !!c.pins?.tiles?.includes(t); },

  // ---- food and growth, replacing feedCities under the jobs economy
  feedAndGrow(pid) {
    const st = this.stock(pid);
    const conn = this.connectedCities(pid);
    const mine = this.cities.filter(c => c.owner === pid);
    const need = [];
    let exported = 0, eaten = 0;
    for (const c of mine) {
      const s = this.foodSurplus(c);
      c.lastFood = s;
      c.exported = 0; c.short = 0; c.drawn = 0;
      if (s > 0) {
        // a third of the surplus goes to the stockpile (half while the army is going hungry)
        const share = c.focus === 'growth' ? 0 : c.focus === 'goods' || this.players[pid].armyHunger ? 2 : 3;
        let ex = conn.has(c.id) && share ? Math.floor(s / share) : 0;
        // only so much food turns into people: past the growth cap (set by how well the city's needs are met)
        // the rest goes to the stockpile, or spoils in a city cut off from it
        const cap = this.growthCap(c);
        const over = Math.max(0, s - ex - cap);
        if (over && conn.has(c.id)) ex += over;
        c.spoiled = conn.has(c.id) ? 0 : over;
        st.food += ex; exported += ex; c.exported = ex;
        c.food = (c.food || 0) + Math.min(s - ex, cap);
      } else if (s < 0) need.push([c, -s]);
    }
    for (const [c, d] of need) {
      const take = conn.has(c.id) ? Math.min(st.food, d) : 0;
      st.food -= take; eaten += take;
      let left = d - take;
      const store = Math.min(c.food || 0, left);
      c.food = (c.food || 0) - store; left -= store;
      c.drawn = take;
      c.short = left;
    }
    this.players[pid].lastFoodExport = exported;
    for (const c of mine) {
      const was = c.hunger || 0;
      const left = (c.lastFood < 0 ? c.short : 0) || 0;
      c.hunger = left ? Math.min(1, left / this.foodUse(c)) : 0;
      if (c.hunger > 0.3 && was <= 0.3) this.addLog(`${c.name} is going hungry.`, pid, c.idx);
      c.starving = c.hunger > 0.3 ? (c.starving || 0) + 1 : 0;
      if (c.starving >= STARVE_TURNS && c.level > 1) {
        c.level--; c.starving = 0; c.food = Math.floor(this.growthNeed(c) / 2);
        this.addLog(`${c.name} starved and shrank to level ${c.level}`, pid, c.idx);
        this.assignJobs(c);
      }
      this.tryGrow(c);
    }
    return eaten;
  },
  tryGrow(c) {
    let grew = false;
    while ((c.food || 0) >= this.growthNeed(c) && !(c.hunger > 0.3)) {
      c.food -= this.growthNeed(c);
      c.level++;
      grew = true;
      if (c.level === 4) this.claimTerritory(c);
    }
    if (grew) {
      this.addLog(`${c.name} grew to level ${c.level}`, c.owner, c.idx);
      this.emit('levelup', c);
      this.assignJobs(c);
    }
  },
  // pop pips under a city's name: progress toward the next level
  growthPips(c) {
    const need = c.level + 1;
    if (!this.jobsOn()) return { need, filled: c.pop };
    return { need, filled: Math.min(need, Math.floor((c.food || 0) / this.growthNeed(c) * need)) };
  },
  // How well a tile building with an input can expect to be supplied: 1 with the wanted good,
  // 0.5 with a substitute, 0 with neither (realm stock plus last turn's making).
  expectFed(pid, imp) {
    const TI = TILE_INPUTS[imp];
    if (!TI) return 0;
    const st = this.stock(pid), pl = this.players[pid];
    const has = k => st[k] + (pl.lastMade?.[k] || 0) + (pl.lastProd?.[k] || 0) >= 1;
    return has(TI.want) ? 1 : TI.subs.some(has) ? 0.5 : 0;
  },
  // How much an improvement would be worth under the jobs economy (for the AI): what it adds
  // over the bare tile, less if no citizen works the tile now.
  improveJobValue(t, k) {
    const tl = this.tiles[t];
    const c = this.cityById(tl.ownerCity);
    if (!c) return 0;
    const I = IMPROVEMENTS[k];
    if (I.consume) return this.improvePop(t, k) * 0.8; // a one-off harvest still feeds growth
    const g = impYield(k, tl.res);
    const B = BARE_YIELD[tl.t] || {};
    if (!g && k === 'mine') return (1 + 0.5 * this.expectFed(c.owner, k)) * 0.5 * (this.jobs(c).tiles.includes(t) ? 1 : 0.5);
    if (!g) return 0;
    const bareFood = (B.food || 0) + (tl.river && !TERRAIN[tl.t].water ? 1 : 0);
    let v;
    const fw = (c.lastFood ?? 0) <= 2 ? 1 : 0.6; // food counts for more where the surplus is thin
    if (I.upgradeOf) v = (TILE_INPUTS[k]?.food || 0) * this.expectFed(c.owner, k) * fw;
    else if (g === 'food') v = Math.max(0, Math.max(1, B.food || 0) + this.improvePop(t, k) + (c.specialty === 'plains' && c.buildings.includes('granary') ? 1 : 0) - bareFood) * fw;
    else v = this.goodValue(c.owner, g) * 0.8 * (1 + 0.5 * this.expectFed(c.owner, k));
    if (!this.jobs(c).tiles.includes(t)) v *= 0.5;
    return v;
  },
};
