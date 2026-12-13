// Building upkeep and building states (jobs economy only). Mixed into Game.prototype.
//  - Every building costs gold each turn: its build cost / 10 (so 5 labor -> 0.5, 9 -> 0.9).
//    Each city carries FREE_PER_CITY of that for nothing, so a few buildings a city cost little.
//  - A workshop or other job building with nobody working it pays half.
//  - Idle (mothballed): no effect, half upkeep. Waking it costs a quarter of its build in labor.
//  - Abandoned: no effect, no upkeep, but it decays: after ABANDON_DECAY turns it is gone.
//    Restoring it before then costs half its build in labor (no goods).
//  - A treasury that can't pay idles buildings: empty job buildings first, then the costliest.
//    Calming buildings are never idled this way (that only feeds the deficit through unrest).
import { BUILDINGS } from './data.js';
import { SLOTS } from './jobs.js';

export const UPKEEP_PER_COST = 1 / 10;
export const FREE_PER_CITY = 1;
export const ABANDON_DECAY = 20;

export const buildingMethods = {
  // gold a turn for one building in this city, as it stands now (active)
  upkeepOf(c, b) {
    const full = BUILDINGS[b].cost * UPKEEP_PER_COST;
    return SLOTS[b] && !this.staffOf(c, b) ? full / 2 : full;
  },
  cityUpkeep(c) {
    if (!this.jobsOn()) return 0;
    let s = 0;
    for (const b of c.buildings) s += this.upkeepOf(c, b);
    for (const b in c.idleB || {}) s += BUILDINGS[b].cost * UPKEEP_PER_COST / 2;
    return s;
  },
  buildingUpkeep(pid) {
    if (!this.jobsOn()) return 0;
    let s = 0;
    for (const c of this.cities) if (c.owner === pid) s += Math.max(0, this.cityUpkeep(c) - FREE_PER_CITY);
    return Math.round(s);
  },
  hasBuilding(c, b) { return c.buildings.includes(b) || !!c.idleB?.[b] || c.ruinB?.[b] != null; },

  idleBuilding(c, b) {
    if (!this.jobsOn() || !c.buildings.includes(b)) return { ok: false, why: 'Not active here' };
    c.buildings = c.buildings.filter(x => x !== b);
    (c.idleB ||= {})[b] = this.turn;
    if (b === 'watchtower') this.updateVision(c.owner);
    return { ok: true };
  },
  wakeCost(b) { return Math.ceil(BUILDINGS[b].cost / 4); },
  canWake(c, b) {
    if (!c.idleB?.[b] && c.ruinB?.[b] == null) return { ok: false, why: 'Not idle here' };
    if (c.owner !== this.current) return { ok: false, why: 'Not your turn' };
    const lim = this.buildBlock(c);
    if (lim) return { ok: false, why: lim };
    return this.workCheck(c, c.idleB?.[b] ? this.wakeCost(b) : this.restoreCost(b));
  },
  wakeBuilding(c, b) {
    const chk = this.canWake(c, b);
    if (!chk.ok) return chk;
    this.payWork(c, chk);
    if (c.idleB?.[b]) delete c.idleB[b]; else delete c.ruinB[b];
    c.buildings.push(b);
    if (b === 'watchtower') this.updateVision(c.owner);
    return { ok: true };
  },
  abandonBuilding(c, b) {
    if (!this.jobsOn()) return { ok: false, why: 'Only with the citizens-and-jobs economy' };
    if (c.buildings.includes(b)) c.buildings = c.buildings.filter(x => x !== b);
    else if (c.idleB?.[b]) delete c.idleB[b];
    else return { ok: false, why: 'Not here' };
    (c.ruinB ||= {})[b] = this.turn;
    if (b === 'watchtower') this.updateVision(c.owner);
    return { ok: true };
  },
  restoreCost(b) { return Math.ceil(BUILDINGS[b].cost / 2); },
  decayLeft(c, b) { return ABANDON_DECAY - (this.turn - c.ruinB[b]); },

  // once a turn, after income: decay ruins, and idle buildings while the treasury is in the red
  buildingTick(pid) {
    if (!this.jobsOn()) return;
    const pl = this.players[pid];
    for (const c of this.cities) if (c.owner === pid && c.ruinB) {
      for (const b in c.ruinB) if (this.decayLeft(c, b) <= 0) {
        delete c.ruinB[b];
        this.addLog(`The abandoned ${BUILDINGS[b].name} in ${c.name} has fallen into ruin`, pid, c.idx);
      }
    }
    if (pl.gold >= 0) return;
    const rank = (c, b) => (SLOTS[b] && !this.staffOf(c, b) ? 0 : 1) * 100 - BUILDINGS[b].cost;
    const all = this.cities.filter(c => c.owner === pid).flatMap(c => c.buildings.filter(b => !BUILDINGS[b].calm).map(b => ({ c, b })))
      .sort((x, y) => rank(x.c, x.b) - rank(y.c, y.b));
    let freed = 0;
    for (const { c, b } of all) {
      if (pl.gold + freed >= 0) break;
      freed += this.upkeepOf(c, b) - BUILDINGS[b].cost * UPKEEP_PER_COST / 2;
      this.idleBuilding(c, b);
      this.addLog(`The treasury is empty: the ${BUILDINGS[b].name} in ${c.name} stands idle`, pid, c.idx);
    }
  },
};
