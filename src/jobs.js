// Citizens and jobs (economy option "jobs"). A city's level is its headcount. Each citizen
// works an improved tile, staffs a building slot, or labors. Cities grow from surplus food
// instead of from improvements. A governor assigns the jobs every turn: the city's own needs
// first (no starvation, then growth), then the realm's shortages, then labor and value.
// The player steers with a focus and by pinning jobs; the AI and subjects use the same
// governor. Mixed into Game.prototype. With the "classic" economy none of this runs.
import { STRATEGIC, RECIPES, BUILDINGS, IMPROVEMENTS, impYield } from './data.js';
import { CITY_GOOD_CAP } from './economy.js';

// Building slots: workshops run only as fast as they are staffed (1 conversion per worker);
// a Shrine's scholar and a Market's clerk add knowledge or gold on top of the building's own.
export const SLOTS = {
  bronzeworks: { n: 2, job: 'Smith', makes: 'bronze' },
  bloomery: { n: 2, job: 'Smith', makes: 'iron' },
  weaver: { n: 2, job: 'Weaver', makes: 'cloth' },
  temple: { n: 1, job: 'Scholar', knowledge: 2 },
  market: { n: 1, job: 'Clerk', gold: 2 },
};
// How each focus weighs the kinds of work. The laborer's worth is wLabor; anything the
// governor values lower than that, it leaves to labor.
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

export const jobsMethods = {
  jobsOn() { return this.settings?.economy === 'jobs'; },
  // Each level costs more food than the last, so cities keep growing but slow down.
  growthNeed(c) { return Math.round(1 + c.level + 0.75 * c.level * c.level); },
  // Food a worked tile yields: 1 + the tile's quality (what an improvement used to grant as pop),
  // +1 with a Granary.
  tileFood(c, t) {
    const tl = this.tiles[t];
    if (this.tileYield(t) !== 'food') return 0;
    return 1 + this.improvePop(t, tl.imp) + (c.buildings.includes('granary') ? 1 : 0);
  },
  // Improved tiles in this city's land that yield something now.
  workable(c) { return this.cityTiles(c).filter(t => t !== c.idx && this.tiles[t].imp && this.tileYield(t)); },
  slotsIn(c) { return c.buildings.filter(b => SLOTS[b]); },
  jobs(c) {
    const key = this.jobsKey(c);
    if (!c.jobs || c.jobs.key !== key) this.assignJobs(c);
    return c.jobs;
  },
  jobsKey(c) {
    const w = this.workable(c);
    return `${c.owner}|${c.level}|${c.buildings.length}|${w.join(',')}|${c.focus || ''}|${c.pinv || 0}`;
  },
  staffOf(c, b) { return this.jobsOn() ? this.jobs(c).staff[b] || 0 : 0; },
  laborers(c) {
    if (!this.jobsOn()) return 0;
    const j = this.jobs(c);
    return Math.max(0, c.level - j.tiles.length - Object.values(j.staff).reduce((a, n) => a + n, 0));
  },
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
    const st = this.stock(pid), cap = this.stockCap(pid);
    const made = (pl.lastProd?.[k] || 0) + (pl.lastMade?.[k] || 0);
    let v;
    if (st[k] >= cap - 1) v = 0.1; // it would only overflow
    else if (this.goodDemand(pid, k) > made && st[k] < 6) v = 1.6; // the realm is short of it
    else if (st[k] < 4) v = 1.3;
    else if (st[k] < cap / 2) v = 1.05;
    else v = 0.7;
    vv[k] = v;
    return v;
  },
  // Can the realm feed one more worker at this workshop?
  inputsFor(pid, prod) {
    const st = this.stock(pid), pl = this.players[pid];
    return Object.keys(RECIPES[prod].inputs).every(k => st[k] + (pl.lastProd?.[k] || 0) >= 1);
  },

  // ---- the governor
  assignJobs(c) {
    const F = FOCUS[c.focus] || FOCUS.balanced;
    const pid = c.owner, n = c.level;
    const pins = c.pins || { tiles: [], staff: {} };
    const valid = this.workable(c);
    const tiles = [], staff = {};
    const goodCount = {};
    const add = t => { tiles.push(t); const g = this.tileYield(t); goodCount[g] = (goodCount[g] || 0) + 1; };
    for (const t of pins.tiles || []) if (valid.includes(t) && tiles.length < n && !tiles.includes(t)) add(t);
    let used = tiles.length;
    for (const [b, k] of Object.entries(pins.staff || {})) {
      if (!SLOTS[b] || !c.buildings.includes(b)) continue;
      const m = Math.min(k, SLOTS[b].n, n - used);
      if (m > 0) { staff[b] = m; used += m; }
    }
    const food = () => CENTER_FOOD + tiles.reduce((a, t) => a + this.tileFood(c, t), 0) - this.foodUse(c);
    while (used < n) {
      const s = food();
      let best = null, bestV = F.wLabor; // a laborer is the default job
      for (const t of valid) {
        if (tiles.includes(t)) continue;
        const g = this.tileYield(t);
        let v;
        if (g === 'food') {
          const y = this.tileFood(c, t);
          if (s < 0) v = 10 + y; // no starvation
          else v = y * F.wFood * (s >= F.surplus ? 0.3 : 1);
        } else {
          if ((goodCount[g] || 0) >= (STRATEGIC[g].cityCap || CITY_GOOD_CAP)) continue; // the city can't use more of it
          v = this.goodValue(pid, g) * F.wGoods;
          if (s < 0) v *= 0.5;
        }
        if (v > bestV) { bestV = v; best = { t }; }
      }
      for (const b of this.slotsIn(c)) {
        const S = SLOTS[b];
        if ((staff[b] || 0) >= S.n) continue;
        let v;
        if (S.makes) v = this.inputsFor(pid, S.makes) ? this.goodValue(pid, S.makes) * F.wGoods * 1.1 : 0;
        else v = S.gold ? S.gold * 0.5 * F.wGold : S.knowledge * 0.5 * F.wKnow;
        if (s < 0) v *= 0.5;
        if (v > bestV) { bestV = v; best = { b }; }
      }
      if (!best) break;
      if (best.t != null) add(best.t); else staff[best.b] = (staff[best.b] || 0) + 1;
      used++;
    }
    c.jobs = { key: this.jobsKey(c), tiles, staff };
    return c.jobs;
  },
  reassignAll(pid) { for (const c of this.cities) if (c.owner === pid) this.assignJobs(c); },

  // ---- player steering
  setFocus(c, f) {
    if (!FOCUS[f]) return { ok: false, why: 'Unknown focus' };
    c.focus = f === 'balanced' ? undefined : f;
    this.assignJobs(c);
    return { ok: true };
  },
  // Pin a tile as worked, or unpin it (the governor may still choose it).
  togglePinTile(c, t) {
    c.pins = c.pins || { tiles: [], staff: {} };
    const i = c.pins.tiles.indexOf(t);
    if (i >= 0) c.pins.tiles.splice(i, 1);
    else {
      if (!this.workable(c).includes(t)) return { ok: false, why: 'Nothing to work there' };
      const pinned = c.pins.tiles.length + Object.values(c.pins.staff).reduce((a, k) => a + k, 0);
      if (pinned >= c.level) return { ok: false, why: `All ${c.level} citizens are already pinned` };
      c.pins.tiles.push(t);
    }
    c.pinv = (c.pinv || 0) + 1;
    this.assignJobs(c);
    return { ok: true };
  },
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
        const share = c.focus === 'growth' ? 0 : c.focus === 'goods' ? 2 : 3;
        const ex = conn.has(c.id) && share ? Math.floor(s / share) : 0;
        st.food += ex; exported += ex; c.exported = ex;
        c.food = (c.food || 0) + s - ex;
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
  // How much an improvement would be worth under the jobs economy (for the AI): its job's value
  // if a citizen is free to work it, much less if every citizen already has a tile.
  improveJobValue(t, k) {
    const tl = this.tiles[t];
    const c = this.cityById(tl.ownerCity);
    if (!c) return 0;
    const I = IMPROVEMENTS[k];
    if (I.consume) return this.improvePop(t, k) * 0.8; // a one-off harvest still feeds growth
    const g = impYield(k, tl.res);
    if (!g) return 0;
    let v = g === 'food' ? (1 + this.improvePop(t, k)) * 0.6 : this.goodValue(c.owner, g) * 0.8;
    const spare = c.level + 1 - this.workable(c).length;
    if (spare <= 0) v *= 0.3;
    return v;
  },
};
