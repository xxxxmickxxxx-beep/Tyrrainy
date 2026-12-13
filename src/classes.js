// Social classes and governments (jobs economy only). Mixed into Game.prototype.
//  - Every city's citizens fall into three classes, read from their jobs: commoners work tiles,
//    artisans staff city buildings, elites hold a few seats (1 per 5 citizens, +1 in a capital of 3+).
//    The mix follows jobs with a lag (a third of a citizen a turn), so shuffling jobs can't game politics.
//  - Each class wants its own comforts and luxuries (CLASS_BASKET). A city's comfort and luxury fill
//    is the classes' fill averaged by head count and by the weight the government gives each class.
//  - The government serves its supporting class first when goods run short, counts that class's mood
//    for more, and gives a perk. When its supporters stay unhappy it falls to the class with the most
//    weight (head count times discontent), after a few turns of disorder. Elites shut out of power plot.
export const CLASSES = ['commoners', 'artisans', 'elites'];
export const CLASS_NAME = { commoners: 'Commoners', artisans: 'Artisans', elites: 'Elites' };
// per head of the class, per turn, once the city reaches `from`
export const CLASS_BASKET = {
  commoners: [
    { good: 'cloth', tier: 'comfort', from: 3, per: 1 / 8 },
    { good: 'spice', tier: 'luxury', from: 5, per: 1 / 12 },
  ],
  artisans: [
    { good: 'tools', tier: 'comfort', from: 1, per: 1 / 4 },
    { good: 'finery', tier: 'luxury', from: 1, per: 1 / 8 },
  ],
  elites: [
    { good: 'cloth', tier: 'comfort', from: 1, per: 1 / 2 },
    { good: 'bronze', tier: 'comfort', from: 1, per: 1 / 2 },
    { good: 'spice', tier: 'luxury', from: 1, per: 1 / 2 },
    { good: 'finery', tier: 'luxury', from: 1, per: 1 / 2 },
  ],
};
export const GOVERNMENTS = {
  chiefdom: { name: 'Chiefdom', base: 'elites', w: { commoners: 0.5, artisans: 1, elites: 2 },
    perk: 'Each city feeds two soldiers from its own fields instead of one.' },
  council: { name: 'Merchant council', base: 'artisans', w: { commoners: 1, artisans: 2, elites: 1 },
    perk: '+1 trade route, routes carry 8 goods each way, and every 3 workshop staff make 1 extra.' },
  assembly: { name: 'Assembly', base: 'commoners', w: { commoners: 2, artisans: 1, elites: 1 },
    perk: '+1 growth cap and +10% labor in every city; elites resent it (+1 unrest where they sit).' },
};
export const GOV_FALL = { mood: 2.5, turns: 8, coupTurns: 10, disorder: 3, cooldown: 20 };
const LAG = 1 / 3;

export const classMethods = {
  govOf(pid) { return this.players[pid]?.gov || 'chiefdom'; },
  govIs(pid, k) { return this.jobsOn() && this.govOf(pid) === k; },
  // where the jobs say each class should stand now
  classTarget(c) {
    const j = this.jobs(c);
    const art = Math.min(c.level, Object.values(j.staff || {}).reduce((a, n) => a + n, 0));
    const eli = Math.max(0, Math.min(c.level - art, Math.floor(c.level / 5) + (c.capital && c.level >= 3 ? 1 : 0)));
    return { commoners: c.level - art - eli, artisans: art, elites: eli };
  },
  // before a city's first tick, guess from its size alone (reading its jobs here could loop back
  // into the governor, which asks what cities want)
  classesOf(c) {
    if (!c.classes) {
      const eli = Math.max(0, Math.min(c.level, Math.floor(c.level / 5) + (c.capital && c.level >= 3 ? 1 : 0)));
      c.classes = { commoners: c.level - eli, artisans: 0, elites: eli };
    }
    return c.classes;
  },
  // once a turn: artisans and elites drift toward their targets; commoners are whoever is left
  classTick(c) {
    const T = this.classTarget(c), C = this.classesOf(c);
    for (const k of ['artisans', 'elites']) {
      const d = T[k] - C[k];
      C[k] = Math.abs(d) <= LAG ? T[k] : C[k] + Math.sign(d) * LAG;
    }
    const over = C.artisans + C.elites - c.level;
    if (over > 0) { const a = Math.min(C.artisans, over); C.artisans -= a; C.elites = Math.max(0, C.elites - (over - a)); }
    C.commoners = Math.max(0, c.level - C.artisans - C.elites);
  },
  // goods each class of this city wants this turn: { class: { good: n } }
  classWants(c) {
    const C = this.classesOf(c), out = {};
    for (const k of CLASSES) {
      const w = {};
      if (C[k] > 0) for (const b of CLASS_BASKET[k]) if (c.level >= b.from) w[b.good] = (w[b.good] || 0) + C[k] * b.per;
      out[k] = w;
    }
    return out;
  },
  // discontent of one class in a city: short comforts push it up, luxuries pull it down, unrest adds
  classDiscontent(c, k) {
    const F = c.classFill?.[k];
    if (!F) return 0;
    return 2 * (1 - (F.comfort ?? 1)) - 2 * (F.luxury ?? 0) + 0.5 * Math.min(6, c.unrest || 0) + (k === 'elites' && this.govIs(c.owner, 'assembly') ? 1 : 0);
  },
  // realm-wide mood of each class: head-weighted discontent, and head counts
  classMood(pid) {
    const out = {};
    for (const k of CLASSES) out[k] = { n: 0, mood: 0 };
    for (const c of this.cities) if (c.owner === pid) {
      const C = this.classesOf(c);
      for (const k of CLASSES) if (C[k] > 0) { out[k].n += C[k]; out[k].mood += C[k] * this.classDiscontent(c, k); }
    }
    for (const k of CLASSES) out[k].mood = out[k].n ? out[k].mood / out[k].n : 0;
    return out;
  },
  // once a turn after baskets: governments fall when their base stays unhappy; elites shut out plot
  govTick(pid) {
    if (!this.jobsOn()) return;
    const pl = this.players[pid];
    if (!pl.gov) pl.gov = 'chiefdom';
    if (pl.disorder > 0) pl.disorder--;
    // a new regime gets a grace period: no grievance builds up until it ends
    if (pl.govSince != null && this.turn - pl.govSince < GOV_FALL.cooldown) { pl.govUnhappy = 0; pl.elitePlot = 0; return; }
    const M = this.classMood(pid), base = GOVERNMENTS[pl.gov].base;
    pl.govUnhappy = M[base].n && M[base].mood >= GOV_FALL.mood ? (pl.govUnhappy || 0) + 1 : 0;
    pl.elitePlot = base !== 'elites' && M.elites.n >= 1 && M.elites.mood >= GOV_FALL.mood ? (pl.elitePlot || 0) + 1 : 0;
    let next = null, why = '';
    if (pl.govUnhappy >= GOV_FALL.turns) {
      const pick = CLASSES.filter(k => k !== base && M[k].n).map(k => [k, M[k].n * Math.max(0.1, M[k].mood)]).sort((a, b) => b[1] - a[1])[0];
      if (pick) { next = Object.keys(GOVERNMENTS).find(g => GOVERNMENTS[g].base === pick[0]); why = `its ${CLASS_NAME[base].toLowerCase()} lost faith in it`; }
    } else if (pl.elitePlot >= GOV_FALL.coupTurns) { next = 'chiefdom'; why = 'the elites seized power'; }
    if (next) this.changeGov(pid, next, why);
  },
  changeGov(pid, k, why) {
    const pl = this.players[pid], old = this.govOf(pid);
    pl.gov = k; pl.govSince = this.turn; pl.disorder = GOV_FALL.disorder; pl.govUnhappy = 0; pl.elitePlot = 0;
    pl.govChanges = (pl.govChanges || 0) + 1;
    this.addLog(`${pl.name}: the ${GOVERNMENTS[old].name.toLowerCase()} falls${why ? ', as ' + why : ''}. A ${GOVERNMENTS[k].name.toLowerCase()} takes its place.`, pid);
  },
  // deliberate reform: a few turns of disorder, and not again for a while
  canReform(pid, k) {
    if (!this.jobsOn()) return { ok: false, why: 'Only with the citizens-and-jobs economy' };
    if (!GOVERNMENTS[k] || k === this.govOf(pid)) return { ok: false, why: 'Already your government' };
    if (pid !== this.current) return { ok: false, why: 'Not your turn' };
    const since = this.players[pid].govSince;
    if (since != null && this.turn - since < GOV_FALL.cooldown) return { ok: false, why: `Too soon after the last change (turn ${since + GOV_FALL.cooldown})` };
    return { ok: true };
  },
  reform(pid, k) {
    const chk = this.canReform(pid, k);
    if (!chk.ok) return chk;
    const pl = this.players[pid], old = this.govOf(pid);
    pl.gov = k; pl.govSince = this.turn; pl.disorder = GOV_FALL.disorder; pl.govUnhappy = 0; pl.elitePlot = 0;
    pl.govChanges = (pl.govChanges || 0) + 1;
    this.addLog(`${pl.name} reforms its ${GOVERNMENTS[old].name.toLowerCase()} into a ${GOVERNMENTS[k].name.toLowerCase()}.`, pid);
    return { ok: true };
  },
};
