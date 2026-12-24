// UI controller: menu, input, panels, turn flow.
import { Game, REVOLT_AT, RIOT_AT, INSURRECTION_AT } from './game.js';
import { runAI, field, bestStep } from './ai.js';
import { Renderer } from './render.js';
import { MAP_SIZES, MAP_TYPES } from './mapgen.js';
import { ROOTS } from './culture.js';
import { PRICE } from './trade.js';
import { SLOTS, FOCUS } from './jobs.js';
import { CLASSES, CLASS_NAME, CLASS_BASKET, GOVERNMENTS, GOV_FALL } from './classes.js';
import { EXTORT_N, EXTORT_TURNS } from './diplomacy.js';
import {
  TERRAIN, SPECIALTY, SPECIALTY_KEYS, KIN_DIST, AFFINITY, UNITS, IMPROVEMENTS, BUILDINGS, WONDERS, TECHS, RESOURCES, TEMPERAMENTS, SUBSIDIES, SENSITIVITY,
  STRATEGIC, GOOD_KEYS, GOOD_DOUBLER, RECIPES, LUXURIES, BASKET, GROUPS, goodName, impYield, GRAND, TILE_INPUTS, BARE_YIELD,
} from './data.js';

// jobs economy: what a worked tile gives, as text ("+2 food, +1 labor, +1 copper")
const num = (n) => Math.round(n * 10) / 10;
function outText(o) {
  const p = [];
  if (o.food) p.push(`+${num(o.food)} food`);
  if (o.prod) p.push(`+${num(o.prod)} labor`);
  if (o.good && o.n) p.push(`+${num(o.n)} ${STRATEGIC[o.good].name.toLowerCase()}`);
  return p.join(', ') || 'nothing';
}
// the name of what stands on a tile: its improvement, or the bare terrain
const tileKind = (t) => game.tiles[t].imp ? IMPROVEMENTS[game.tiles[t].imp].name : 'bare ' + TERRAIN[game.tiles[t].t].name.toLowerCase();
// how a Large Farm or a mine was supplied last turn
function fedText(t) {
  const tl = game.tiles[t], TI = TILE_INPUTS[tl.imp];
  if (!TI || !game.impWorks(t)) return '';
  const want = STRATEGIC[TI.want].name.toLowerCase(), subs = TI.subs.map(k => STRATEGIC[k].name.toLowerCase()).join(' or ');
  const st = tl.fedTurn >= game.turn - 1 ? tl.fed : null;
  const now = st === 'full' ? `<b style="color:#7ddc6a">supplied with ${want}</b>` : st === 'sub' ? `<b style="color:#e0c050">making do with a substitute (half the bonus)</b>` : `<b style="color:#ff9a60">not supplied: base yield only</b>`;
  return `Draws ${want} from the stockpile, 1 a turn (or ${subs} for half the bonus). Last turn: ${now}.`;
}

const $ = (id) => document.getElementById(id);
const SAVE_KEY = 'tyrrainy-save-v1';

let game = null, R = null;
let sel = null; // {kind:'unit'|'city'|'tile', id/idx}
let busy = false;
let watchMode = false;

// ------------------------------------------------------------ menu
function initMenu() {
  for (const [k, v] of Object.entries(MAP_SIZES)) $('optSize').add(new Option(v.label, k, false, k === 'medium'));
  for (const [k, v] of Object.entries(MAP_TYPES)) $('optType').add(new Option(v.label, k));
  for (let n = 2; n <= 10; n++) $('optPlayers').add(new Option(n + ' tribes', n, false, n === 6));
  for (let n = 1; n <= 4; n++) $('optHumans').add(new Option(String(n), n));
  try { if (localStorage.getItem(SAVE_KEY)) $('btnContinue').classList.remove('hidden'); } catch { }
  $('btnStart').onclick = () => startNew(false);
  $('btnWatch').onclick = () => startNew(true);
  $('btnContinue').onclick = () => {
    try {
      const g = Game.deserialize(localStorage.getItem(SAVE_KEY));
      watchMode = false;
      boot(g);
    } catch (e) { console.error(e); toast('Save could not be loaded'); }
  };
  $('btnHow').onclick = showHelp;
}

function startNew(watch) {
  watchMode = watch;
  const opts = {
    size: $('optSize').value,
    mapType: $('optType').value,
    wrap: $('optWrap').value !== 'flat',
    players: +$('optPlayers').value,
    humans: watch ? 0 : Math.min(+$('optHumans').value, +$('optPlayers').value),
    turnLimit: +$('optTurns').value,
    rebelControl: watch ? 'ai' : $('optRebels').value,
    techUpkeep: $('optUpkeep').value !== 'off',
    economy: $('optEconomy').value,
    seed: $('optSeed').value.trim() || undefined,
  };
  const g = Game.create(opts);
  boot(g);
}

function boot(g) {
  game = g;
  $('menu').classList.add('hidden');
  for (const id of ['topbar', 'log', 'minimap', 'btnEnd', 'btnNext']) $(id).classList.remove('hidden');
  if (!R) {
    R = new Renderer($('map'), game);
    initInput();
    requestAnimationFrame(loop);
  } else { R.game = game; }
  R.revealAll = watchMode;
  game.listeners = [onEvent];
  $('log').innerHTML = '';
  $('log').style.visibility = 'hidden';
  sel = null;
  beginTurnUI();
}

// ------------------------------------------------------------ main loop
let lastMini = 0;
function loop(t) {
  if (R && game && R.dirty) {
    R.draw();
    if (t - lastMini > 250) { R.drawMinimap($('minimap')); lastMini = t; }
  }
  requestAnimationFrame(loop);
}

function onEvent(type, d) {
  if (!R) return;
  const viewer = R.viewer;
  const visible = (i) => watchMode || (i != null && game.players[viewer]._vis?.[i]);
  if (type === 'log') {
    if (d.pid === viewer || visible(d.idx) || (d.idx == null && d.pid != null && game.hasMet(viewer, d.pid)) || d.idx == null && /learned|fallen|wins|rally|coalition/.test(d.msg) && (d.pid === viewer || /fallen|wins|rally|coalition/.test(d.msg))) addLog(d.msg, d.pid, d.idx);
  } else if (type === 'attack') {
    if (visible(d.to) || visible(d.from)) {
      R.addAnim({ type: 'shot', from: d.from, to: d.to, dur: 300 });
      R.addAnim({ type: 'text', idx: d.to, text: '-' + d.dmg, color: '#ff7060', dur: 1100 });
      R.addAnim({ type: 'flash', idx: d.to, dur: 350 });
      if (d.ret) R.addAnim({ type: 'text', idx: d.from, text: '-' + d.ret, color: '#ffb060', dur: 1100 });
    }
  } else if (type === 'move') {
    if (visible(d.to) || visible(d.from)) R.addAnim({ type: 'move', uid: d.u.id, from: d.from, dur: 180 });
  } else if (type === 'levelup') {
    if (d.owner === viewer) R.addAnim({ type: 'text', idx: d.idx, text: 'Level ' + d.level + '!', color: '#9f9', dur: 1500 });
  } else if (type === 'win') {
    setTimeout(showWin, 400);
  } else if (type === 'diplo') {
    if (d.b === viewer && d.type === 'war') toast(`${game.players[d.a].name} has declared war on you!`);
  } else if (type === 'contact') {
    if (d.a === viewer && game.players[viewer].human) toast(`You have met the ${game.players[d.b].name}. Open Diplomacy (D) to deal with them.`);
  } else if (type === 'razeChoice') {
    if (game.players[d.pid].human && d.pid === R.viewer) setTimeout(() => showRazeChoice(d.city), 250);
  } else if (type === 'revolt') {
    if (d.old === viewer) toast(`${d.city.name} has revolted and joined the ${game.players[d.city.owner].name}!`);
  } else if (type === 'rebellion') {
    if (d.from === viewer) toast(`Rebellion! The ${game.players[d.pid].name} rise in ${d.city.name}.`);
  } else if (type === 'adopt') {
    if (game.players[d.from].human) setTimeout(() => toast(`Your tribe has fallen — you now lead the ${game.players[d.to].name}!`), 50);
  } else if (type === 'coalition') {
    toast(d.leader === viewer ? `The other tribes are uniting against you!` : `The tribes rally against ${game.players[d.leader].name}.`);
  } else if (type === 'wonder') {
    toast(`${game.players[d.city.owner].name} completed the ${WONDERS[d.w].name}!`);
  } else if (type === 'improve') {
    if (game.tiles[d.idx].owner === viewer && game.players[viewer].human && !game.jobsOn()) R.addAnim({ type: 'text', idx: d.idx, text: '+pop', color: '#9f9', dur: 900 });
  }
  R.dirty = true;
}

function addLog(msg, pid, idx) {
  const el = document.createElement('div');
  const col = pid != null && game.players[pid] ? game.players[pid].color : '#ccc';
  el.innerHTML = `<span class="dim">T${game.turn}</span> <span style="color:${col}">●</span> ${esc(msg)}`;
  if (idx != null) el.onclick = () => { R.centerOn(idx); };
  const log = $('log');
  log.appendChild(el);
  log.style.visibility = 'visible';
  while (log.children.length > 80) log.firstChild.remove();
  log.scrollTop = log.scrollHeight;
}

function cultureChip(cul) { return `<span class="chip" style="background:${cul.color};border-color:${cul.color2 || '#111'}"></span>`; }
function peopleLine(c) {
  const cul = game.cultures?.[c.culture];
  if (!cul) return '';
  const R = game.players[c.owner].culture;
  const label = game.peopleLabel(c);
  let note = '';
  if (!game.related(cul.id, R)) note = ` — a subject people, ${game.players[c.owner].name} rule. Unrest bites harder until they integrate.`;
  else if (cul.id !== R) note = ` — a regional offshoot of ${esc(game.cultures[game.cultureFamily(cul.id)].name)}. Slightly more sensitive to unrest.`;
  return `<div class="row"><span>People</span><span>${cultureChip(cul)}<b>${esc(label)}</b></span></div>${note ? `<div class="desc">${note}</div>` : ''}`;
}

// Construction costs labor (⚒) from the working city; a shortfall can be hurried with gold.
function workLabel(cost, chk) {
  const w = chk?.work || chk || {};
  if (w.hurried) return `⚒${cost} <span style="color:#f0c040">(hurry ◉${w.gold})</span>`;
  if (w.hurryGold && !w.ok) return `⚒${cost} <span class="dim">(◉${w.hurryGold})</span>`;
  return `⚒${cost}`;
}

function chip(p) { return `<span class="chip" style="background:${p.color};border-color:${p.color2 || '#111'}"></span>`; }

function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

let toastT = 0;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), 2200);
}

// ------------------------------------------------------------ turn flow
let lastHuman = -1;
function beginTurnUI() {
  if (game.winner) { refreshAll(); return; }
  const pl = game.players[game.current];
  if (!pl.alive) { game.endTurn(); beginTurnUI(); return; }
  if (!pl.human) { runAITurns(); return; }
  const humans = game.players.filter(p => p.human && p.alive).length;
  R.viewer = pl.id;
  game.updateVision(pl.id);
  if (humans > 1 && lastHuman !== pl.id) {
    $('passTitle').textContent = `${pl.name}'s turn`;
    $('passTitle').style.color = pl.color;
    $('pass').classList.remove('hidden');
    $('btnPass').onclick = () => { $('pass').classList.add('hidden'); focusTurn(pl); };
  } else focusTurn(pl);
  lastHuman = pl.id;
  try { localStorage.setItem(SAVE_KEY, game.serialize()); } catch { }
}

function stepGoto(u) {
  if (u.goto == null || u.mvLeft <= 0) return;
  if (u.idx === u.goto) { u.goto = null; return; }
  if (game.zocSet(u.owner).has(u.idx)) { u.goto = null; return; } // enemy adjacent: stop and let the player decide
  const dist = field(game, u.goto, u, new Map());
  const step = bestStep(game, u, dist, false);
  if (step == null) { u.goto = null; return; }
  game.moveUnit(u, step);
  if (u.idx === u.goto) u.goto = null;
}

function forgetOptions(pid) {
  return game.forgettable(pid).map(t => ({ t, up: game.techUpkeepOf(pid, t), use: game.techUse(pid, t) })).sort((a, b) => a.use - b.use || b.up - a.up);
}
function showForget(pl) {
  const opts = forgetOptions(pl.id);
  const left = 3 - (game.turn - pl.mustForget.since);
  let h = `<h2>Learning is in decline</h2><p>Your scholars can't sustain everything ${esc(pl.name)} knows. Choose one technology to let go. Only knowledge nothing else depends on can be dropped. What you've already built keeps working; you just can't make new things that need it. A forgotten tech is cheaper to relearn (50%, or 25% if a trade partner knows it). ${left > 0 ? `If you don't choose within ${left} turn${left > 1 ? 's' : ''}, the least-used one fades on its own.` : ''}</p><div class="opts" style="display:grid;grid-template-columns:1fr 1fr;gap:6px">`;
  for (const o of opts) h += `<button data-forget="${o.t}">${TECHS[o.t].name}<small>saves ${o.up.toFixed(1)} ✦/turn · ${o.use ? 'in use' : 'unused'}</small></button>`;
  h += `</div><p><button id="btnLater">Decide later</button></p>`;
  openModal(h);
  $('modalBody').querySelectorAll('[data-forget]').forEach(b => b.onclick = () => { game.forgetTech(pl.id, b.dataset.forget, true); closeModal(); refreshAll(); setTimeout(() => showOffers(pl), 50); });
  $('btnLater').onclick = () => { closeModal(); setTimeout(() => showOffers(pl), 50); };
}

function showOffers(pl) {
  const o = (game.offers || []).find(x => x.to === pl.id);
  if (!o) return;
  const from = game.players[o.from];
  const what = { peace: 'peace', alliance: 'an alliance', route: 'a trade route', vassal: 'terms: submit as their tributary', protect: 'to become your tributary in exchange for protection' }[o.type];
  let extra = '';
  if (o.type === 'vassal') extra = `<p>You would keep your cities and people, but pay ${Math.round(25)}% of your gold income and your surplus goods as tribute, and follow their wars and peace. Refusing means the war goes on.</p>`;
  if (o.type === 'protect') extra = `<p>They would pay you tribute and follow your wars. You would join their current wars: ${game.warsOf(o.from).map(e => esc(game.players[e].name)).join(', ') || 'none'}.</p>`;
  if (o.type === 'terms' || o.type === 'arbitrate') {
    const what2 = o.type === 'terms' ? `demand new terms: ${termsText(o.terms)}` : `order you to make peace with the ${esc(game.players[o.a === pl.id ? o.b : o.a].name)}`;
    const pact = game.vassalRel(pl.id)?.pact ? ` Your fellow conspirators (${game.pactOf(o.from).filter(m => m !== pl.id).map(m => esc(game.players[m].name)).join(', ') || 'none'}) would rise with you.` : '';
    openModal(`<h2>${chip(from)} ${esc(from.name)} ${what2}</h2><p>Your liberty desire would rise by ${o.spike}. <b>Refusing means war</b> with your overlord.${pact}</p><p><button class="primary" id="btnAcc">Submit</button> <button id="btnDec" style="background:#5a2020">Refuse and rise up</button></p>`);
    const done2 = (yes) => { const r = game.answerOffer(o, yes); if (!r.ok) toast(r.why); closeModal(); refreshAll(); setTimeout(() => showOffers(pl), 50); };
    $('btnAcc').onclick = () => done2(true);
    $('btnDec').onclick = () => done2(false);
    return;
  }
  if (o.type === 'extort') {
    const gname = STRATEGIC[o.good].name.toLowerCase();
    openModal(`<h2>${chip(from)} ${esc(from.name)} demand ${gname}</h2><p>Their cities are short of ${gname}, and they want ${EXTORT_N} a turn from you for ${EXTORT_TURNS} turns, free. They are much stronger than you and your allies. If you refuse, they may go to war over it.</p><p><button class="primary" id="btnAcc">Pay</button> <button id="btnDec" style="background:#5a2020">Refuse</button></p>`);
    const done3 = (yes) => { const r = game.answerOffer(o, yes); if (!r.ok) toast(r.why); closeModal(); refreshAll(); setTimeout(() => showOffers(pl), 50); };
    $('btnAcc').onclick = () => done3(true);
    $('btnDec').onclick = () => done3(false);
    return;
  }
  if (o.type === 'route') {
    const gn = game.routeGain(pl.id, o.from);
    extra = `<p>Right now you could buy about ${gn.buy} and sell about ${gn.sell} units of goods per turn along it. Upkeep and tolls depend on its length and path.</p>`;
  }
  openModal(`<h2>${chip(from)} ${esc(from.name)} offer ${what}</h2>${extra}<p><button class="primary" id="btnAcc">Accept</button> <button id="btnDec">Decline</button></p>`);
  const done = (yes) => { $('btnAcc').onclick = $('btnDec').onclick = null; const r = game.answerOffer(o, yes); if (!r.ok) toast(r.why); closeModal(); refreshAll(); setTimeout(() => showOffers(pl), 50); };
  $('btnAcc').onclick = () => done(true);
  $('btnDec').onclick = () => done(false);
}

function focusTurn(pl) {
  sel = null;
  setTimeout(() => { if (pl.mustForget) showForget(pl); else showOffers(pl); }, 300);
  for (const u of game.units.filter(u => u.owner === pl.id && u.goto != null)) stepGoto(u);
  const cap = game.cities.find(c => c.owner === pl.id && c.capital) || game.cities.find(c => c.owner === pl.id);
  if (game.turn === 1 || !R._centered?.[pl.id]) {
    if (cap) R.centerOn(cap.idx);
    R._centered = R._centered || {}; R._centered[pl.id] = true;
  }
  if (game.turn === 1 && game.players.filter(p => p.human).length >= 1) {
    const home = SPECIALTY[pl.home];
    toast(`You lead the ${pl.name}, a ${home.name} people. Cities on ${home.name.toLowerCase()} land thrive for you.`);
  }
  refreshAll();
}

function runAITurns() {
  busy = true;
  refreshAll();
  const step = () => {
    if (game.winner) { busy = false; refreshAll(); return; }
    const pl = game.players[game.current];
    if (pl.human && pl.alive) { busy = false; beginTurnUI(); return; }
    if (watchMode) R.viewer = pl.id;
    try { runAI(game, pl.id); } catch (e) { console.error('AI error', e); }
    game.endTurn();
    R.dirty = true;
    if (watchMode) updateTopbar();
    setTimeout(step, watchMode ? 120 : 15);
  };
  setTimeout(step, 30);
}

function endTurn() {
  if (busy || !game || game.winner) return;
  if (!game.players[game.current].human) return;
  sel = null; R.highlights.clear(); R.selected = null; R.selKind = null;
  game.endTurn();
  beginTurnUI();
}

// ------------------------------------------------------------ input
function initInput() {
  const cv = $('map');
  const pointers = new Map();
  let drag = null, pinch = null;
  cv.addEventListener('pointerdown', (e) => {
    cv.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), size: R.size };
      drag = null;
    } else drag = { x: e.clientX, y: e.clientY, cx: R.camX, cy: R.camY, moved: false, button: e.button };
  });
  cv.addEventListener('pointermove', (e) => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      R.zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, (pinch.size * d / pinch.d) / R.size);
      return;
    }
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 6) drag.moved = true;
      if (drag.moved) { R.camX = drag.cx - dx; R.camY = drag.cy - dy; R.clampCam(); R.dirty = true; }
    } else if (game) {
      const t = R.screenToTile(e.clientX, e.clientY);
      if (t !== R.hover) { R.hover = t; R.hoverLabel = hoverLabel(t); R.dirty = true; }
    }
  });
  const up = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (drag && !drag.moved && pointers.size === 0) {
      if (drag.button === 2) { deselect(); }
      else onTileClick(R.screenToTile(e.clientX, e.clientY));
    }
    if (pointers.size === 0) drag = null;
  };
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', up);
  cv.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && R.hover != null) { R.hover = null; R.hoverLabel = null; R.dirty = true; } });
  cv.addEventListener('contextmenu', (e) => e.preventDefault());
  cv.addEventListener('wheel', (e) => { e.preventDefault(); R.zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.12 : 1 / 1.12); }, { passive: false });
  window.addEventListener('resize', () => { R.resize(); });
  $('minimap').addEventListener('pointerdown', (e) => {
    const r = $('minimap').getBoundingClientRect();
    const [ww, wh] = R.worldSize();
    R.camX = (e.clientX - r.left) / r.width * ww - R.vw / 2;
    R.camY = (e.clientY - r.top) / r.height * wh - R.vh / 2;
    R.clampCam(); R.dirty = true;
  });
  window.addEventListener('keydown', (e) => {
    if (!game || e.target.tagName === 'INPUT') return;
    if (!$('modal').classList.contains('hidden')) { if (e.key === 'Escape') closeModal(); return; }
    const pan = 60;
    if (e.key === 'Enter' || e.key === 'e' || e.key === 'E') endTurn();
    else if (e.key === ' ') { e.preventDefault(); nextUnit(); }
    else if (e.key === 'Escape') deselect();
    else if (e.key === 't' || e.key === 'T') showTech();
    else if (e.key === 'd' || e.key === 'D') showDiplomacy();
    else if (e.key === 'g' || e.key === 'G') showGoods();
    else if (e.key === 'o' || e.key === 'O') showGov();
    else if (e.key === 'p' || e.key === 'P') showChains();
    else if (e.key === 'y' || e.key === 'Y') { $('mapYields').checked = !$('mapYields').checked; R.showYields = $('mapYields').checked; R.dirty = true; }
    else if (e.key === 'l' || e.key === 'L') { $('mapLabels').checked = !$('mapLabels').checked; R.showLabels = $('mapLabels').checked; R.dirty = true; }
    else if (e.key === 'm' || e.key === 'M') { const o = [...$('mapMode').options].map(x => x.value); setMapMode(o[(o.indexOf(R.mapMode) + 1) % o.length]); }
    else if (e.key === 's' || e.key === 'S') { const u = selUnit(); if (u && u.type === 'settler') doSettle(u); }
    else if (e.key === 'ArrowLeft') { R.camX -= pan; R.dirty = true; }
    else if (e.key === 'ArrowRight') { R.camX += pan; R.dirty = true; }
    else if (e.key === 'ArrowUp') { R.camY -= pan; R.dirty = true; }
    else if (e.key === 'ArrowDown') { R.camY += pan; R.dirty = true; }
    else if (e.key === '+' || e.key === '=') R.zoomAt(R.vw / 2, R.vh / 2, 1.15);
    else if (e.key === '-') R.zoomAt(R.vw / 2, R.vh / 2, 1 / 1.15);
  });
  $('btnEnd').onclick = endTurn;
  $('btnNext').onclick = nextUnit;
  $('btnTech').onclick = showTech;
  $('mapMode').onchange = () => setMapMode($('mapMode').value);
  $('mapLabels').onchange = () => { R.showLabels = $('mapLabels').checked; R.dirty = true; };
  $('mapYields').onchange = () => { R.showYields = $('mapYields').checked; R.dirty = true; };
  $('btnTribes').onclick = showTribes;
  $('tribeHome').onclick = showGov;
  $('btnDiplo').onclick = showDiplomacy;
  $('goodsBar').onclick = showGoods;
  $('knowStat').onclick = showTech;
  $('btnHelp').onclick = showHelp;
  $('btnMenu').onclick = showLeave;
  $('modalClose').onclick = closeModal;
  $('modal').onclick = (e) => { if (e.target.id === 'modal') closeModal(); };
}

function hoverLabel(t) {
  const u = selUnit();
  if (t == null || !u || !myTurn() || u.owner !== R.viewer) return null;
  if (R.highlights.get(t) === 'attack') {
    const d = game.unitAt(t);
    if (!d) return null;
    const { dmg, ret } = game.combatPreview(u, d);
    return dmg >= d.hp ? `Attack: kills ${UNITS[d.type].name}` : `Attack: deal ${dmg} (${d.hp}→${d.hp - dmg})\nTake ${ret}${ret >= u.hp ? ' — DIES' : ''}`;
  }
  if (!R.highlights.has(t) && game.players[R.viewer].explored[t] && t !== u.idx) return 'Click: set move order';
  return null;
}

const LEGENDS = {
  trade: () => GOOD_KEYS.map(k => `<span class="sw" style="background:${STRATEGIC[k].color};border-radius:6px"></span>${STRATEGIC[k].name}`).join('') + '<br><span class="dim">Dots mark producing deposits. Dashed lines are trade routes in both partners\' colours. <b style="color:#ff3a2a">!</b> raided last turn, <b>×</b> blocked.</span>',
  political: () => 'Tribe colours. Stripes: a tributary, striped in its overlord\'s colour. Grey: unclaimed land.',
  culture: () => 'Each colour is a people. Offshoots share a hue family with the people they split from. <b>Solid</b>: a tribe\'s own people or a regional offshoot. <b>Thick stripes</b>: a people (base colour) ruled by another tribe (stripe colour). <b>Thin dark lines</b>: own people on foreign or alien land.',
  specialty: () => Object.values(SPECIALTY).map(s => `<span class="sw" style="background:${s.color}"></span>${s.name}`).join('') + '<br><span class="dim">Unclaimed land is shown dimmed in the type a city founded there would get.</span>',
  unrest: () => [['#4caf50', 'Content'], ['#c8c840', 'Calming'], ['#f09030', 'Restless'], ['#e04030', 'Rioting'], ['#901818', 'Insurrection']].map(([c, n]) => `<span class="sw" style="background:${c}"></span>${n}`).join('') + '<br><span class="dim">Blue lines: subsidies (denser = higher tier). Only your own cities are shown.</span>',
};
function setMapMode(m) {
  R.mapMode = m;
  $('mapMode').value = m;
  const L = LEGENDS[m];
  $('legend').classList.toggle('hidden', !L);
  if (L) $('legend').innerHTML = L();
  R.dirty = true; lastMini = 0;
}

function myTurn() { return game && !busy && !game.winner && game.players[game.current].human && game.current === R.viewer; }
function selUnit() { return sel?.kind === 'unit' ? game.unitById(sel.id) : null; }

function deselect() { sel = null; R.selected = null; R.selKind = null; R.highlights.clear(); R.gotoMarks = null; R.hoverLabel = null; refreshPanel(); R.dirty = true; }

function onTileClick(i) {
  if (i == null || !game) return;
  const pid = R.viewer;
  const pl = game.players[pid];
  if (!watchMode && !pl.explored[i]) { deselect(); return; }
  if (R.showYields && game.jobsOn() && sel?.kind === 'city' && myTurn()) {
    const c = game.cityById(sel.id);
    if (c && c.owner === pid && i !== c.idx && game.tiles[i].ownerCity === c.id) {
      if (game.workable(c).includes(i) || game.pinnedTile(c, i)) {
        const r = game.togglePinTile(c, i);
        if (!r.ok) toast(r.why);
        refreshAll(); R.dirty = true;
      } else toast(`${c.name} has nothing to work there: improve the tile first`);
      return;
    }
  }
  const u = selUnit();
  if (u && myTurn() && u.owner === pid) {
    const h = R.highlights.get(i);
    if (h === 'attack') {
      const res = game.attack(u, i);
      afterAction(u, res);
      return;
    }
    if (h === 'move' || h === 'capture') {
      u.goto = null;
      const res = game.moveUnit(u, i);
      afterAction(u, res);
      return;
    }
    if (!h && i !== u.idx && !game.unitAt(i) && sel.kind === 'unit') {
      const dist = field(game, i, u, new Map());
      if (dist[u.idx] !== Infinity) {
        u.goto = i;
        stepGoto(u);
        toast('Move order set — the unit will continue next turns');
        afterAction(u, { ok: true });
        return;
      }
      toast('No path there');
    }
  }
  // selection cycling: unit -> city -> tile
  const unit = game.unitAt(i);
  const city = game.cityAt(i);
  const unitVisible = unit && (watchMode || (game.visibleTo(pid, i) && !game.isHiddenFrom(unit, pid)));
  // a city's own garrison rides on the city plate, so the city comes first, then the garrison
  const garrisoned = city && unitVisible && unit.owner === city.owner;
  if (sel && sel.idx === i && garrisoned) {
    if (sel.kind === 'city') return select({ kind: 'unit', id: unit.id, idx: i });
    if (sel.kind === 'unit') return select({ kind: 'tile', idx: i });
    return select({ kind: 'city', id: city.id, idx: i });
  }
  if (sel && sel.idx === i) {
    if (sel.kind === 'unit' && city) return select({ kind: 'city', id: city.id, idx: i });
    if (sel.kind === 'unit' || sel.kind === 'city') return select({ kind: 'tile', idx: i });
    if (sel.kind === 'tile' && unitVisible) return select({ kind: 'unit', id: unit.id, idx: i });
    if (sel.kind === 'tile' && city) return select({ kind: 'city', id: city.id, idx: i });
  }
  if (unitVisible && !garrisoned) return select({ kind: 'unit', id: unit.id, idx: i });
  if (city) return select({ kind: 'city', id: city.id, idx: i });
  select({ kind: 'tile', idx: i });
}

function afterAction(u, res) {
  if (!res.ok) { toast(res.why || 'Not possible'); return; }
  // units that are done for the turn are deselected automatically
  const spent = game.units.includes(u) && u.mvLeft <= 0 && game.attackTargets(u).length === 0 && !(u.type === 'settler' && game.canSettle(u).ok);
  if (game.units.includes(u) && !spent) select({ kind: 'unit', id: u.id, idx: u.idx });
  else deselect();
  refreshAll();
  if (game.winner) showWin();
}

function select(s) {
  sel = s;
  R.selected = s.idx;
  R.selKind = s.kind;
  R.highlights.clear();
  if (s.kind === 'unit') {
    const u = game.unitById(s.id);
    if (u && u.owner === R.viewer && myTurn()) {
      for (const [i] of game.reachable(u)) {
        const c = game.cityAt(i);
        R.highlights.set(i, c && c.owner !== u.owner ? 'capture' : 'move');
      }
      for (const t of game.attackTargets(u)) R.highlights.set(t, 'attack');
      if (u.type === 'settler') {
        for (const t of game.within(u.idx, 4)) if (!R.highlights.has(t) && game.players[u.owner].explored[t] && game.canFoundAt(u.owner, t).ok) R.highlights.set(t, 'site');
      }
    }
  }
  R.gotoMarks = null;
  if (s.kind === 'unit') { const u = game.unitById(s.id); if (u && u.goto != null) R.gotoMarks = [u.goto]; }
  refreshPanel();
  R.dirty = true;
}

function nextUnit() {
  if (!myTurn()) return;
  const mine = game.units.filter(u => u.owner === R.viewer && u.goto == null && (u.mvLeft > 0 || game.attackTargets(u).length > 0));
  if (!mine.length) { toast('All units have acted'); return; }
  const cur = selUnit();
  let k = cur ? mine.indexOf(cur) + 1 : 0;
  const u = mine[k % mine.length];
  R.centerOn(u.idx);
  select({ kind: 'unit', id: u.id, idx: u.idx });
}

function doSettle(u) {
  const r = game.settle(u);
  if (!r.ok) { toast(r.why); return; }
  select({ kind: 'city', id: r.city.id, idx: r.city.idx });
  refreshAll();
}

// ------------------------------------------------------------ panels
function refreshAll() { updateTopbar(); refreshPanel(); R.dirty = true; }

function goodsBarHTML(pid) {
  const pl = game.players[pid];
  const st = game.stock(pid), prod = pl.lastProd || game.production(pid), need = game.supplyNeed(pid), un = pl.unsupplied || {};
  return GOOD_KEYS.filter(k => st[k] || prod[k] || pl.lastMade?.[k] || game.goodDemand(pid, k) || un[k]).map(k => {
    const ate = k === 'food' ? (pl.lastEaten || 0) : (pl.lastLux?.[k] || 0);
    const net = (prod[k] || 0) + (pl.lastMade?.[k] || 0) - (pl.lastUsed?.[k] || 0) - (need[k] || 0) - ate;
    return `<span class="g ${un[k] ? 'short' : ''}" title="${STRATEGIC[k].name}: ${st[k]} in stock, ${net >= 0 ? '+' : ''}${net} per turn"><i style="background:${STRATEGIC[k].color}"></i>${STRATEGIC[k].short} <b>${st[k]}</b><span class="dim">${net >= 0 ? '+' : ''}${net}</span></span>`;
  }).join('');
}

function updateTopbar() {
  const pl = game.players[R.viewer];
  $('goodsBar').innerHTML = goodsBarHTML(pl.id);
  $('know').textContent = Math.floor(pl.knowledge || 0);
  const kNet = (pl.lastKnowledge ?? game.knowledgeRate(pl.id).total) - game.techUpkeep(pl.id);
  $('knowRate').textContent = `(${kNet >= 0 ? '+' : ''}${kNet.toFixed(1)}${pl.decline > 0 ? `, decline ${Math.round(pl.decline)}/10` : ''}${pl.darkAge ? ', DARK AGE' : ''})`;
  $('knowRate').style.color = pl.darkAge || pl.decline > 0 ? '#ff8a70' : '';
  $('tribeChip').style.background = pl.color;
  $('tribeChip').style.borderColor = pl.color2 || '#111';
  $('tribeName').textContent = pl.name;
  $('tribeHome').textContent = SPECIALTY[pl.home].name + ' people' + (game.jobsOn() ? ' · ' + GOVERNMENTS[game.govOf(pl.id)].name : '');
  $('tribeHome').title = game.jobsOn() ? 'Government and classes (O)' : '';
  $('tribeHome').style.cursor = game.jobsOn() ? 'pointer' : '';
  $('tribeHome').style.background = SPECIALTY[pl.home].color;
  $('tribeHome').style.color = '#111';
  $('gold').textContent = pl.gold;
  const up = game.upkeep(pl.id);
  const sub = game.subsidyCost(pl.id), inc = game.income(pl.id);
  $('income').textContent = `(${inc >= 0 ? '+' : ''}${inc}${up ? `, upkeep ${up}` : ''}${sub ? `, subsidies ${sub}` : ''})`;
  $('turn').textContent = game.turn;
  $('turnLimit').textContent = game.settings.turnLimit ? ` / ${game.settings.turnLimit}` : '';
  $('score').textContent = game.score(pl.id);
  $('ucount').textContent = `${game.unitCount(pl.id)}/${game.unitCap(pl.id)}`;
  const mine = myTurn();
  $('btnEnd').disabled = !mine;
  const waiting = mine ? game.units.filter(u => u.owner === R.viewer && u.mvLeft > 0 && !u.acted && u.goto == null).length : 0;
  const idle = mine && game.units.some(u => u.owner === R.viewer && (u.mvLeft > 0 && !u.acted));
  $('btnEnd').innerHTML = busy ? 'Other tribes moving…' : game.winner ? 'Game over'
    : `End Turn${waiting ? `<small>${waiting} unit${waiting > 1 ? 's' : ''} waiting · Space for next</small>` : '<small>all orders given</small>'}`;
  $('btnEnd').classList.toggle('ready', mine && !idle);
}

function affBadge(a) { const A = AFFINITY[a]; return `<span class="aff" style="background:${A.color}">${A.name}</span>`; }

function refreshPanel() {
  const P = $('panel');
  if (!sel || !game) { P.classList.add('hidden'); return; }
  P.classList.remove('hidden');
  let html = '';
  if (sel.kind === 'unit') {
    const u = game.unitById(sel.id);
    if (!u) { P.classList.add('hidden'); return; }
    html = unitPanel(u);
  } else if (sel.kind === 'city') {
    const c = game.cityById(sel.id);
    if (!c) { P.classList.add('hidden'); return; }
    html = cityPanel(c);
  } else html = tilePanel(sel.idx);
  P.innerHTML = html;
  P.querySelectorAll('[data-act]').forEach(b => b.onclick = () => panelAction(b.dataset));
}

function unitPanel(u) {
  const U = UNITS[u.type];
  const S = game.stats(u);
  const pl = game.players[u.owner];
  let h = `<h3 style="color:${pl.color}">${U.name}${u.vet ? ' ★' : ''}${game.embarked(u) ? ' (embarked)' : ''}</h3>`;
  h += `<div class="dim">${esc(pl.name)}</div>`;
  h += `<div class="statline">HP ${u.hp}/${game.maxHp(u)} · ATK ${S.atk} · DEF ${S.def} · MV ${S.mv} · RNG ${S.rng}</div>`;
  if (U.needs) h += `<div class="desc">Supply: ${Object.keys(U.needs).map(k => goodName(k).toLowerCase()).join(' & ')} (every ${4} such units use 1 per turn).${game.unsupplied(u) ? ' <b style="color:#ff8060">Unsupplied: −25% attack, −15% defense, no healing.</b>' : ''}</div>`;
  const traits = (U.traits || []).filter(t => t !== 'settler');
  if (traits.length) h += `<div class="desc">Traits: ${traits.map(traitName).join(', ')}</div>`;
  if (U.unique) h += `<div class="desc">Unique to ${SPECIALTY[U.unique].name} cities.</div>`;
  if (u.owner === R.viewer && myTurn()) {
    h += `<div class="desc">Moves left: ${u.mvLeft} ${u.attacked ? '· has attacked' : ''}</div>`;
    if (u.type === 'settler') {
      const chk = game.canSettle(u);
      const spec = game.specialtyAt(u.idx);
      const kd = Math.min(3, KIN_DIST[pl.home][spec]);
      h += `<h4>Found city here</h4><div class="desc">Would become a <b>${SPECIALTY[spec].name}</b> city (${SPECIALTY[spec].title}) — ${affBadge(kd)}<br>${SPECIALTY[spec].desc}</div>`;
      h += `<button class="primary" data-act="settle" ${chk.ok ? '' : 'disabled'}>Found city <kbd>S</kbd></button> ${chk.ok ? '' : `<span class="dim">${esc(chk.why)}</span>`}`;
      h += `<div class="desc">Green dashed hexes nearby are valid sites.</div>`;
    }
    const ups = game.upgradeOptions(u);
    if (ups.length) {
      h += `<h4>Upgrade</h4><div class="opts">`;
      for (const to of ups) {
        const chk = game.canUpgrade(u, to);
        const T = UNITS[to];
        h += `<button data-act="upgrade" data-k="${to}" ${chk.ok ? '' : 'disabled'} title="${esc(chk.why || '')}">${T.name} ${workLabel(game.upgradeCost(u, to), chk)}<small>${T.atk}/${T.def} hp${T.hp}${T.needs ? ` <span class="needs">· ${game.goodsText(T.needs)}</span>` : ''}${chk.ok ? '' : ' · ' + esc(chk.why)}</small></button>`;
      }
      h += `</div>`;
    }
    h += `<div style="margin-top:10px"><button data-act="disband">Disband</button>${u.goto != null ? ' <button data-act="cancelgoto">Cancel move order</button>' : ''}</div>`;
  }
  // combat preview against hovered enemy handled by tooltip; show tile info too
  h += tileSummary(u.idx);
  return h;
}

function traitName(t) {
  return ({ mounted: 'Mounted', skirmish: 'Skirmisher (moves after attacking)', forestwalk: 'Forest-walker (+40% atk from forest)', marshwalk: 'Marsh-walker', desertwalk: 'Dune-runner', mountainwalk: 'Mountaineer', hillwalk: 'Hill-walker', stealth: 'Hidden in marsh (+40% ambush)', naval: 'Naval', antimount: 'Anti-cavalry (x2 def vs mounted)' })[t] || t;
}

// Citizens and jobs (jobs economy): food and growth, the governor's focus, who works where.
// Building text under the jobs economy: one-off "+N pop" grants become stored food, and slot
// buildings say how many citizens they can employ.
function bdesc(b) {
  const B = BUILDINGS[b];
  if (!game.jobsOn()) return B.desc;
  let d = B.desc.replace(/\+(\d) pop/g, '+$1 pop worth of food').replace("doubles the city's food", '+1 food on every worked food tile');
  const S = SLOTS[b], R = S?.makes && RECIPES[S.makes];
  if (R) d = `Each of up to ${S.n} ${S.job.toLowerCase()}s turns ${Object.entries(R.inputs).map(([k, q]) => `${q} ${STRATEGIC[k].name.toLowerCase()}`).join(' + ')} into ${R.jobsOut || 1} ${STRATEGIC[S.makes].name.toLowerCase()} a turn.`;
  else if (S) d += ` Employs up to ${S.n} ${S.job.toLowerCase()}${S.n > 1 ? 's' : ''}.`;
  return d;
}
// What the city consumes (jobs economy): comforts unmet raise unrest, luxuries met calm it.
function basketBlock(c) {
  const B = c.basket, f = n => (Math.round(n * 10) / 10).toString();
  const first = Math.min(...BASKET.map(b => b.from));
  if (!B || (B.comfort == null && B.luxury == null)) return `<div class="row"><span>Consumes</span><span class="dim">nothing yet (comforts from level ${first})</span></div>`;
  const tier = (t, label) => {
    const ks = BASKET.filter(b => b.tier === t && B.want[b.good]);
    if (!ks.length) { const n = Math.min(...BASKET.filter(b => b.tier === t).map(b => b.from)); return `<div class="row"><span>${label}</span><span class="dim">from level ${n}</span></div>`; }
    const fill = B[t];
    const eff = t === 'comfort' ? (fill >= 1 - 1e-9 ? '<b style="color:#7ddc6a">−1 unrest</b>' : `<b style="color:#ff9a60">+${Math.ceil(2 * (1 - fill) - 1e-9)} unrest</b>`)
      : (Math.floor(2 * fill + 1e-9) ? `<b style="color:#7ddc6a">−${Math.floor(2 * fill + 1e-9)} unrest</b>` : '<span class="dim">no effect</span>');
    return `<div class="row"><span>${label}</span><span>${ks.map(b => `${f(B.got[b.good] || 0)}/${f(B.want[b.good])} ${STRATEGIC[b.good].name.toLowerCase()}`).join(', ')} · ${eff}</span></div>`;
  };
  let h = tier('comfort', 'Comforts') + tier('luxury', 'Luxuries');
  const C = game.classesOf(c), pc = v => v == null ? '—' : Math.round(v * 100) + '%';
  h += `<div class="row"><span>Classes</span><span>${CLASSES.filter(k => C[k] > 0.05).map(k => { const F = c.classFill?.[k] || {}; return `${f(C[k])} ${CLASS_NAME[k].toLowerCase()} <span class="dim">(comforts ${pc(F.comfort)}, luxuries ${pc(F.luxury)})</span>`; }).join(', ')}</span></div>`;
  if (!game.isConnected(c)) h += `<div class="desc dim">Cut off: it gets nothing from the stockpile.</div>`;
  return h;
}
function citizensBlock(c, canAct) {
  const j = game.jobs(c);
  const made = game.cityFood(c), use = game.foodUse(c), s = made - use;
  const need = game.growthNeed(c), have = Math.floor(c.food || 0);
  let ex = s > 0 && game.isConnected(c) ? (c.focus === 'growth' ? 0 : Math.floor(s / (c.focus === 'goods' ? 2 : 3))) : 0;
  const cap = game.growthCap(c), over = Math.max(0, s - ex - cap);
  if (game.isConnected(c)) ex += over;
  const grow = Math.min(s - ex, cap);
  let h = `<h4>Citizens</h4>`;
  let foodTxt = `makes ${made}, eats ${use}: `;
  if (s > 0) foodTxt += `<b style="color:#7ddc6a">+${s}</b>${ex ? ` (${ex} to the stockpile)` : ''}`;
  else if (s < 0) foodTxt += `<b style="color:#ff9a60">${s}</b> drawn from the stockpile`;
  else foodTxt += `<span class="dim">no surplus</span>`;
  h += `<div class="row"><span>Food</span><span>${foodTxt}</span></div>`;
  const B = c.basket || {}, pc = (t) => B[t] == null ? 'not wanted yet' : `${Math.round(B[t] * 100)}% met`;
  h += `<div class="row"><span>Growth cap</span><span><b>${cap}</b> food/turn <span class="dim">(${c.focus === 'growth' ? `size ${c.level}, growth focus` : `size ${c.level} × ${Math.round(game.growthFactor(c) * 100)}%: half set by comforts ${pc('comfort')} and luxuries ${pc('luxury')}`})</span></span></div>`;
  if (over && !game.isConnected(c)) h += `<div class="desc" style="color:#ff9a60">${over} food a turn spoils: the city is cut off from the stockpile.</div>`;
  const turns = grow > 0 ? Math.ceil((need - have) / grow) : null;
  const pct = Math.min(100, Math.round(have / need * 100));
  h += `<div class="row"><span>Growth</span><span>${have}/${need} food${turns ? ` · level ${c.level + 1} in ${turns} turn${turns > 1 ? 's' : ''}` : c.hunger > 0.3 ? ' · <b style="color:#ff7050">starving: not growing</b>' : ' · <span class="dim">not growing</span>'}</span></div>`;
  h += `<div style="height:5px;background:#2a3646;border-radius:3px;margin:2px 0 6px"><div style="height:5px;width:${pct}%;background:#7ddc6a;border-radius:3px"></div></div>`;
  if (c.hunger > 0) h += `<div class="desc" style="color:#ff8a70">${Math.round(c.hunger * 100)}% unfed. After ${3 - Math.min(2, c.starving || 0)} more hungry turn${(c.starving || 0) >= 2 ? '' : 's'} the city loses a citizen.</div>`;
  // who works where
  const byImp = {};
  for (const t of j.tiles) {
    const o = game.tileOut(c, t), key = tileKind(t);
    const e = byImp[key] ||= { n: 0, pinned: 0, out: { food: 0, prod: 0, goods: {} } };
    e.n++; if (game.pinnedTile(c, t)) e.pinned++;
    e.out.food += o.food; e.out.prod += o.prod;
    if (o.good) e.out.goods[o.good] = (e.out.goods[o.good] || 0) + o.n;
  }
  const rows = Object.entries(byImp).map(([k, e]) => {
    const parts = [outText({ food: e.out.food, prod: e.out.prod }), ...Object.entries(e.out.goods).map(([g, n]) => outText({ good: g, n }))].filter(x => x !== 'nothing');
    return `${e.n}× ${k[0].toUpperCase() + k.slice(1)}${e.pinned ? ` <span title="pinned">📌${e.pinned > 1 ? e.pinned : ''}</span>` : ''} <span class="dim">(${parts.join(', ') || 'nothing'})</span>`;
  });
  for (const b of game.slotsIn(c)) {
    const S = SLOTS[b], n = j.staff[b] || 0, pin = c.pins?.staff?.[b] || 0;
    const what = S.makes ? `makes ${n * (RECIPES[S.makes].jobsOut || 1)} ${STRATEGIC[S.makes].name.toLowerCase()}` : S.gold ? `+${S.gold * n} gold` : `+${S.knowledge * n} knowledge`;
    rows.push(`${S.job}s at the ${BUILDINGS[b].name}: <b>${n}</b>/${S.n} <span class="dim">(${what})</span>${pin ? ` <span title="pinned">📌${pin}</span>` : ''}${canAct ? ` <button data-act="staff" data-k="${b}" data-d="-1" title="Pin one fewer (the governor may still staff it)">−</button><button data-act="staff" data-k="${b}" data-d="1" title="Keep at least one more citizen here">+</button>` : ''}`);
  }
  const lab = game.laborers(c);
  if (lab) rows.push(`Idle: <b>${lab}</b> <span class="dim">(no tile or building for them: +1 labor each)</span>`);
  h += `<div class="desc">${rows.join('<br>')}</div>`;
  const idle = game.workable(c).filter(t => !j.tiles.includes(t));
  if (idle.length) {
    const cnt = {};
    for (const t of idle) cnt[tileKind(t)] = (cnt[tileKind(t)] || 0) + 1;
    const kinds = Object.entries(cnt).sort((a, b) => b[1] - a[1]);
    h += `<div class="desc dim">Not worked: ${kinds.slice(0, 6).map(([k, n]) => `${n}× ${k}`).join(', ')}${kinds.length > 6 ? ', …' : ''}. Turn on Yields (<kbd>Y</kbd>) and click a tile on the map to place a citizen there.</div>`;
  }
  if (canAct) {
    h += `<div class="opts">${Object.entries(FOCUS).map(([k, F]) => `<button data-act="focus" data-k="${k}" ${(c.focus || 'balanced') === k ? 'class="primary"' : ''}>${F.name}</button>`).join('')}</div>`;
    const np = game.pinCount(c);
    h += `<div class="desc dim">Every citizen works one tile or one building slot. The governor reassigns them every turn: no starvation first, then growth, then what the realm is short of, then labor. Focus tilts it. Citizens you place stay put until their tile is pillaged, occupied or yields less.</div>`;
    h += `<div class="opts"><button data-act="clearpins" ${np ? '' : 'disabled'}>Clear manual placements${np ? ` (${np})` : ''}<small>${np ? 'hand every placed citizen back to the governor' : 'no citizens placed by hand'}</small></button></div>`;
  } else h += `<div class="desc dim">Focus: ${(FOCUS[c.focus] || FOCUS.balanced).name}</div>`;
  return h;
}

function cityPanel(c) {
  const pl = game.players[c.owner];
  const spec = SPECIALTY[c.specialty];
  const mine = c.owner === R.viewer;
  const aff = game.affinity(c);
  let h = `<h3 style="color:${pl.color}">${esc(c.name)}${c.capital ? ' ★' : ''}</h3>`;
  h += game.jobsOn() ? `<div class="dim">${esc(pl.name)} · Level ${c.level} (${c.level} citizen${c.level > 1 ? 's' : ''})</div>` : `<div class="dim">${esc(pl.name)} · Level ${c.level} · pop ${c.pop}/${c.level + 1}</div>`;
  h += `<div class="desc"><span class="aff" style="background:${spec.color}">${spec.name}</span> <b>${spec.title}</b> — ${spec.desc}</div>`;
  if (mine || watchMode) {
    h += `<div class="row"><span>Culture</span>${affBadge(aff)}</div>`;
    const A = AFFINITY[aff];
    const base = KIN_DIST[pl.home][c.specialty];
    let affNote = aff === 0 ? 'Your people\'s homeland: +1 gold, cheaper unique units.' :
      aff === 1 ? 'Familiar land. No penalties.' :
        `${A.gold} gold, unique units +${A.unitCost} cost${aff >= 3 ? ', cannot build specialty building' : ''}.`;
    if (base >= 2 && aff > 1) {
      const need = c.buildings.includes('temple') ? 5 : 10;
      affNote += ` Integrates in ${need - (c.held % need)} turns.`;
    }
    h += `<div class="desc">${affNote}</div>`;
    h += `<div class="row"><span>Labor</span><span><b>⚒ ${Math.floor(c.labor || 0)}</b>/${game.laborCap(c)} <span class="dim">+${game.laborRate(c)}/turn${c.hunger > 0.3 ? ' (halved by hunger)' : ''}${game.unrestLoss(c) ? ` (−${Math.round(game.unrestLoss(c) * 100)}% labor and goods from unrest)` : ''}</span></span></div>`;
    h += `<div class="row"><span>Income</span><b>+${game.cityIncome(c)} gold</b></div>`;
    const fd = game.jobsOn() ? 0 : game.foodDemand(c);
    if (game.jobsOn()) h += citizensBlock(c, mine && myTurn());
    if (fd) h += `<div class="row"><span>Food</span><span>eats ${fd}/turn${c.hunger > 0 ? ` · <b style="color:${c.hunger > 0.3 ? '#ff7050' : '#e0c050'}">${Math.round(c.hunger * 100)}% unfed${c.hunger > 0.3 ? ', not growing' : ''}</b>` : ' · fed'}</span></div>`;
    if (game.jobsOn()) h += basketBlock(c);
    else if (c.level >= 4) h += `<div class="row"><span>Luxuries</span><span>${c.lux?.length ? c.lux.map(k => STRATEGIC[k].name).join(', ') : '<span class="dim">none</span>'}</span></div>`;
    const cp = game.cityProduction(c);
    if (Object.keys(cp).length) h += `<div class="row"><span>Goods</span><span>${Object.entries(cp).map(([k, n]) => `+${n} ${STRATEGIC[k].name.toLowerCase()}`).join(', ')}</span></div>`;
    if (!game.isConnected(c)) h += `<div class="desc" style="color:#ff9a60"><b>Cut off from the capital.</b> Its goods can't reach your stockpile, and it can't use the stockpile to train or build. Clear the enemies or hostile land between them.</div>`;
    const occ = game.occupation(c);
    if (occ.lost) h += `<div class="desc" style="color:#ff8a70">${occ.lost} worked tile${occ.lost > 1 ? 's are' : ' is'} occupied or damaged: −${occ.lost} gold.${occ.occupied ? ' Enemies on your land also raise unrest and may pillage.' : ''}</div>`;
    h += peopleLine(c);
    h += moodBlock(c, mine && myTurn());
  }
  if (mine && myTurn()) {
    const wd = game.worksDone(c);
    h += `<h4>Train${wd ? ` <span class="dim">(${wd} project${wd > 1 ? 's' : ''} done here this turn: hurrying costs ×${game.hurryMult(c)})</span>` : ''}</h4><div class="opts">`;
    for (const k of game.trainable(c)) {
      const U = UNITS[k];
      const chk = game.canTrain(c, k);
      const cost = game.unitCost(c, k);
      h += `<button data-act="train" data-k="${k}" class="${U.unique ? 'unique' : ''}" ${chk.ok ? '' : 'disabled'} title="${esc(chk.why || '')}">${U.name} ${workLabel(cost, chk)}<small>${U.atk}/${U.def} hp${U.hp} mv${U.mv}${U.rng > 1 ? ' r' + U.rng : ''}${U.needs ? ` <span class="needs">· ${game.goodsText(U.needs)}</span>` : ''}${k === 'settler' && game.jobsOn() ? ' <span class="needs">· 1 citizen</span>' : ''}</small></button>`;
    }
    h += `</div>`;
    const lockedUnique = SPECIALTY[c.specialty].unit;
    if (!game.trainable(c).includes(lockedUnique)) h += `<div class="desc">Unique: ${UNITS[lockedUnique].name} — needs ${TECHS[UNITS[lockedUnique].tech]?.name}.</div>`;
    h += `<h4>Buildings</h4><div class="opts">`;
    for (const b of game.buildable(c)) {
      const B = BUILDINGS[b];
      const chk = game.canBuild(c, b);
      h += `<button data-act="build" data-k="${b}" ${chk.ok ? '' : 'disabled'} title="${esc(chk.why || '')}">${B.name} ${workLabel(B.cost, chk)}${B.needs ? ` <span class="needs">+ ${game.goodsText(B.needs)}</span>` : ''}<small>${bdesc(b)}</small></button>`;
    }
    h += `</div>`;
    const ws = Object.keys(WONDERS).filter(w => WONDERS[w].special === c.specialty);
    for (const w of ws) {
      const W = WONDERS[w];
      const chk = game.canBuildWonder(c, w);
      const owner = game.wonderOwner(w);
      h += `<h4>Wonder</h4><button data-act="wonder" data-k="${w}" ${chk.ok ? '' : 'disabled'} style="width:100%;text-align:left">${W.name} ${workLabel(W.cost, chk)}${W.needs ? ` <span class="needs">+ ${game.goodsText(W.needs)}</span>` : ''}<br><small>${W.desc}${chk.ok ? '' : ' — ' + esc(chk.why)}</small></button>`;
    }
    // repeatable projects
    const plan = game.roadPlan(c);
    const sc = game.canScholars(c), dr = game.canDrill(c), pg = game.canPlacate(c, 'labor');
    h += `<h4>Projects</h4><div class="opts">`;
    h += `<button data-act="extendroads" ${plan ? '' : 'disabled'} title="${plan ? '' : 'Joined by road to its neighbours'}">Extend roads ${plan ? workLabel(game.roadCost(plan.next, c.owner), game.canBuildRoad(c.owner, plan.next)) : ''}<small>${plan ? `toward ${esc(plan.target.name)}, ${plan.left} tile${plan.left > 1 ? 's' : ''} to go` : 'connected to nearby cities'}</small></button>`;
    h += `<button data-act="scholars" ${sc.ok ? '' : 'disabled'} title="${esc(sc.why || '')}">Scholars ⚒${sc.labor || 4}<small>turn labor into ${sc.gain || 1} knowledge (4 : 1)</small></button>`;
    h += `<button data-act="games" ${pg.ok ? '' : 'disabled'} title="${esc(pg.why || '')}">Public games ${workLabel(game.placateCost(c), pg.work || pg)}<small>a festival paid in labor (${Math.round(game.festivalRisk(c) * 100)}% riot risk)</small></button>`;
    h += `<button data-act="drill" ${dr.ok ? '' : 'disabled'} title="${esc(dr.why || '')}">Drill garrison ${workLabel(8, dr)}<small>the unit here becomes a veteran</small></button>`;
    h += `</div>`;
    h += grandBlock(c);
    if (!c.capital && (game.canReleaseCity(c).ok || game.grantTargets(c).length)) h += `<h4>Indirect rule</h4><div class="opts"><button data-act="releasecity">Release or grant this city…<small>as a client realm, or to one of your subjects</small></button></div>`;
    if (game.jobsOn()) h += buildingsBlock(c);
    else if (c.buildings.length) h += `<div class="desc">Built: ${c.buildings.map(b => BUILDINGS[b].name).join(', ')}</div>`;
    if (c.wonders?.length) h += `<div class="desc">Wonders: <b>${c.wonders.map(w => WONDERS[w].name).join(', ')}</b></div>`;
    // workable tiles summary
    const work = [];
    for (const t of game.cityTiles(c)) for (const k of game.improvementsFor(c.owner, t)) work.push(k);
    if (work.length) h += `<div class="desc">Tip: click tiles in this city's border to build improvements (${[...new Set(work)].map(k => IMPROVEMENTS[k].name).join(', ')}).</div>`;
  } else if (c.buildings.length) h += `<div class="desc">Buildings: ${c.buildings.map(b => BUILDINGS[b].name).join(', ')}</div>`;
  return h;
}

// Jobs economy: each building's upkeep, with idle / abandon / wake / restore
function buildingsBlock(c) {
  const idle = Object.keys(c.idleB || {}), ruin = Object.keys(c.ruinB || {});
  if (!c.buildings.length && !idle.length && !ruin.length) return '';
  const g1 = n => (Math.round(n * 10) / 10).toString();
  let h = `<h4>Buildings <small>upkeep ${g1(game.cityUpkeep(c))} gold/turn, first 1 free</small></h4><div class="opts">`;
  for (const b of c.buildings) {
    h += `<div class="desc"><b>${BUILDINGS[b].name}</b> <small>${g1(game.upkeepOf(c, b))} gold</small> `
      + `<button data-act="idleb" data-k="${b}" title="Stops working; pays half upkeep">Idle</button> `
      + `<button data-act="abandonb" data-k="${b}" title="No upkeep; falls into ruin after 20 turns unless restored">Abandon</button></div>`;
  }
  for (const b of idle) {
    const chk = game.canWake(c, b);
    h += `<div class="desc"><b>${BUILDINGS[b].name}</b> <small>idle, ${g1(BUILDINGS[b].cost / 20)} gold</small> `
      + `<button data-act="wakeb" data-k="${b}" ${chk.ok ? '' : 'disabled'} title="${esc(chk.why || '')}">Wake ${workLabel(game.wakeCost(b), chk)}</button> `
      + `<button data-act="abandonb" data-k="${b}">Abandon</button></div>`;
  }
  for (const b of ruin) {
    const chk = game.canWake(c, b);
    h += `<div class="desc"><b>${BUILDINGS[b].name}</b> <small>abandoned, ruined in ${game.decayLeft(c, b)} turns</small> `
      + `<button data-act="wakeb" data-k="${b}" ${chk.ok ? '' : 'disabled'} title="${esc(chk.why || '')}">Restore ${workLabel(game.restoreCost(b), chk)}</button></div>`;
  }
  return h + `</div>`;
}

// Grand projects: once per tribe, begun at a site, fed by every connected city's labor
function grandBlock(c) {
  const pid = c.owner;
  let h = '';
  const rows = [];
  for (const [k, G] of Object.entries(GRAND)) {
    const gp = game.players[pid].grandWork?.[k];
    const here = c.grand?.includes(k);
    if (here) { rows.push(`<div class="desc"><b>${G.name}</b> stands here. <small>${G.desc}</small></div>`); continue; }
    if (game.hasGrand(pid, k)) continue;
    if (gp && game.cityById(gp.site)?.owner === pid) {
      const site = game.cityById(gp.site), chk = game.canContribute(c, k);
      const pct = Math.round(gp.progress / G.labor * 100);
      rows.push(`<button data-act="grandgive" data-k="${k}" ${chk.ok ? '' : 'disabled'} title="${esc(chk.why || '')}">${G.name} at ${esc(site.name)}: ${gp.progress}/${G.labor} ⚒<div style="height:5px;background:#2a3646;border-radius:3px;margin:3px 0"><div style="height:5px;width:${pct}%;background:#f0c060;border-radius:3px"></div></div><small>Give up to ${Math.min(Math.floor(c.labor || 0), game.grandRoom(gp, site))} of this city's labor (the site takes ${game.grandIntake(site)} a turn). ${G.desc}</small></button>`);
      continue;
    }
    if (!game.has(pid, G.tech)) continue;
    const chk = game.canStartGrand(c, k);
    rows.push(`<button data-act="grandstart" data-k="${k}" ${chk.ok ? '' : 'disabled'} title="${esc(chk.why || '')}">Begin ${G.name} ⚒${G.labor} <span class="needs">+ ${game.goodsText(G.needs)}</span><small>${G.desc} Goods paid now; connected cities give labor. Whoever holds this city holds it.</small></button>`);
  }
  if (rows.length) h += `<h4>Grand projects</h4><div class="opts">${rows.join('')}</div>`;
  return h;
}

function moodBlock(c, canAct) {
  const un = game.unrest(c);
  const cur = c.unrest || 0;
  const STATES = {
    insurrection: ['Insurrection', '#ff3030', `Rioting, and insurgents may take up arms nearby. Revolt at ${REVOLT_AT}.`],
    rioting: ['Rioting', '#ff6040', 'No training or construction except compliance buildings. Riots spread +1 pressure to your cities within 3 tiles.'],
    restless: ['Restless', '#ffa040', ''],
    calming: ['Calming', '#e0d060', ''],
    content: ['Content', '#7ddc6a', ''],
  };
  const state = STATES[game.moodState(c)];
  let h = `<h4>Mood</h4><div class="row"><span><span class="aff" style="background:${state[1]}">${state[0]}</span></span><span>unrest ${cur}/${REVOLT_AT} ${un.net > 0 ? `<b style="color:#ff8060">+${un.net}/turn</b>` : un.net < 0 || cur ? `<span class="dim">−${Math.max(1, -un.net)}/turn</span>` : ''}</span></div>`;
  h += `<div style="height:6px;background:#2a3646;border-radius:3px;margin:4px 0"><div style="height:6px;width:${Math.min(100, cur / REVOLT_AT * 100)}%;background:${state[1]};border-radius:3px"></div></div>`;
  const fmt = (arr, sign) => arr.map(([n, v]) => `${esc(n)} ${v < 0 ? (sign === '+' ? '−' : '+') : sign}${Math.abs(v)}`).join(', ');
  if (un.pressure.length) h += `<div class="desc">Pressure: ${fmt(un.pressure, '+')}</div>`;
  if (un.calm.length) h += `<div class="desc">Compliance: ${fmt(un.calm, '−')}</div>`;
  if (state[2]) h += `<div class="desc"><b>${state[0]}:</b> ${state[2]}</div>`;
  if (un.net > 0) h += `<div class="desc">Restless: withholds ${un.net} gold per turn. Riots at ${RIOT_AT}, insurrection at ${INSURRECTION_AT}, revolt at ${REVOLT_AT}${c.capital ? ' (capitals never revolt)' : ''}.</div>`;
  if (canAct && (un.net > 0 || cur > 0 || c.subsidy)) {
    const chk = game.canPlacate(c);
    const risk = Math.round(game.festivalRisk(c) * 100);
    h += `<div class="opts" style="margin-top:6px"><button data-act="placate" ${chk.ok ? '' : 'disabled'} title="${esc(chk.why || '')}">Hold festival ◉${game.placateCost(c)}<small>Resets unrest, −2 for 5 turns. <b style="color:${risk >= 30 ? '#ff8060' : '#e0d060'}">${risk}% riot risk</b></small></button>`;
    h += `</div><h4>Subsidy</h4><div class="opts">`;
    SUBSIDIES.forEach((S, k) => {
      const cur = (c.subsidy || 0) === k;
      h += `<button data-act="subsidy" data-k="${k}" style="${cur ? 'border-color:#f0c060;background:#3a3420' : ''}">${S.name}${cur ? ' ✓' : ''}<small>${k ? `−${S.calm} pressure` : 'No calm bought'}${S.cost ? `, ${S.cost} gold/turn` : ''}${k ? ', no taxes' : ''}</small></button>`;
    });
    if (c.festivals) h += `<div class="desc">${c.festivals} recent festival${c.festivals > 1 ? 's' : ''} without lasting peace: each makes the next likelier to backfire (+3 unrest and +2 pressure for 4 turns). Trust returns after 6 content turns, and each compliance building restores 2 festivals' worth.</div>`;
    h += `</div>`;
  } else if (c.subsidy) h += `<div class="desc">${SUBSIDIES[c.subsidy].name} in effect.</div>`;
  return h;
}

function tileSummary(i) {
  const tl = game.tiles[i];
  const T = TERRAIN[tl.t];
  let h = `<h4>Tile</h4><div class="row"><span>${T.name}${tl.river ? ' + River' : ''}</span><span class="dim">def x${T.def}</span></div>`;
  if (tl.res) h += `<div class="row"><span>Resource</span><span>${RESOURCES[tl.res].name}</span></div>`;
  if (tl.imp) h += `<div class="row"><span>Improvement</span><span>${IMPROVEMENTS[tl.imp].name}</span></div>`;
  if (tl.ruin) h += `<div class="desc">Ancient ruins — move a unit here to explore.</div>`;
  if (tl.owner >= 0) h += `<div class="row"><span>Territory</span><span style="color:${game.players[tl.owner].color}">${esc(game.players[tl.owner].name)}</span></div>`;
  return h;
}

function improveLine(i, k) {
  const g = impYield(k, game.tiles[i].res);
  if (!game.jobsOn()) return `+${game.improvePop(i, k)} pop${g ? `, +1 ${STRATEGIC[g].name.toLowerCase()}/turn` : ''}`;
  if (IMPROVEMENTS[k].consume) return `one-off harvest: +${game.improvePop(i, k)} pop worth of food`;
  const tl = game.tiles[i], bare = (BARE_YIELD[tl.t]?.food || 0) + (tl.river ? 1 : 0);
  const TI = TILE_INPUTS[k], inp = TI ? ` · draws 1 ${STRATEGIC[TI.want].name.toLowerCase()}/turn (${TI.subs.map(x => STRATEGIC[x].name.toLowerCase()).join(' or ')} for half)` : '';
  if (k === 'bigfarm') return `${Math.max(1, bare) + game.improvePop(i, 'farm')} food, +${TI.food} more when supplied${inp}`;
  if (g === 'food') return `${Math.max(1, bare) + game.improvePop(i, k)} food when worked (bare: ${bare})`;
  if (k === 'mine' && !g) return `+1 labor when worked, +${TI.good} more when supplied${inp}`;
  return g ? `+1 ${STRATEGIC[g].name.toLowerCase()}/turn when worked${TI ? `, +${TI.good} more when supplied${inp}` : ''}` : '';
}

function tilePanel(i) {
  const pid = R.viewer;
  const tl = game.tiles[i];
  let h = `<h3>${TERRAIN[tl.t].name}</h3>` + tileSummary(i);
  if (!TERRAIN[tl.t].water && tl.city < 0) {
    const spec = game.specialtyAt(i);
    const kd = Math.min(3, KIN_DIST[game.players[pid].home][spec]);
    h += `<div class="desc">A city here would be <b>${SPECIALTY[spec].name}</b> ${affBadge(kd)}</div>`;
  }
  if (myTurn() && !TERRAIN[tl.t].water && !game.isRoad(i) && (tl.owner === pid || tl.owner < 0)) {
    const chk = game.canBuildRoad(pid, i);
    if (chk.ok || tl.owner === pid) h += `<h4>Road</h4><button data-act="road" ${chk.ok ? '' : 'disabled'} title="${esc(chk.why || '')}">Build road ${workLabel(game.roadCost(i, pid), chk)}<small>${chk.ok ? `paid by ${esc(chk.city.name)}; road-to-road moves cost ½ for anyone, and trade routes along roads are cheaper` : esc(chk.why)}</small></button>`;
  } else if (game.tiles[i].road) h += `<div class="desc">A road runs here.</div>`;
  if (tl.damaged) {
    h += `<div class="desc" style="color:#ff8a70">This ${IMPROVEMENTS[tl.imp].name} is damaged and yields nothing. Another round of pillage will destroy it${game.jobsOn() ? '' : ', and the city will lose the pop it gave'}.</div>`;
    if (tl.owner === pid && myTurn()) {
      const chk = game.canRepair(pid, i);
      h += `<button data-act="repair" ${chk.ok ? '' : 'disabled'} title="${esc(chk.why || '')}">Repair ${workLabel(game.repairCost(i), chk)}</button>`;
    }
  }
  if (game.jobsOn() && tl.owner === pid && tl.ownerCity != null) {
    const c = game.cityById(tl.ownerCity);
    if (c && game.workable(c).includes(i)) {
      const worked = game.jobs(c).tiles.includes(i), pinned = game.pinnedTile(c, i);
      h += `<div class="desc">${worked ? `Worked by a citizen of ${esc(c.name)}` : `Not worked: ${esc(c.name)} has no citizen here`}, yields ${outText(game.tileOut(c, i))} when worked.${pinned ? ' 📌 Placed by you.' : ''}</div>`;
      const fd = fedText(i);
      if (fd) h += `<div class="desc dim">${fd}</div>`;
      if (myTurn()) h += `<button data-act="pintile">${pinned ? 'Release (let the governor decide)' : 'Place a citizen here'}</button>`;
    }
  }
  if (tl.owner === pid && myTurn()) {
    const opts = game.improvementsFor(pid, i);
    if (opts.length) {
      h += `<h4>Improve</h4><div class="opts">`;
      for (const k of opts) {
        const I = IMPROVEMENTS[k];
        const chk = game.canImprove(pid, i, k);
        h += `<button data-act="improve" data-k="${k}" ${chk.ok ? '' : 'disabled'} title="${esc(chk.why || '')}">${I.name} ${workLabel(I.cost, chk)}<small>${improveLine(i, k)}${I.tech && !game.has(pid, I.tech) ? ' · needs ' + TECHS[I.tech].name : ''}</small></button>`;
      }
      h += `</div>`;
    }
  }
  return h;
}

function panelAction(d) {
  if (!myTurn()) return;
  let res = { ok: true };
  if (d.act === 'settle') { doSettle(selUnit()); return; }
  if (d.act === 'disband') { const u = selUnit(); if (u && confirm('Disband this unit?')) { game.disband(u); deselect(); refreshAll(); } return; }
  if (d.act === 'road') { const r = game.buildRoad(R.viewer, sel.idx); if (!r.ok) toast(r.why); refreshAll(); return; }
  if (d.act === 'extendroads') { const r = game.extendRoads(game.cityById(sel.id)); if (!r.ok) toast(r.why); refreshAll(); return; }
  if (d.act === 'scholars') { const r = game.scholars(game.cityById(sel.id)); toast(r.ok ? `+${r.gain} knowledge` : r.why); refreshAll(); return; }
  if (d.act === 'releasecity') { const c = game.cityById(sel.id); openModal(`<h2>Indirect rule: ${esc(c.name)}</h2>${releaseButtons(c, false)}`); bindRelease(c, true); return; }
  if (d.act === 'grandstart') { const r = game.startGrand(game.cityById(sel.id), d.k); if (!r.ok) toast(r.why); refreshAll(); return; }
  if (d.act === 'grandgive') { const r = game.contribute(game.cityById(sel.id), d.k); toast(r.ok ? `${r.given} labor given` : r.why); refreshAll(); return; }
  if (d.act === 'drill') { const r = game.drill(game.cityById(sel.id)); if (!r.ok) toast(r.why); refreshAll(); return; }
  if (d.act === 'games') { const r = game.placate(game.cityById(sel.id), 'labor'); toast(r.ok ? (r.backfired ? 'The games turned into a riot!' : 'Public games held: unrest quelled') : r.why); refreshAll(); return; }
  if (d.act === 'upgrade') { const u = selUnit(); const r = game.upgrade(u, d.k); if (!r.ok) toast(r.why); else select({ kind: 'unit', id: u.id, idx: u.idx }); refreshAll(); return; }
  if (d.act === 'focus') { game.setFocus(game.cityById(sel.id), d.k); refreshAll(); return; }
  if (d.act === 'staff') { const r = game.pinStaff(game.cityById(sel.id), d.k, +d.d); if (!r.ok) toast(r.why); refreshAll(); return; }
  if (d.act === 'clearpins') { game.clearPins(game.cityById(sel.id)); refreshAll(); return; }
  if (d.act === 'pintile') { const tl = game.tiles[sel.idx]; const r = game.togglePinTile(game.cityById(tl.ownerCity), sel.idx); if (!r.ok) toast(r.why); refreshAll(); return; }
  if (d.act === 'idleb' || d.act === 'abandonb' || d.act === 'wakeb') {
    const c = game.cityById(sel.id);
    if (d.act === 'abandonb' && !confirm(`Abandon the ${BUILDINGS[d.k].name}? It falls into ruin in 20 turns unless restored.`)) return;
    const r = d.act === 'idleb' ? game.idleBuilding(c, d.k) : d.act === 'abandonb' ? game.abandonBuilding(c, d.k) : game.wakeBuilding(c, d.k);
    if (!r.ok) toast(r.why); refreshAll(); return;
  }
  if (d.act === 'cancelgoto') { const u = selUnit(); if (u) u.goto = null; select(sel); return; }
  if (d.act === 'train') {
    const c = game.cityById(sel.id);
    res = game.train(c, d.k);
  } else if (d.act === 'build') {
    res = game.build(game.cityById(sel.id), d.k);
  } else if (d.act === 'placate') {
    res = game.placate(game.cityById(sel.id));
    if (res.ok) toast(res.backfired ? 'The festival turned into a riot!' : 'Festival held: unrest quelled');
  } else if (d.act === 'repair') {
    res = game.repair(R.viewer, sel.idx);
  } else if (d.act === 'subsidy') {
    res = game.setSubsidy(game.cityById(sel.id), +d.k);
  } else if (d.act === 'wonder') {
    res = game.buildWonder(game.cityById(sel.id), d.k);
  } else if (d.act === 'improve') {
    res = game.improve(R.viewer, sel.idx, d.k);
  }
  if (!res.ok) toast(res.why);
  refreshAll();
}

// ------------------------------------------------------------ modals
function openModal(html) { $('modalBody').innerHTML = html; $('modal').classList.remove('hidden'); }
function closeModal() { $('modal').classList.add('hidden'); }

function showTech() {
  if (!game) return;
  const pid = R.viewer;
  const pl = game.players[pid];
  const kr = game.knowledgeRate(pid);
  let h = `<h2>Technology <span class="dim">— ✦ ${Math.floor(pl.knowledge || 0)} knowledge, +${kr.total.toFixed(1)}/turn. Costs grow with tier and with your number of cities.</span></h2>`;
  if (game.upkeepOn()) {
    const up = game.techUpkeep(pid);
    h += `<p class="dim">Upkeep: <b>−${up.toFixed(1)} ✦/turn</b> for what you know (tiers cost 1/2/3/4; halved if a trade partner, vassal or overlord knows the tech, −25% more if any tribe at peace with you does). Stock is capped at ${Math.floor(game.knowledgeCap(pid))}. When it runs dry, <b>decline</b> builds${pl.decline ? ` (now ${Math.round(pl.decline)}/10)` : ''}; at 10 a technology is lost.${pl.darkAge ? ` <b style="color:#ff8a70">${esc(pl.name)} is in a Dark Age (since turn ${pl.darkAge.since}).</b>` : ''}</p>`;
  }
  h += `<p class="dim">Knowledge comes from: ${kr.parts.map(([n, v]) => `${esc(n)} ${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}`).join(', ') || 'nothing yet'}. Research no longer costs gold. Trade routes carry ideas, more so between unrelated peoples.</p><div class="techtree">`;
  for (let tier = 1; tier <= 4; tier++) {
    h += `<div class="col"><h4>Tier ${tier}</h4>`;
    for (const [k, T] of Object.entries(TECHS)) {
      if (T.tier !== tier) continue;
      const known = pl.techs.includes(k);
      const avail = !known && T.req.every(r => pl.techs.includes(r));
      const cost = game.techPrice(pid, k);
      h += `<div class="tech ${known ? 'known' : avail ? 'avail' : 'locked'}" data-tech="${k}"><b>${T.name}</b>${known ? ` ✓${game.upkeepOn() ? ` <span class="dim">−${game.techUpkeepOf(pid, k).toFixed(1)}/turn</span>${game.forgettable(pid).includes(k) ? ` <button data-forgetk="${k}" style="padding:0 5px;font-size:11px;float:right">Forget</button>` : ''}` : ''}` : `<span class="cost">✦${cost}</span>${pl.forgotten?.includes(k) ? ' <span class="dim">(forgotten)</span>' : ''}`}<br>${T.desc}${T.req.length ? `<br><span class="dim">needs ${T.req.map(r => TECHS[r].name).join(', ')}</span>` : ''}</div>`;
    }
    h += `</div>`;
  }
  h += `</div>`;
  openModal(h);
  $('modalBody').querySelectorAll('[data-forgetk]').forEach(b => b.onclick = (e) => {
    e.stopPropagation();
    if (!myTurn()) return;
    if (!confirm(`Let the knowledge of ${TECHS[b.dataset.forgetk].name} fade to save upkeep?`)) return;
    const r = game.forgetTech(pid, b.dataset.forgetk); if (!r.ok) toast(r.why); refreshAll(); showTech();
  });
  $('modalBody').querySelectorAll('.tech.avail').forEach(el => el.onclick = () => {
    if (!myTurn()) { toast('Not your turn'); return; }
    const r = game.research(pid, el.dataset.tech);
    if (!r.ok) toast(r.why);
    else { toast('Learned ' + TECHS[el.dataset.tech].name); refreshAll(); showTech(); }
  });
}

let tribeSort = { key: 'score', dir: -1 };
const TRIBE_COLS = [
  { key: 'name', label: 'Tribe', val: (p) => p.name, txt: true },
  { key: 'home', label: 'Homeland', val: (p) => p.home || '', txt: true },
  { key: 'temper', label: 'Temperament', val: (p) => p.temper?.key || '', txt: true },
  { key: 'cities', label: 'Cities', val: (p) => game.cities.filter(c => c.owner === p.id).length },
  { key: 'peak', label: 'Peak', val: (p) => p.peak || 0 },
  { key: 'founded', label: 'Founded', val: (p) => p.founded ?? 1 },
  { key: 'fell', label: 'Fell', val: (p) => p.fell ?? Infinity },
  { key: 'score', label: 'Score', val: (p) => p.alive ? game.score(p.id) : -1 },
  { key: 'techs', label: 'Techs', val: (p) => p.techs.length },
  { key: 'kills', label: 'Kills', val: (p) => p.kills },
];

function showTribes() {
  const viewer = game.players[R.viewer];
  const isMet = (p) => watchMode || p.id === viewer.id || game.cities.some(c => c.owner === p.id && viewer.explored[c.idx]) || !p.alive && p.metBy?.includes(viewer.id);
  for (const p of game.players) if (p.alive && isMet(p)) { p.metBy = p.metBy || []; if (!p.metBy.includes(viewer.id)) p.metBy.push(viewer.id); }
  const rows = game.players.filter(p => !p.rebel || p.heldCity);
  const col = TRIBE_COLS.find(c => c.key === tribeSort.key) || TRIBE_COLS[7];
  rows.sort((a, b) => {
    const ma = isMet(a), mb = isMet(b);
    if (ma !== mb) return ma ? -1 : 1; // unknown tribes last
    const va = col.val(a), vb = col.val(b);
    const c = col.txt ? String(va).localeCompare(String(vb)) : (va === vb ? 0 : va < vb ? -1 : 1);
    return c * tribeSort.dir;
  });
  let h = `<h2>Tribes <button id="btnHisto" style="float:right;margin-right:40px;font-size:13px">Histomap</button></h2><p class="dim">Click a column to sort.</p><table class="tribes"><tr><th></th>`;
  for (const c of TRIBE_COLS) h += `<th class="sortable ${c.key === tribeSort.key ? 'sorted' : ''}" data-sort="${c.key}">${c.label}${c.key === tribeSort.key ? (tribeSort.dir < 0 ? ' ▾' : ' ▴') : ''}</th>`;
  h += `</tr>`;
  for (const p of rows) {
    const met = isMet(p);
    const cs = game.cities.filter(c => c.owner === p.id).length;
    const T = p.temper;
    let temper = p.human ? '—' : met && T ? `<span title="${esc(TEMPERAMENTS[T.key].desc)}">${TEMPERAMENTS[T.key].name}</span>` : '?';
    if (met && T && p.alive) {
      if (T.joined >= 0) temper += ` <span class="tag" style="background:${game.players[T.joined].color};color:#111">vs ${esc(game.players[T.joined].name)}</span>`;
      if ((T.grudges[viewer.id] || 0) >= 15) temper += ` <span class="tag" style="background:#803030">grudge vs you</span>`;
    }
    let homeName = p.home ? SPECIALTY[p.home].name : '—';
    if (p.rebel && p.rebelFrom != null) homeName += ` <span class="dim">(rose against ${esc(game.players[p.rebelFrom].name)})</span>`;
    const q = (v) => met ? v : '?';
    h += `<tr style="opacity:${p.alive ? 1 : 0.45}"><td>${chip(p)}</td><td>${met ? esc(p.name) : '<i>Unknown tribe</i>'}${p.human ? ' (human)' : ''}${p.alive ? '' : p.absorbedBy != null ? ' — absorbed' : ' — fallen'}${p.alive && game.overlordOf(p.id) != null ? ` <span class="dim">(vassal of ${esc(game.players[game.overlordOf(p.id)].name)})</span>` : ''}</td><td>${q(homeName)}</td><td>${temper}</td><td>${q(cs)}</td><td>${q(p.peak || 0)}</td><td>${q('T' + (p.founded ?? 1))}</td><td>${p.fell != null ? q('T' + p.fell) : ''}</td><td>${p.alive ? q(game.score(p.id)) : '-'}</td><td>${q(p.techs.length)}</td><td>${q(p.kills)}</td></tr>`;
  }
  h += `</table>`;
  const dom = game.dominance();
  if (game.coalition >= 0) {
    const mem = game.coalitionMembers();
    h += `<p><b style="color:${game.players[game.coalition].color}">Coalition</b> against <b>${esc(game.players[game.coalition].name)}</b>${game.coalition === viewer.id ? ' — that is you' : ''} (dominance ${(dom.d * 100) | 0}%). Members: ${mem.map(id => esc(game.players[id].name)).join(', ') || '—'}.</p>`;
  } else h += `<p class="dim">No coalition. Only a single runaway power, clearly ahead of the runner-up and the field, draws one. Otherwise tribes guard against their nearest major threat.</p>`;
  if (!viewer.human || true) {
    const thr = game.threats(viewer.id);
    const near = Object.entries(thr.by).filter(([id]) => watchMode || game.cities.some(c => c.owner === +id && viewer.explored[c.idx])).sort((a, b) => b[1].threat - a[1].threat).slice(0, 3);
    if (near.length) h += `<p class="dim">Biggest threats to you: ${near.map(([id, x]) => `${esc(game.players[id].name)} (border ${x.border}, ${x.dmin < 99 ? x.dmin + ' tiles' : 'far'}, ${x.rp.toFixed(1)}× your power)`).join('; ')}.</p>`;
  }
  // peoples of the known world
  const known = game.liveCultures().filter(cul => watchMode || game.cities.some(c => c.culture === cul.id && viewer.explored[c.idx]) || cul.id === viewer.culture);
  if (known.length) {
    h += `<h3>Peoples</h3><p class="dim">Peoples are separate from realms. Offshoots keep their parent's word for "people".</p><table class="tribes"><tr><th></th><th>People</th><th>Word for "people"</th><th>Descended from</th><th>Cities</th><th>Ruled by</th></tr>`;
    const rows = known.map(cul => ({ cul, n: game.cities.filter(c => c.culture === cul.id).length })).sort((a, b) => b.n - a.n);
    for (const { cul, n } of rows) {
      const lang = (ROOTS.find(r => r[0] === cul.root) || [])[1];
      const rulers = [...new Set(game.cities.filter(c => c.culture === cul.id).map(c => game.players[c.owner].name))];
      const parent = cul.parent != null ? game.cultures[cul.parent] : null;
      h += `<tr><td>${cultureChip(cul)}</td><td>${esc(cul.name)}</td><td>${cul.root ? `<i>${cul.root}</i> <span class="dim">(${lang || '?'})</span>` : '—'}</td><td>${parent ? esc(parent.name) : '<span class="dim">founding people</span>'}</td><td>${n}</td><td>${rulers.map(esc).join(', ') || '—'}</td></tr>`;
    }
    h += `</table>`;
  }
  const trad = game.traditions(viewer.id);
  h += `<h3>Traditions</h3><p class="dim">Own 3+ Homeland/Kin cities of one land type and every one of your cities can train its unique unit (+1 cost).</p><p>${trad.length ? trad.map(s => `<b>${SPECIALTY[s].name}</b> → ${UNITS[SPECIALTY[s].unit].name}`).join(', ') : 'None yet.'}</p>`;
  h += `<h3>Cultural kinship</h3><p class="dim">How easily a ${SPECIALTY[viewer.home].name} people runs cities on each land type:</p><table class="spectable">`;
  for (const s of SPECIALTY_KEYS) {
    const d = Math.min(3, KIN_DIST[viewer.home][s]);
    h += `<tr><td><b>${SPECIALTY[s].name}</b> <span class="dim">${SPECIALTY[s].title}</span></td><td>${affBadge(d)}</td><td>${SPECIALTY[s].desc} Unique: ${UNITS[SPECIALTY[s].unit].name}, ${BUILDINGS[SPECIALTY[s].building].name}.</td></tr>`;
  }
  h += `</table>`;
  openModal(h);
  $('modalBody').querySelectorAll('th[data-sort]').forEach(th => th.onclick = () => {
    const k = th.dataset.sort;
    if (tribeSort.key === k) tribeSort.dir *= -1;
    else tribeSort = { key: k, dir: TRIBE_COLS.find(c => c.key === k).txt || k === 'founded' || k === 'fell' ? 1 : -1 };
    const sc = $('modalBody').parentElement.scrollTop;
    showTribes();
    $('modalBody').parentElement.scrollTop = sc;
  });
  $('btnHisto').onclick = () => showHistomap(false);
}

// ------------------------------------------------------------ diplomacy
function relBadge(st, r, me) {
  if (st === 'vassal') return r.vassal === me ? `<span class="aff" style="background:#c8a0e8">Your overlord</span>` : `<span class="aff" style="background:#b080e0">Your vassal</span>`;
  const C = { war: ['War', '#e04030'], truce: ['Truce', '#e0a050'], peace: ['Peace', '#7ddc6a'], alliance: ['Alliance', '#5fa8e8'] }[st];
  return `<span class="aff" style="background:${C[1]}">${C[0]}${st === 'truce' ? ' ' + (r.until - game.turn) : ''}</span>`;
}
// Liberty desire's net change per turn as a signed whole number (+3, −2, ±0), coloured for the
// overlord (rising is bad), with the exact terms in the tooltip. The tick itself stays fractional,
// so the tooltip also says when it reaches 100 at the current rate.
function libertyRateHTML(v) {
  const r = game.vassalRel(v);
  if (!r) return '';
  const x = game.libertyRate(v);
  const n = Math.sign(x) * Math.round(Math.abs(x));
  const txt = n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '±0';
  const col = n > 0 ? '#ff8060' : n < 0 ? '#7ddc6a' : '#c8c0a8';
  const terms = game.libertyTerms(v).map(([k, y]) => `${k} ${y >= 0 ? '+' : '−'}${Math.abs(Math.round(y * 10) / 10)}`).join('\n');
  const eta = x > 0 && r.liberty < 100 ? `\nReaches 100 in ${Math.ceil((100 - r.liberty) / x)} turns at this rate` : '';
  const tip = `Per turn, exactly ${x >= 0 ? '+' : '−'}${Math.abs(Math.round(x * 10) / 10)}:\n${terms}${eta}`;
  return `<b style="color:${col}" title="${esc(tip)}">${txt}/turn</b>`;
}
function libertyHTML(v) {
  const r = game.vassalRel(v);
  if (!r) return '';
  const terms = game.libertyTerms(v).map(([n, x]) => `${esc(n)} ${x >= 0 ? '+' : '−'}${Math.abs(Math.round(x * 10) / 10)}`).join(', ');
  const col = r.liberty >= 75 ? '#ff7050' : r.liberty >= 40 ? '#e0c050' : '#7ddc6a';
  let h = `<br><span class="dim">liberty desire</span> <b style="color:${col}">${Math.round(r.liberty)}/100</b> ${libertyRateHTML(v)} <span class="dim">(${terms})</span>`;
  const goods = Object.entries(r.lastTribute?.goods || {}).map(([k, n]) => `${n} ${STRATEGIC[k].name.toLowerCase()}`).join(', ');
  h += `<br><span class="dim">tribute: ${r.lastGold || 0} gold${goods ? ', ' + goods : ''}${r.lastTribute?.raided != null ? ' (raided!)' : r.lastTribute?.blocked ? ' (goods route blocked)' : ''}</span>`;
  return h;
}
function showDiplomacy() {
  if (!game) return;
  const me = game.players[R.viewer];
  const mine = myTurn();
  let h = `<h2>Diplomacy</h2><p class="dim">Units cannot attack or enter the land of tribes you are not at war with (allies may pass). Peace starts with a ${10}-turn truce. Breaking peace angers the victim and everyone who knows you; allies of the victim join the war.</p>`;
  const others = game.contenders().filter(p => p.id !== me.id && game.hasMet(me.id, p.id));
  if (!others.length) h += `<p>You have not met any other tribe yet.</p>`;
  else {
    h += `<table class="tribes"><tr><th></th><th>Tribe</th><th>Relation</th><th>Attitude</th><th>Trade route</th><th>Actions</th></tr>`;
    for (const p of others) {
      const r = game.relation(me.id, p.id);
      const hz = p.temper ? game.hostility(p.id, me.id) : null;
      const fav = p.temper?.favor?.[me.id];
      const att0 = hz == null ? '—' : hz < 1.3 ? '<span style="color:#7ddc6a">Friendly</span>' : hz < 1.9 ? '<span style="color:#e0d060">Wary</span>' : '<span style="color:#ff7060">Hostile</span>';
      const att = att0 + (fav >= 5 ? ` <span class="dim">(favour ${Math.round(fav)})</span>` : '');
      const acts = [];
      const iAmVassal = game.isVassal(me.id);
      if (mine && r.state === 'vassal') {
        if (r.overlord === me.id) { acts.push(['annex', 'Annex', !game.canAnnex(me.id, p.id).ok, game.canAnnex(me.id, p.id).why]); acts.push(['release', 'Release']); }
        else acts.push(['independence', 'Declare independence']);
      } else if (mine && iAmVassal) {
        if (!game.routeBetween(me.id, p.id) && r.state !== 'war') acts.push(['route', 'Open route', !game.canOpenRoute(me.id, p.id).ok]);
        if (game.terms(me.id)?.free) {
          if (r.state === 'war') { const pc = game.offerCheck(me.id, p.id, 'peace'); acts.push(['peace', 'Offer peace', !pc.ok, pc.why]); }
          else { const wc = game.canDeclareWar(me.id, p.id); acts.push(['war', 'Declare war', !wc.ok, wc.why]); }
        }
      } else if (mine) {
        if (r.state === 'war') { acts.push(['peace', 'Offer peace']); acts.push(['vassal', 'Demand submission', !game.offerCheck(me.id, p.id, 'vassal').ok]); }
        else {
          if (!game.isVassal(p.id) && !game.vassalsOf(me.id).length) acts.push(['protect', 'Seek protection', !game.offerCheck(me.id, p.id, 'protect').ok]);
          acts.push(['war', 'Declare war', !game.canDeclareWar(me.id, p.id).ok]);
          if (r.state === 'alliance') acts.push(['endally', 'End alliance']);
          else acts.push(['alliance', 'Propose alliance']);
          if (game.routeBetween(me.id, p.id)) acts.push(['endroute', 'Close route']);
          else acts.push(['route', 'Open route', !game.canOpenRoute(me.id, p.id).ok]);
        }
        acts.push(['transit', game.transitClosed(me.id, p.id) ? 'Open our land' : 'Close our land']);
        for (const amt of [25, 100]) acts.push(['gift' + amt, `Gift ◉${amt}`, me.gold < amt, 'Gold buys goodwill: it eases their grudges against you and softens their stance for a while']);
      }
      let route = '<span class="dim">—</span>';
      const rt = game.routeBetween(me.id, p.id);
      if (rt) {
        const inc = rt.a === me.id ? rt.last?.ba : rt.last?.ab, out = rt.a === me.id ? rt.last?.ab : rt.last?.ba;
        const fmtG = (o) => Object.entries(o || {}).filter(([, n]) => n).map(([k, n]) => `${n} ${STRATEGIC[k].name.toLowerCase()}`).join(', ') || 'nothing';
        route = rt.last?.blocked ? '<span style="color:#ff9a60">blocked</span>' : rt.last?.raided != null ? `<span style="color:#ff6050">raided by ${esc(game.players[rt.last.raided].name)}</span>` : `in: ${fmtG(inc)}<br>out: ${fmtG(out)}`;
        if ((rt.idle || 0) >= 3) route += `<br><span style="color:#e0a050">idle ${rt.idle} turns: costs ${game.routeUpkeep(rt.path.length - 1)} gold/turn for nothing</span>`;
        route += `<br><span class="dim">${rt.path.length - 1} tiles${rt.transit?.length ? ', via ' + rt.transit.map(t => esc(game.players[t].name)).join(', ') : ''}</span>`;
      } else if (!game.atWar(me.id, p.id)) { const gn = game.routeGain(me.id, p.id); route = `<span class="dim">could buy ${gn.buy}, sell ${gn.sell}</span>`; }
      if (game.transitClosed(me.id, p.id)) route += '<br><span class="dim">our land is closed to them</span>';
      const lordOfP = game.overlordOf(p.id);
      const vNote = r.state === 'vassal' ? libertyHTML(r.vassal) : lordOfP != null ? `<br><span class="dim">vassal of ${esc(game.players[lordOfP].name)}</span>` : '';
      h += `<tr><td>${chip(p)}</td><td>${esc(p.name)}${p.human ? ' (human)' : ''}${vNote}</td><td>${relBadge(r.state, r, me.id)}</td><td>${att}</td><td style="font-size:12px">${route}</td><td>${acts.map(([k, l, dis, why]) => `<button data-dip="${k}" data-pid="${p.id}" ${dis ? 'disabled' : ''} title="${esc(why || '')}" style="padding:3px 7px;font-size:12px">${l}</button>`).join(' ')}</td></tr>`;
    }
    h += `</table>`;
  }
  h += subjectsHTML(me.id, mine);
  h += `<p class="dim"><b>Tributaries</b>: demand submission from a beaten enemy, or seek protection from a stronger neighbour. A vassal keeps its cities and people, pays 25% of its gold income plus surplus goods along a tribute route, and follows its overlord's wars. Liberty desire grows with distance, cultural difference and the overlord's weakness; at 100 the vassal breaks free. An overlord may annex kindred vassals, or any vassal after 30 quiet turns.</p>`;
  h += `<p class="dim"><b>Trade routes</b> (${game.routesOf(me.id).length}/${game.routeLimit(me.id)}) run between your nearest connected cities. Each turn up to ${3} goods flow each way from surplus to deficit (you keep a reserve of 4 + 3× your army's supply). Buyers pay a price per unit (${Object.entries(PRICE).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${STRATEGIC[k].name.toLowerCase()} ${v}`).join(', ')}), plus 1 per unit to every tribe whose land the route crosses. Routes cost upkeep by length. An enemy unit standing on a route seizes its shipment. A route can't pass through land closed to either partner. See the <b>Trade</b> map mode and your goods (G).</p>`;
  openModal(h);
  $('modalBody').querySelectorAll('[data-dip]').forEach(b => b.onclick = () => {
    const k = b.dataset.dip, o = +b.dataset.pid;
    let res;
    if (k === 'war') { if (!confirm(`Declare war on the ${game.players[o].name}?`)) return; res = game.declareWar(me.id, o); }
    else if (k === 'endally') res = game.breakAlliance(me.id, o);
    else if (k === 'endroute') res = game.closeRoute(me.id, o);
    else if (k.startsWith('gift')) { res = game.giveGold(me.id, o, +k.slice(4)); if (res.ok) toast(`Sent ${res.amount} gold.`); }
    else if (k === 'annex') { if (!confirm(`Absorb the ${game.players[o].name} into your realm?`)) return; res = game.annexVassal(me.id, o); }
    else if (k === 'release') res = game.releaseVassal(me.id, o);
    else if (k === 'independence') { if (!confirm(`Throw off ${game.players[o].name}'s rule? This means war.`)) return; res = game.declareIndependence(me.id); }
    else if (k === 'transit') { game.setTransit(me.id, o, !game.transitClosed(me.id, o)); res = { ok: true }; }
    else if (k === 'pact') res = game.joinPact(me.id, !game.vassalRel(me.id)?.pact);
    else {
      res = game.offer(me.id, o, k);
      if (res.ok) toast(res.pending ? 'Offer sent; they will answer on their turn.' : res.accepted ? `The ${game.players[o].name} accept!` : `The ${game.players[o].name} decline.`);
    }
    if (res && !res.ok) toast(res.why);
    refreshAll(); showDiplomacy();
  });
  $('modalBody').querySelectorAll('[data-terms]').forEach(b => b.onclick = () => {
    const [v, field, val] = b.dataset.terms.split('|');
    const change = { [field]: field === 'free' ? val === '1' : +val };
    const pre = game.previewTerms(me.id, +v, { ...game.terms(+v), ...change });
    if (pre.tighten && !pre.human && !pre.accept && !confirm(`The ${game.players[+v].name} will refuse and rise up against you (${pre.why}). Send the demand anyway?`)) return;
    const res = game.setTerms(me.id, +v, change);
    if (!res.ok) toast(res.why);
    else toast(res.pending ? 'Demand sent: they answer on their turn.' : res.applied ? 'Terms eased.' : res.accepted ? `The ${game.players[+v].name} submit to the new terms.` : `The ${game.players[+v].name} refuse: war!`);
    refreshAll(); showDiplomacy();
  });
  $('modalBody').querySelectorAll('[data-arb]').forEach(b => b.onclick = () => {
    const [a, c] = b.dataset.arb.split('|').map(Number);
    const pre = game.previewArbitration(me.id, a, c);
    if (pre.ok && !pre.human && !pre.accept && !confirm(`The ${game.players[pre.winner].name} will refuse and rise up against you. Order the truce anyway?`)) return;
    const res = game.arbitrate(me.id, a, c);
    if (!res.ok) toast(res.why);
    else toast(res.pending ? 'Order sent: they answer on their turn.' : res.accepted ? 'Truce imposed.' : 'They refuse: war!');
    refreshAll(); showDiplomacy();
  });
}

const TRIB = ['No', 'Light', 'Standard', 'Heavy'];
function termsText(t) { return `${TRIB[t.tribute].toLowerCase()} tribute (${[0, 15, 25, 40][t.tribute]}%), ${t.subsidy ? 'a subsidy of ' + [0, 3, 6, 10][t.subsidy] + ' gold a turn' : 'no subsidy'}, ${t.free ? 'a free hand in war' : 'bound to their wars'}`; }
// The overlord's panel (terms per subject, with each demand's answer shown before it is sent),
// or the subject's view of its own terms and the conspiracy.
function subjectsHTML(pid, mine) {
  let h = '';
  const subs = game.vassalsOf(pid);
  const badge = (pre) => !pre.ok ? '' : !pre.tighten ? '' : pre.human ? ` <span class="dim">(+${pre.spike} liberty; they decide)</span>` : pre.accept ? ` <span style="color:#7ddc6a">(+${pre.spike} liberty; accepts)</span>` : ` <span style="color:#ff6050">(refuses: war!)</span>`;
  if (subs.length) {
    h += `<h3>Your subjects</h3>`;
    const ps = game.pactStrength(pid);
    if (ps.members.length) h += `<p style="color:#ff8a70"><b>Conspiracy:</b> ${ps.members.map(m => esc(game.players[m].name)).join(', ')}. Their combined strength is ${Math.round(ps.ratio * 100)}% of yours (with your loyal subjects); at ${Math.round(80)}% they rise together${ps.members.length < 2 ? ', once two or more conspire' : ''}. Lower their liberty desire under 35 to break it.</p>`;
    h += `<table class="tribes"><tr><th>Subject</th><th>Tribute</th><th>Subsidy</th><th>War rights</th></tr>`;
    for (const v of subs) {
      const T = game.terms(v), r = game.vassalRel(v);
      const btn = (field, val, label) => {
        const cur = field === 'free' ? T.free === val : T[field] === val;
        const pre = game.previewTerms(pid, v, { ...T, [field]: val });
        return `<button data-terms="${v}|${field}|${field === 'free' ? (val ? 1 : 0) : val}" ${cur || !mine ? 'disabled' : ''} style="padding:2px 6px;font-size:12px;${cur ? 'border-color:#f0c060;background:#3a3420' : ''}">${label}${cur ? ' ✓' : badge(pre)}</button>`;
      };
      const ratio = game.power(v) / Math.max(1, game.power(pid));
      h += `<tr><td>${chip(game.players[v])} ${esc(game.players[v].name)}${r.pact ? ' <b style="color:#ff6050">conspiring</b>' : ''}<br><span class="dim">liberty ${Math.round(r.liberty)}/100</span> ${libertyRateHTML(v)}<span class="dim">, power ${Math.round(ratio * 100)}% of yours${r.lastSubsidy ? `, receives ${r.lastSubsidy} gold` : ''}</span></td>`;
      h += `<td>${[0, 1, 2, 3].map(k => btn('tribute', k, TRIB[k])).join(' ')}</td><td>${[0, 1, 2, 3].map(k => btn('subsidy', k, k ? '◉' + [0, 3, 6, 10][k] : 'None')).join(' ')}</td><td>${btn('free', false, 'Bound')} ${btn('free', true, 'Free hand')}</td></tr>`;
    }
    h += `</table>`;
    const wars = [];
    for (let i = 0; i < subs.length; i++) for (let j = i + 1; j < subs.length; j++) if (game.atWar(subs[i], subs[j])) wars.push([subs[i], subs[j]]);
    for (const [a, b] of wars) {
      const pre = game.previewArbitration(pid, a, b);
      h += `<p>${esc(game.players[a].name)} and ${esc(game.players[b].name)} are at war; the ${esc(game.players[pre.winner].name)} are winning. <button data-arb="${a}|${b}" ${mine ? '' : 'disabled'} style="padding:2px 8px;font-size:12px">Force a truce</button> <span class="dim">the winner's liberty +${pre.spike}, the loser's −10</span>${pre.human ? ' <span class="dim">(they decide)</span>' : pre.accept ? ' <span style="color:#7ddc6a">(accepts)</span>' : ' <span style="color:#ff6050">(refuses: war!)</span>'}</p>`;
    }
    h += `<p class="dim"><b>Terms:</b> easing them takes effect at once. Tightening them (more tribute, binding a free subject, cutting a subsidy) raises the subject's liberty desire, and it may refuse, which means war; the answer is shown beside each button before you send it. Tribute: none −1.5, light +0.5, standard +1, heavy +2.5 liberty a turn (goods tribute from standard up). A bound subject only fights your wars (+1 liberty a turn); a free hand lets it wage its own, even on your other subjects, and you share 30% of the blame. Subsidies (−0.5 per tier) pay a subject to arm, but a subject that grows strong relative to you wants freedom more. Subjects with liberty 50+ conspire together (+0.5 a turn while they do).</p>`;
  }
  const lord = game.overlordOf(pid);
  if (lord != null) {
    const T = game.terms(pid), r = game.vassalRel(pid);
    h += `<h3>Your overlord's terms</h3><p>${chip(game.players[lord])} ${esc(game.players[lord].name)}: ${termsText(T)}. Liberty desire ${Math.round(r.liberty)}/100, ${libertyRateHTML(pid)}.</p>`;
    const can = game.canJoinPact(pid);
    const others = game.pactOf(lord).filter(m => m !== pid);
    const ps = game.pactStrength(lord);
    if (r.pact) h += `<p style="color:#ff8a70">You conspire with ${others.map(m => esc(game.players[m].name)).join(', ') || 'no one yet'}. Strength ${Math.round(ps.ratio * 100)}% of your overlord's; at 80% the conspiracy rises (you with it).</p>`;
    else if (others.length) h += `<p class="dim">${others.length} of your overlord's subjects conspire against it.</p>`;
    if (mine) h += `<p><button data-dip="pact" data-pid="${lord}" ${r.pact || can.ok ? '' : 'disabled'} title="${esc(can.why || '')}">${r.pact ? 'Leave the conspiracy' : 'Join the conspiracy'}</button></p>`;
  }
  return h;
}

// ------------------------------------------------------------ goods
// Government and classes (jobs economy)
function showGov() {
  if (!game || !game.jobsOn()) return;
  const pid = R.viewer, pl = game.players[pid], cur = game.govOf(pid), G = GOVERNMENTS[cur];
  const M = game.classMood(pid), pc = v => Math.round(v * 100) + '%';
  const fills = {};
  for (const k of CLASSES) { fills[k] = { c: [0, 0], l: [0, 0] }; }
  for (const c of game.cities) if (c.owner === pid) { const C = game.classesOf(c); for (const k of CLASSES) { const F = c.classFill?.[k]; if (!F || !C[k]) continue; if (F.comfort != null) { fills[k].c[0] += C[k] * F.comfort; fills[k].c[1] += C[k]; } if (F.luxury != null) { fills[k].l[0] += C[k] * F.luxury; fills[k].l[1] += C[k]; } } }
  let h = `<h2>Government: ${G.name}</h2><p>Backed by the <b>${CLASS_NAME[G.base].toLowerCase()}</b>, whose comforts and luxuries are served first when goods run short, and whose mood counts for more. ${G.perk}</p>`;
  if (pl.disorder > 0) h += `<p style="color:#ff9a60">Disorder after the change of government: +2 unrest in every city for ${pl.disorder} more turn${pl.disorder > 1 ? 's' : ''}.</p>`;
  if (pl.govUnhappy) h += `<p style="color:#ff9a60">The ${CLASS_NAME[G.base].toLowerCase()} have been discontented for ${pl.govUnhappy} of ${GOV_FALL.turns} turns. If it goes on, the government falls.</p>`;
  if (pl.elitePlot) h += `<p style="color:#ff9a60">The elites have been plotting for ${pl.elitePlot} of ${GOV_FALL.coupTurns} turns.</p>`;
  h += `<table class="tribes"><tr><th>Class</th><th>Citizens</th><th>Wants (per head)</th><th>Comforts met</th><th>Luxuries met</th><th>Discontent</th></tr>`;
  for (const k of CLASSES) {
    const F = fills[k], wants = CLASS_BASKET[k].map(b => `${STRATEGIC[b.good].name.toLowerCase()} ${b.per >= 1 / 2 ? '1/2' : '1/' + Math.round(1 / b.per)}${b.from > 1 ? ` (level ${b.from}+)` : ''}`).join(', ');
    const m = M[k].mood;
    h += `<tr><td><b>${CLASS_NAME[k]}</b>${k === G.base ? ' ★' : ''}</td><td>${Math.round(M[k].n)}</td><td class="dim">${wants}</td><td>${F.c[1] ? pc(F.c[0] / F.c[1]) : '—'}</td><td>${F.l[1] ? pc(F.l[0] / F.l[1]) : '—'}</td><td style="color:${m >= GOV_FALL.mood ? '#ff8060' : m > 1 ? '#ffc060' : '#7ddc6a'}">${m.toFixed(1)}</td></tr>`;
  }
  h += `</table><p class="dim">Commoners work tiles, artisans staff city buildings, and elites hold about 1 seat per 5 citizens (+1 in a capital of level 3+). A city's class mix follows its jobs slowly. Discontent: 2 × comforts missing − 2 × luxuries met + half the city's unrest. A government falls when its base stays at ${GOV_FALL.mood}+ for ${GOV_FALL.turns} turns; elites shut out of power seize it after ${GOV_FALL.coupTurns}. A new government is safe from both for ${GOV_FALL.cooldown} turns.</p><h4>Reform</h4><div class="opts">`;
  for (const [k, X] of Object.entries(GOVERNMENTS)) {
    if (k === cur) continue;
    const chk = game.canReform(pid, k);
    h += `<button data-reform="${k}" ${chk.ok ? '' : 'disabled'} title="${esc(chk.why || '')}">${X.name} <small>backed by ${CLASS_NAME[X.base].toLowerCase()}. ${X.perk} ${GOV_FALL.disorder} turns of disorder.${chk.ok ? '' : ' ' + esc(chk.why)}</small></button>`;
  }
  openModal(h + '</div>');
  for (const b of document.querySelectorAll('[data-reform]')) b.onclick = () => {
    if (!confirm(`Reform into a ${GOVERNMENTS[b.dataset.reform].name.toLowerCase()}? Every city gets +2 unrest for ${GOV_FALL.disorder} turns.`)) return;
    const r = game.reform(pid, b.dataset.reform); if (!r.ok) toast(r.why); refreshAll(); showGov();
  };
}

function showGoods() {
  if (!game) return;
  const pid = R.viewer, pl = game.players[pid];
  const st = game.stock(pid), prod = game.production(pid), need = { ...game.supplyNeed(pid) }, lost = game.stranded(pid), cap = game.stockCap(pid);
  for (const gk of Object.keys(GROUPS)) if (need[gk]) { const m = game.preferredMember(pid, gk); need[m] = (need[m] || 0) + need[gk]; }
  let h = `<h2>Strategic goods <button id="btnChains" style="float:right;margin-right:40px;font-size:13px">Production chains (P)</button></h2><p class="dim">Goods come from deposits worked by improvements (at most 2 of a good per city, doubled by its specialty building) and flow into one national stockpile (cap ${cap}: 8 + 2 per city), but only from cities connected to your capital. They are spent to train advanced units and raise buildings, and every 4 units that needed a good keep consuming 1 per turn as supply. Cities of level 3+ <b>eat</b> food (level − 2 each). Hungry cities stop growing and grow restless, and cut-off cities eat only what they grow. Cities of level 4+ take one of each <b>luxury</b> (cloth, spice), largest first, and each calms them by 1. Cities of level 6+ with none grumble.</p>`;
  if (game.jobsOn()) h = h.replace(/Cities of level 3\+ <b>eat<\/b>.*?grumble\./, `Cities draw food from the stockpile only when their own farms fall short. Each class in each city consumes its own <b>comforts</b> and <b>luxuries</b>: commoners cloth (from level 3) and spice (level 5); artisans tools and fine goods; elites cloth, bronze, spice and fine goods (see Government, O). Your government's base class is served first when a good runs short; the rest share what is left in proportion to what they want. Unmet comforts raise unrest by up to 2 and fully met ones calm by 1; luxuries calm by up to 2. The stockpile keeps one turn's surplus food (${game.foodCap(pid)} now, +5 per Granary); food past it is sold along your trade routes${pl.lastFoodSold ? ` (${pl.lastFoodSold} last turn)` : ''} or spoils${pl.lastFoodSpoiled ? ` (${pl.lastFoodSpoiled} last turn)` : ''}.${game.leviesOf(pid).map(l => ` ${l.from === pid ? `You pay the ${esc(game.players[l.to].name)}` : `The ${esc(game.players[l.from].name)} pay you`} ${l.n} ${STRATEGIC[l.k].name.toLowerCase()} a turn until turn ${l.until}.`).join('')}`);
  h += `<table class="tribes"><tr><th>Good</th><th>Stock</th><th>Produced</th><th>Made / used</th><th>Army supply</th><th>Cities ${game.jobsOn() ? 'use' : 'eat'}</th><th>Stranded</th><th>Comes from</th><th>Used by</th></tr>`;
  for (const k of GOOD_KEYS) {
    if (!game.jobsOn() && RECIPES[k]?.jobs) continue;
    const G = STRATEGIC[k];
    const inGroup = Object.entries(GROUPS).filter(([, ms]) => ms.includes(k)).map(([gk]) => gk);
    const users = [...Object.entries(UNITS).filter(([, U]) => U.needs?.[k] || inGroup.some(gk => U.needs?.[gk])).map(([, U]) => U.name + (U.needs?.[k] ? '' : '*')), ...Object.entries(BUILDINGS).filter(([, B]) => B.needs?.[k]).map(([, B]) => B.name), ...Object.entries(RECIPES).filter(([, R]) => R.inputs[k]).map(([p]) => '→ ' + STRATEGIC[p].name)];
    if (k === 'food') users.unshift(game.jobsOn() ? `cities short of their own food; your army (1 per 2 soldiers beyond one per city: ${game.armyFood(pid)}/turn now${pl.armyHunger ? ', <b style="color:#ff8060">hungry!</b>' : ''})` : 'cities of level 3+ (level − 2 each)');
    if (game.jobsOn()) for (const [imp, TI] of Object.entries(TILE_INPUTS)) {
      if (TI.want === k) users.push(`${IMPROVEMENTS[imp].name} tiles`);
      else if (TI.subs.includes(k)) users.push(`${IMPROVEMENTS[imp].name} tiles (for half)`);
    }
    const bk = game.jobsOn() && BASKET.find(b => b.good === k);
    if (bk) users.unshift(`cities of level ${bk.from}+ (1 per ${Math.round(1 / bk.per)} citizens, a ${bk.tier})`);
    else if (!game.jobsOn() && LUXURIES.includes(k)) users.unshift('cities of level 4+ (1 each, −1 unrest)');
    const srcCities = game.cities.filter(c => c.owner === pid && game.cityProduction(c)[k]).map(c => `${esc(c.name)}${game.isConnected(c) ? '' : ' ⚠'}`);
    h += `<tr><td><i style="display:inline-block;width:10px;height:10px;background:${G.color};border:1px solid #111;margin-right:5px"></i><b>${G.name}</b></td><td>${st[k]}</td><td>+${prod[k]}</td><td>${pl.lastMade?.[k] ? '+' + pl.lastMade[k] : pl.lastUsed?.[k] ? '−' + pl.lastUsed[k] : '—'}</td><td>${need[k] ? '−' + need[k] : '—'}${pl.unsupplied?.[k] ? ' <b style="color:#ff8060">short!</b>' : ''}</td><td>${k === 'food' ? `−${pl.lastEaten || 0} <span class="dim">of ${game.goodDemand(pid, 'food') - (need.food || 0)} wanted</span>` : bk ? `−${pl.lastLux?.[k] || 0} <span class="dim">of ${game.goodDemand(pid, k) - (need[k] || 0) - game.inputDemand(pid, k)} wanted</span>` : !game.jobsOn() && LUXURIES.includes(k) ? `−${pl.lastLux?.[k] || 0} <span class="dim">of ${game.cities.filter(c => c.owner === pid && c.level >= 4).length} wanted</span>` : '—'}</td><td>${lost[k] ? `<span style="color:#ff9a60">${lost[k]} lost</span>` : '—'}</td><td class="dim">${srcCities.join(', ') || G.from}</td><td class="dim">${users.join(', ')}</td></tr>`;
  }
  const flows = {};
  for (const r of game.routesOf(pid)) {
    const inc = r.a === pid ? r.last?.ba : r.last?.ab, out = r.a === pid ? r.last?.ab : r.last?.ba;
    for (const [k, n] of Object.entries(inc || {})) (flows[k] ||= { in: 0, out: 0 }).in += n;
    for (const [k, n] of Object.entries(out || {})) (flows[k] ||= { in: 0, out: 0 }).out += n;
  }
  h += `</table><p class="dim">* uses any metal: iron first, then bronze.${game.has(pid, 'ironworking') ? '' : ' Iron ore deposits yield nothing until you know Iron Working.'}</p><p>Last turn's trade: ${GOOD_KEYS.filter(k => flows[k]).map(k => `${STRATEGIC[k].name} +${flows[k].in}/−${flows[k].out}`).join(', ') || 'none'}.</p><p class="dim">⚠ = cut off from the capital. Specialty buildings double goods in their city: ${Object.entries(GOOD_DOUBLER).map(([b, ks]) => `${BUILDINGS[b].name} → ${ks.map(k => STRATEGIC[k].name.toLowerCase()).join(' & ')}`).join(', ')}.</p>
  <h3>Production chains</h3>${Object.entries(RECIPES).map(([prod, R]) => `<p><b>${STRATEGIC[prod].name}</b> = ${Object.entries(R.inputs).map(([k, q]) => `${q} ${STRATEGIC[k].name.toLowerCase()}`).join(' + ')}, made at a ${BUILDINGS[R.building].name} (up to ${R.rate}/turn each, in connected cities). Your capacity: ${game.workshops(pid)[prod] || 0}/turn. Last turn: made ${pl.lastMade?.[prod] || 0}. Raw inputs are only kept in reserve if you have a workshop to feed; otherwise they are sold along trade routes.</p>`).join('')}`;
  openModal(h);
  $('btnChains').onclick = showChains;
}

// ------------------------------------------------------------ production chains
// A live diagram built from the data: raw goods -> workshops -> products -> what consumes them.
// Edge width shows last turn's flow; red outlines mark shortages.
function chainModel(pid) {
  const pl = game.players[pid];
  const recipes = Object.entries(RECIPES).filter(([, R]) => !R.jobs || game.jobsOn());
  const goods = GOOD_KEYS.filter(k => game.jobsOn() || !RECIPES[k]?.jobs);
  const produced = new Set(recipes.map(([p]) => p));
  const raw = goods.filter(k => !produced.has(k));
  const shops = recipes.map(([prod, R]) => ({ id: 'w:' + prod, prod, R }));
  const prods = recipes.map(([p]) => p);
  // consumers, grouped by the good (or group) they need
  const cons = [], edges = [];
  const sn = game.supplyNeed(pid);
  const unitsBy = {};
  for (const U of Object.values(UNITS)) for (const k of Object.keys(U.needs || {})) (unitsBy[k] ||= []).push(U.name);
  for (const [k, names] of Object.entries(unitsBy)) {
    const id = 'u:' + k;
    cons.push({ id, title: `Units needing ${GROUPS[k] ? 'metal' : STRATEGIC[k].name.toLowerCase()}`, sub: `${pl.unsupplied?.[k] ? 'SHORT · ' : ''}supply ${sn[k] || 0}/turn · ${names.join(', ')}`, short: !!pl.unsupplied?.[k] });
    const from = GROUPS[k] || [k];
    for (const m of from) edges.push({ from: 'g:' + m, to: id, flow: GROUPS[k] ? (game.preferredMember(pid, k) === m ? sn[k] || 0 : 0) : sn[k] || 0, color: STRATEGIC[m].color, alt: GROUPS[k] && game.preferredMember(pid, k) !== m });
  }
  const bldBy = {};
  for (const B of [...Object.values(BUILDINGS), ...Object.values(WONDERS)]) for (const k of Object.keys(B.needs || {})) (bldBy[k] ||= []).push(B.name);
  if (Object.keys(bldBy).length) {
    cons.push({ id: 'b', title: 'Construction', sub: 'one-off costs: ' + Object.keys(bldBy).map(k => STRATEGIC[k].name.toLowerCase()).join(', ') });
    for (const k of Object.keys(bldBy)) edges.push({ from: 'g:' + k, to: 'b', flow: 0, color: STRATEGIC[k].color, dashed: true });
  }
  const fd = game.goodDemand(pid, 'food') - (sn.food || 0) - game.armyFood(pid);
  if (game.jobsOn()) {
    const af = game.armyFood(pid);
    cons.push({ id: 'a:food', title: 'Army: food', sub: `${pl.lastArmyFood || 0} of ${af} eaten${pl.armyHunger ? ` — hungry ${pl.armyHunger} turn${pl.armyHunger > 1 ? 's' : ''}` : ''}`, short: !!pl.armyHunger });
    edges.push({ from: 'g:food', to: 'a:food', flow: pl.lastArmyFood || 0, color: STRATEGIC.food.color });
    const tu = pl.lastTileUse || {};
    const ins = [...new Set(Object.values(TILE_INPUTS).flatMap(TI => [TI.want, ...TI.subs]))];
    cons.push({ id: 't:in', title: 'Tiles: large farms, mines', sub: `${Object.entries(tu).map(([k, n]) => `${n} ${STRATEGIC[k].name.toLowerCase()}`).join(', ') || 'nothing'} used last turn` });
    for (const k of ins) edges.push({ from: 'g:' + k, to: 't:in', flow: tu[k] || 0, color: STRATEGIC[k].color, alt: !Object.values(TILE_INPUTS).some(TI => TI.want === k) });
  }
  const hungry = game.cities.filter(c => c.owner === pid && c.hunger > 0.3).length;
  cons.push({ id: 'c:food', title: 'Cities: food', sub: `eat ${pl.lastEaten || 0} of ${fd} wanted${hungry ? ` — ${hungry} hungry` : ''}`, short: hungry > 0 });
  edges.push({ from: 'g:food', to: 'c:food', flow: pl.lastEaten || 0, color: STRATEGIC.food.color });
  if (game.jobsOn()) {
    for (const [t, title] of [['comfort', 'Cities: comforts'], ['luxury', 'Cities: luxuries']]) {
      const cs = game.cities.filter(c => c.owner === pid && c.basket?.[t] != null);
      const avg = cs.length ? cs.reduce((a, c) => a + c.basket[t], 0) / cs.length : 1;
      cons.push({ id: 'c:' + t, title, sub: cs.length ? `${Math.round(avg * 100)}% of wants met in ${cs.length} cities` : 'no city wants them yet', short: cs.length && avg < 1 });
      for (const b of BASKET.filter(b => b.tier === t)) edges.push({ from: 'g:' + b.good, to: 'c:' + t, flow: pl.lastLux?.[b.good] || 0, color: STRATEGIC[b.good].color });
    }
  } else {
    const big = game.cities.filter(c => c.owner === pid && c.level >= 4).length;
    const served = game.cities.filter(c => c.owner === pid && c.lux?.length).length;
    cons.push({ id: 'c:lux', title: 'Cities: luxuries', sub: `${served} of ${big} large cities served` });
    for (const k of LUXURIES) edges.push({ from: 'g:' + k, to: 'c:lux', flow: pl.lastLux?.[k] || 0, color: STRATEGIC[k].color });
  }
  for (const sp of shops) {
    for (const k of Object.keys(sp.R.inputs)) edges.push({ from: 'g:' + k, to: sp.id, flow: pl.lastUsed?.[k] || 0, color: STRATEGIC[k].color });
    edges.push({ from: sp.id, to: 'g:' + sp.prod, flow: pl.lastMade?.[sp.prod] || 0, color: STRATEGIC[sp.prod].color });
  }
  return { raw, shops, prods, cons, edges };
}

function fit(t, n) { n = Math.floor(n); return t.length > n ? t.slice(0, n - 1) + '…' : t; }

function showChains() {
  if (!game) return;
  const pid = R.viewer, pl = game.players[pid];
  const M = chainModel(pid);
  const st = game.stock(pid), prod = pl.lastProd || {};
  const flows = {};
  for (const r of game.routesOf(pid)) {
    const inc = r.a === pid ? r.last?.ba : r.last?.ab, out = r.a === pid ? r.last?.ab : r.last?.ba;
    for (const [k, n] of Object.entries(inc || {})) (flows[k] ||= { in: 0, out: 0 }).in += n;
    for (const [k, n] of Object.entries(out || {})) (flows[k] ||= { in: 0, out: 0 }).out += n;
  }
  const W = 1040, NH = 50, GAP = 10, X = [10, 300, 520, 770], NW = [210, 170, 190, 260];
  const pos = {};
  const place = (col, ids) => ids.forEach((id, k) => { pos[id] = { x: X[col], y: 40 + k * (NH + GAP), w: NW[col] }; });
  place(0, M.raw.map(k => 'g:' + k));
  // workshops and products line up with their first input
  const used = new Set();
  M.shops.forEach((sp, k) => {
    const firstIn = Object.keys(sp.R.inputs)[0];
    let y = pos['g:' + firstIn]?.y ?? 40 + k * (NH + GAP);
    while (used.has(y)) y += NH + GAP;
    used.add(y);
    pos[sp.id] = { x: X[1], y, w: NW[1] };
    pos['g:' + sp.prod] = { x: X[2], y, w: NW[2] };
  });
  place(3, M.cons.map(c => c.id));
  const H = Math.max(...Object.values(pos).map(p => p.y)) + NH + 20;
  const goodNode = (k) => {
    const G = STRATEGIC[k], f = flows[k];
    const net = (prod[k] || 0) + (pl.lastMade?.[k] || 0);
    const short = pl.unsupplied?.[k] || (game.goodDemand(pid, k) > net && st[k] < game.goodDemand(pid, k));
    return { title: G.name, sub: `stock ${st[k]} · +${net}/turn${f ? ` · trade +${f.in}/−${f.out}` : ''}`, color: G.color, short };
  };
  let svg = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;background:#0e1620;border-radius:8px;font-family:system-ui,sans-serif">`;
  svg += [['Raw goods', 0], ['Workshops', 1], ['Products', 2], ['Uses', 3]].map(([t, c]) => `<text x="${X[c]}" y="22" fill="#8a96a8" font-size="13" font-weight="700">${t}</text>`).join('');
  // edges under nodes
  for (const e of M.edges) {
    const a = pos[e.from], b = pos[e.to];
    if (!a || !b) continue;
    const x1 = a.x + a.w, y1 = a.y + NH / 2, x2 = b.x, y2 = b.y + NH / 2, mx = (x1 + x2) / 2;
    const w = e.flow ? 2 + Math.min(9, e.flow * 1.3) : 1.5;
    svg += `<path d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}" fill="none" stroke="${e.color}" stroke-width="${w}" stroke-opacity="${e.flow ? 0.85 : 0.35}" ${e.dashed || e.alt ? 'stroke-dasharray="5 4"' : ''}/>`;
    if (e.flow) svg += `<text x="${mx}" y="${(y1 + y2) / 2 - 4}" fill="#e8e6df" font-size="11" text-anchor="middle" stroke="#0e1620" stroke-width="3" paint-order="stroke">${e.flow}</text>`;
  }
  const node = (id, n) => {
    const p = pos[id];
    if (!p) return '';
    return `<g><rect x="${p.x}" y="${p.y}" width="${p.w}" height="${NH}" rx="7" fill="#1a2635" stroke="${n.short ? '#ff5a40' : '#3a4a60'}" stroke-width="${n.short ? 2.5 : 1}"/>`
      + (n.color ? `<rect x="${p.x}" y="${p.y}" width="7" height="${NH}" rx="3" fill="${n.color}"/>` : '')
      + `<text x="${p.x + 14}" y="${p.y + 20}" fill="#fff" font-size="13" font-weight="700">${esc(fit(n.title, (p.w - 20) / 7.8))}</text>`
      + `<text x="${p.x + 14}" y="${p.y + 38}" fill="${n.short ? '#ff9a80' : '#9aa6b8'}" font-size="11"><title>${esc(n.sub)}</title>${esc(fit(n.sub, (p.w - 20) / 5.9))}</text></g>`;
  };
  for (const k of M.raw) svg += node('g:' + k, goodNode(k));
  for (const sp of M.shops) {
    const n = game.cities.filter(c => c.owner === pid && c.buildings.includes(sp.R.building)).length;
    const cap = game.workshops(pid)[sp.prod] || 0;
    svg += node(sp.id, { title: BUILDINGS[sp.R.building].name, sub: `${n} built · capacity ${cap}/turn`, short: n > 0 && !cap });
    svg += node('g:' + sp.prod, goodNode(sp.prod));
  }
  for (const c of M.cons) svg += node(c.id, c);
  svg += `</svg>`;
  let h = `<h2>Production chains <span class="dim">— ${esc(pl.name)}, last turn</span></h2>`;
  h += `<p class="dim">Lines run from raw goods through workshops to what uses them; thickness and numbers show last turn's flow. Dashed lines are one-off costs or a fallback (bronze stands in for iron). Red outlines mark shortages. Trade figures are what moved along your routes.</p>${svg}`;
  h += `<p><button id="btnBackGoods">Goods table (G)</button></p>`;
  openModal(h);
  $('btnBackGoods').onclick = showGoods;
}

// ------------------------------------------------------------ histomap
// Streams of relative power through time, stacked side by side like the classic
// "Histomap": time runs downward, width is each tribe's share of world power.
// Rebellions are drawn next to the tribe they broke from.
function histomapOrder() {
  const kids = {}, order = [];
  // rebellions sit beside the tribe they rose against; tributaries beside their usual overlord
  const lordCount = {};
  for (const row of game.history || []) for (const [v, o] of Object.entries(row.lord || {})) ((lordCount[v] ||= {})[o] = (lordCount[v][o] || 0) + 1);
  const parentOf = {};
  for (const p of game.players) {
    if (p.rebel && p.rebelFrom != null) parentOf[p.id] = p.rebelFrom;
    else if (lordCount[p.id]) parentOf[p.id] = +Object.entries(lordCount[p.id]).sort((a, b) => b[1] - a[1])[0][0];
  }
  // avoid cycles (a vassal that later ruled its overlord)
  for (const id of Object.keys(parentOf)) { let x = parentOf[id], guard = 0; while (x != null && guard++ < 50) { if (x == id) { delete parentOf[id]; break; } x = parentOf[x]; } }
  for (const [c, par] of Object.entries(parentOf)) (kids[par] ||= []).push(+c);
  const visit = (id) => { order.push(id); for (const k of kids[id] || []) visit(k); };
  for (const p of game.players) if (parentOf[p.id] == null) visit(p.id);
  return order;
}

function histoHatch(ctx, color) {
  const c = document.createElement('canvas');
  c.width = c.height = 8;
  const x = c.getContext('2d');
  x.strokeStyle = color; x.lineWidth = 2.4;
  x.beginPath(); for (const o of [-8, 0, 8]) { x.moveTo(o, 8); x.lineTo(o + 8, 0); } x.stroke();
  return ctx.createPattern(c, 'repeat');
}

function drawHistomap(cv) {
  const hist = game.history || [];
  const ctx = cv.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth || 900, H = Math.max(420, Math.min(900, hist.length * 9 + 60));
  cv.style.height = H + 'px';
  cv.width = W * dpr; cv.height = H * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#0e1620'; ctx.fillRect(0, 0, W, H);
  if (hist.length < 2) { ctx.fillStyle = '#ccc'; ctx.font = '14px sans-serif'; ctx.fillText('Not enough history yet.', 20, 30); return; }
  const L = 46, T = 12, PW = W - L - 10, PH = H - T - 12;
  const order = histomapOrder();
  const y = (k) => T + (k / (hist.length - 1)) * PH;
  const edges = {}; // id -> [[left,right] per row]
  hist.forEach((row, k) => {
    const total = Object.values(row.pw).reduce((a, b) => a + b, 0) || 1;
    let x = L;
    for (const id of order) {
      const w = (row.pw[id] || 0) / total * PW;
      (edges[id] ||= [])[k] = [x, x + w];
      x += w;
    }
  });
  // streams
  for (const id of order) {
    const e = edges[id];
    if (!e || !e.some(([a, b]) => b - a > 0.01)) continue;
    ctx.beginPath();
    e.forEach(([a], k) => k ? ctx.lineTo(a, y(k)) : ctx.moveTo(a, y(k)));
    for (let k = e.length - 1; k >= 0; k--) ctx.lineTo(e[k][1], y(k));
    ctx.closePath();
    ctx.fillStyle = game.players[id].color; ctx.fill();
    ctx.strokeStyle = game.players[id].color2 || 'rgba(0,0,0,0.55)'; ctx.lineWidth = 1.2; ctx.stroke();
  }
  // dark ages: a grey veil over the stream
  for (let k = 0; k < hist.length - 1; k++) {
    for (const id of hist[k].dark || []) {
      const e = edges[id];
      if (!e || !e[k] || !e[k + 1]) continue;
      ctx.beginPath();
      ctx.moveTo(e[k][0], y(k)); ctx.lineTo(e[k][1], y(k)); ctx.lineTo(e[k + 1][1], y(k + 1)); ctx.lineTo(e[k + 1][0], y(k + 1));
      ctx.closePath();
      ctx.fillStyle = 'rgba(20,24,30,0.55)'; ctx.fill();
    }
  }
  // tributary periods: the vassal's stream is striped in its overlord's colour
  for (let k = 0; k < hist.length - 1; k++) {
    for (const [v, o] of Object.entries(hist[k].lord || {})) {
      const e = edges[v];
      if (!e || !e[k] || !e[k + 1] || !game.players[o]) continue;
      ctx.beginPath();
      ctx.moveTo(e[k][0], y(k)); ctx.lineTo(e[k][1], y(k)); ctx.lineTo(e[k + 1][1], y(k + 1)); ctx.lineTo(e[k + 1][0], y(k + 1));
      ctx.closePath();
      ctx.fillStyle = histoHatch(ctx, game.players[o].color); ctx.fill();
    }
  }
  // time axis
  ctx.font = '11px sans-serif'; ctx.textAlign = 'right';
  const step = hist.length > 120 ? 20 : 10;
  hist.forEach((row, k) => {
    if (row.t % step !== 0 && k !== 0) return;
    ctx.strokeStyle = 'rgba(255,255,255,0.12)'; ctx.beginPath(); ctx.moveTo(L, y(k)); ctx.lineTo(L + PW, y(k)); ctx.stroke();
    ctx.fillStyle = '#aab'; ctx.fillText('T' + row.t, L - 6, y(k) + 4);
  });
  // labels at each stream's widest point
  ctx.textAlign = 'center';
  for (const id of order) {
    const e = edges[id];
    if (!e) continue;
    let bk = 0, bw = 0;
    e.forEach(([a, b], k) => { if (b - a > bw) { bw = b - a; bk = k; } });
    const name = game.players[id].name;
    const fs = Math.min(15, Math.max(9, bw / (name.length * 0.62)));
    if (bw < name.length * 9 * 0.62 * 0.9) continue;
    const [a, b] = e[bk];
    const ky = Math.min(Math.max(y(bk), T + 14), T + PH - 8);
    const c = game.players[id].color;
    const lum = parseInt(c.slice(1, 3), 16) * 0.3 + parseInt(c.slice(3, 5), 16) * 0.59 + parseInt(c.slice(5, 7), 16) * 0.11;
    ctx.font = `bold ${fs}px sans-serif`;
    ctx.fillStyle = lum > 140 ? '#111' : '#fff';
    ctx.fillText(name.toUpperCase(), (a + b) / 2, ky);
  }
}

function histomapHTML() {
  return `<canvas id="histo" style="width:100%;height:480px;border-radius:8px"></canvas><p class="dim">Time flows downward. Each stream's width is that tribe's share of world power (cities, city levels, armies). Rebellions appear beside the tribe they rose against, and tributaries beside their overlord. A stream striped in another tribe's colour was that tribe's vassal at the time; a darkened stretch is a Dark Age.</p>`;
}

function showHistomap(fromWin) {
  openModal(`<h2>The Histomap of this world</h2>${histomapHTML()}<p><button id="btnHistoBack">Back</button></p>`);
  requestAnimationFrame(() => drawHistomap($('histo')));
  $('btnHistoBack').onclick = () => (fromWin ? showWin() : showTribes());
}

function showRazeChoice(c) {
  if (!game.cities.includes(c)) return;
  const adv = game.razeAdvice(c, c.owner);
  const people = game.cultures?.[c.culture] || null;
  let h = `<h2>${esc(c.name)} has fallen to you</h2>`;
  h += `<p>Level ${c.level} ${SPECIALTY[c.specialty].name} city${people ? `, home to the <b style="color:${people.color}">${esc(people.name)}</b>` : ''}. ${c.buildings.length ? 'Surviving buildings: ' + c.buildings.map(b => BUILDINGS[b].name).join(', ') + '.' : 'Nothing of note survived the sack.'}</p>`;
  h += `<p class="dim">Advisors: ${adv.reasons.map(esc).join(' · ')}.</p>`;
  h += `<p><b>${adv.raze ? 'Your advisors favour razing it.' : 'Your advisors favour keeping it.'}</b> Razing frees the land and spares you its unrest, but its people${people && people.alive ? ` and the ${esc(people.name)}` : ''} will not forget.</p>`;
  h += `<p><button id="btnKeep" class="${adv.raze ? '' : 'primary'}">Keep the city</button> <button id="btnRaze" class="${adv.raze ? 'primary' : ''}" style="${adv.raze ? '' : 'background:#5a2020'}">Raze it</button></p>`;
  h += releaseButtons(c, true);
  openModal(h);
  bindRelease(c, true);
  $('btnKeep').onclick = () => { game.keepCity(c); closeModal(); };
  $('btnRaze').onclick = () => { const r = game.razeByChoice(c); if (!r.ok) toast(r.why); closeModal(); deselect(); refreshAll(); };
}

// Release a city as a client realm, or grant it to one of your subjects nearby.
function releaseButtons(c, onCapture) {
  const rel = game.canReleaseCity(c);
  const targets = game.grantTargets(c);
  if (!rel.ok && !targets.length) return '';
  const cul = game.cultures?.[c.culture];
  let h = `<p class="dim">${onCapture ? 'Or rule it indirectly:' : 'Indirect rule:'} a <b>client</b> is a new tribe of the city's own people, subject to you from the start (its liberty desire starts low if its people are kin to yours, high if they are kin to the tribe you took it from). A <b>grant</b> hands the city to one of your subjects; it then answers to their culture, not yours.</p><p>`;
  h += `<button data-rel="client" ${rel.ok ? '' : 'disabled'} title="${esc(rel.why || '')}">Release as a client realm</button> `;
  for (const v of targets) {
    const V = game.players[v], kin = cul && game.related(c.culture, V.culture);
    h += `<button data-rel="grant" data-v="${v}">${chip(V)} Grant to the ${esc(V.name)}${kin ? ' <span class="dim">(kindred)</span>' : ''}</button> `;
  }
  return h + '</p>';
}
function bindRelease(c, inModal) {
  $('modalBody').querySelectorAll('[data-rel]').forEach(b => b.onclick = () => {
    const r = b.dataset.rel === 'client' ? game.releaseCity(c) : game.grantCity(c, +b.dataset.v);
    if (!r.ok) { toast(r.why); return; }
    if (inModal) closeModal();
    deselect(); refreshAll();
  });
}

function showLeave() {
  if (!game) { $('menu').classList.remove('hidden'); return; }
  openModal(`<h2>Leave this game?</h2><p class="dim">The game is saved. You can continue it from the main menu.</p>${histomapHTML()}<p><button class="primary" id="btnLeave">Main menu</button> <button id="btnStay">Back to game</button></p>`);
  requestAnimationFrame(() => drawHistomap($('histo')));
  $('btnStay').onclick = closeModal;
  $('btnLeave').onclick = () => {
    closeModal();
    try { if (localStorage.getItem(SAVE_KEY)) $('btnContinue').classList.remove('hidden'); } catch { }
    $('menu').classList.remove('hidden');
    $('menu').onclick = (e) => { if (e.target.id === 'menu') $('menu').classList.add('hidden'); };
  };
}

function showHelp() {
  let h = `<div class="help"><h2>How to play Tyrrainy</h2>
  <p>Lead a tribe across a hex world. There are no fixed factions: <b>every city takes its specialty from the land it is founded on</b> — plains, hilltop, coastal, riverside, forest, desert, steppe, marsh or mountain. Each specialty has its own bonus, unique unit and unique building.</p>
  <h3>Homeland & culture</h3>
  <p>Your tribe has a homeland (the land your capital started on). Cities on that land are <b>Homeland</b> (+1 gold, cheaper uniques). Similar lands are <b>Kin</b>. Distant lands are <b>Foreign</b> (−1 gold, uniques +2) or <b>Alien</b> (−2 gold, no specialty building). Foreign cities slowly integrate (every 10 turns, 5 with a Shrine) and the Assimilation tech softens penalties. Your units also move freely across your homeland terrain.</p>
  <p><b>Traditions:</b> own three Homeland/Kin cities of one land type and all your cities may train that land's unique unit.</p>
  <h3>Economy</h3>
  <ul><li>Gold comes from cities every turn. Spend it on units, techs, buildings and tile improvements.</li>
  <li>Click a tile inside your borders to build an improvement (farm, mine, lumber camp…). Classic economy: improvements add pop; when pop fills the bar, the city levels up and earns more. Level 4 cities expand their borders.</li>
  <li>Citizens &amp; jobs economy: a city's level is its number of citizens. Each citizen works one tile of the city's land or one building slot (workshop, Lumber Mill, Shrine, Market). Every tile yields only while someone works it: bare land gives a little (plains 2 food, hills 2 labor, forest 1 food + 1 labor, and so on; a river adds 1 food), improvements give more. Labor builds units, buildings and improvements. Cities grow from surplus food (the city tile gives 3, each citizen eats 1, big cities eat more) and starve if short. Only so much food a turn turns into people: the growth cap is the city's size (a level 7 city up to 7 a turn), and half of it depends on needs, a quarter each for comforts and luxuries met (Growth focus ignores needs). Food past it goes to the national stockpile, which keeps one turn's surplus (at least 4, +5 per Granary, which any city can build; plains cities also get +1 food per worked farm from theirs); the rest is sold along your trade routes to partners short of food, and what no one buys spoils. Some improvements draw inputs from the stockpile each turn: a <b>Large Farm</b> (upgrade of a Farm, Irrigation) and a <b>Mine</b> use 1 plank for their bonus; timber (or stone, for farms) will do for half the bonus, and with nothing they give only their base yield. A <b>Lumber Mill</b> saws timber into planks; a mine with no ore digs 1 labor (2 when supplied). Soldiers eat food from the stockpile instead of gold: each city feeds one, the rest eat 1 per 2 units, and a hungry army fights weaker and, after 3 turns, loses its cheapest unit each turn. Cities learn a little from the kinds of goods they used in the last 5 turns. Ruins may hold survivors who join your nearest city. A governor assigns jobs every turn; set a city's focus or pin citizens from the city panel or a tile. Citizens fall into three <b>classes</b>: commoners work tiles, artisans staff city buildings, and elites hold about 1 seat per 5 citizens (+1 in a capital of level 3+); a city's mix follows its jobs slowly. Each class wants its own goods: commoners cloth (from level 3) and spice (from level 5), artisans tools and fine goods, elites cloth, bronze, spice and fine goods. A city's comforts and luxuries met are its classes' averaged by head count and by the weight your <b>government</b> gives each (open it with O or by clicking your people's tag). A Chiefdom (elites) feeds two soldiers per city; a Merchant council (artisans) gets an extra trade route, fuller routes and more from workshops; an Assembly (commoners) grows and works faster but elites resent it. The government serves its base first when goods run short. If the base stays discontented for 8 turns the government falls to the class with the most weight, and elites shut out of power seize it after 10; each change brings 3 turns of disorder (+2 unrest everywhere). You can also reform deliberately, once every 20 turns. A Toolmaker makes tools from timber + stone; Artisans make fine goods from cloth + copper. Unmet comforts add up to 2 unrest, fully met ones take 1 away, and luxuries take away up to 2. Losing goods people are used to hurts more: up to 5 unrest for comforts and 4 for luxuries, fading over about 20 turns as they get used to less. A city that makes or digs a comfort or luxury it wants, and still goes short, resents seeing it sent elsewhere (up to 2). Restless cities lose 10% of their labor and goods per point of unrest above 2. Each comfort your realm keeps fully supplied lets it hold 1 more city before sprawl unrest, each luxury 2 more, so a realm that loses its goods feels it everywhere at once. A realm short of a good for 5 turns looks to those who have it: it trades if it can, a much stronger one demands it as a levy (3 a turn for 10 turns), and a long shortage or a refusal can lead to war. Trade routes carry up to 6 goods each way, and you can hold 1 route per 3 cities. Buildings cost gold upkeep each turn: a tenth of their build cost (a 5-labor building costs 0.5), half for a job building nobody works, with the first 1 gold in each city free. From a city's panel you can <b>idle</b> a building (it stops working and pays half upkeep; waking it costs a quarter of its build in labor) or <b>abandon</b> it (no upkeep, but it falls into ruin after 20 turns; restoring it before then costs half its build). An empty treasury idles buildings on its own, empty job buildings first, then the costliest; calming buildings are spared.</li>
  <li>Train <b>Settlers</b> to found new cities — choose the land wisely. Settlers get pricier with every city.</li>
  <li>Your unit cap is the sum of (city level + 1). ${game?.jobsOn?.() ? 'In the jobs economy units cost no gold: they eat food (see above).' : 'Each city feeds 2 units for free; every extra unit costs 1 gold of upkeep per turn.'}</li></ul>
  <h3>Labor</h3>
  <p>Every city has its own <b>labor</b> (⚒): 2 + its level per turn, +1 for the capital, +1 with its specialty building, halved while hungry, and it stores up to 4 turns' worth. Units, buildings and wonders cost the city's labor, tile improvements and repairs cost the labor of the city that works the tile, and nothing is built with gold any more. A city may complete as many projects in a turn as its labor allows. If it's short, you can <b>hurry</b> the work: each missing labor point costs 3 gold, and each project already completed in that city this turn makes hurrying 50% dearer. The button shows the price. So big, developed cities build armies and wonders, frontier towns develop slowly unless you pay, and losing a core city costs you making power, not just taxes.</p>
  <h3>Upgrades</h3><p>A unit standing in one of your cities can be re-equipped as a later type (Warrior → Swordsman → Legionary, Defender → Legionary, Rider → Knight, Slinger → Archer). It costs the difference in labor (at least 2) from that city plus the new type's goods, keeps veteran status and its share of health, and uses the unit's turn.</p>
  <h3>Roads & projects</h3>
  <p><b>Roads</b>: any land tile in your territory, or next to your road network, can carry a road, paid in labor (2, or 3 in rough land, 4 on mountains) by your nearest city. Moving from road to road costs half a move for <i>anyone</i>, enemies included, and trade routes along roads are cheaper to run. A city's <b>Extend roads</b> project builds the next stretch toward its nearest unconnected neighbour.</p>
  <p>Other <b>projects</b> soak up spare labor: <b>Scholars</b> turn labor into knowledge (4 : 1), <b>Public games</b> are a festival paid in labor rather than gold, and <b>Drill</b> makes the city's garrison veteran.</p>
  <h3>Grand projects</h3>
  <p>Once you know the right technology, a connected city can <b>begin</b> a grand project, paying its goods up front. Every city connected to the site then gives labor until it's done (use the project's button in each city), but the site can only take in 10 + 2×its level a turn, so a grand project always takes several turns. Its effect belongs to <i>whoever holds the site</i>: lose the city and you lose the project, or a half-built one; take an enemy's and it's yours.</p>
  <ul><li><b>Great Library</b> (Philosophy): +25% knowledge, tech upkeep −25%.</li>
  <li><b>Royal Road</b> (Pathfinding): road moves cost ⅓, trade route upkeep halved, +1 trade route.</li>
  <li><b>Grand Arsenal</b> (Iron Working): units cost 1 less labor, upgrades half price, lighter army supply.</li>
  <li><b>Imperial Granaries</b> (Engineering): every city eats 1 less food.</li></ul>
  <h3>Knowledge</h3>
  <p>Research is paid in <b>knowledge</b> (✦), not gold. Each city gives 0.5 + 0.5 per level, the capital +1, each Shrine and Market +2, and each active trade route +1 (+2 with an unrelated people: ideas travel with goods). Philosophy adds 25%. Vassals pass a quarter of theirs to their overlord. Tech costs rise with tier and with your number of cities.</p>
  <h3>Technology upkeep & dark ages</h3>
  <p>(Game option, on by default.) Everything you know costs knowledge every turn: 1, 2, 3 or 4 per tech by tier. A subject pays nothing for what its overlord knows. Upkeep halves if a trade partner, vassal or overlord also knows it, and drops a further 25% if any tribe at peace with you does: <b>contact keeps ideas alive, isolation is expensive</b>. Your knowledge stock is the buffer. When it runs dry, decline builds; at 10 you must let a technology go, and you choose which. Only knowledge nothing else depends on can be lost, so the most advanced goes first. What you've built keeps working. Forgotten techs are cheaper to relearn. Two losses within 10 turns bring on a <b>Dark Age</b>, which lifts after 15 turns without further losses. You may also let a tech fade on purpose from the tech screen.</p>
  <h3>Unrest</h3>
  <p>Every city feels <b>pressure</b>:</p>
  <ul><li>a sprawling realm (+1 per 2 cities past 4; under the jobs economy, +1 city per comfort and +2 per luxury kept fully supplied);</li>
  <li>foreign or alien culture;</li>
  <li>recent conquest;</li>
  <li>crowding (level 4+);</li>
  <li>riots in nearby cities of yours.</li></ul>
  <p>Generic pressures (sprawl, crowding, conquest, enemies, nearby riots) are scaled by <b>cultural sensitivity</b>: ×0.6 in homeland cities, ×0.85 in kin cities, ×1.2 in foreign ones, ×1.5 in alien ones, and +0.25 more when the city's people are another tribe's.</p>
  <p><b>Compliance</b> pushes back: capital, homeland, a garrison unit, Courthouse (−1), Amphitheater (−2), Shrine (−2), a festival (−2 for 5 turns), or a subsidy. Every subsidy tier stops the city's taxes: Tax relief (−2), Grain dole (−4, 2 gold/turn), Patronage (−6, 5 gold/turn). If the treasury runs dry, costly subsidies lapse.</p>
  <p>Festivals are a gamble. Each one held without fixing the cause raises the chance the next turns into a riot. Contentment and compliance buildings restore trust.</p>
  <p>When pressure wins, unrest builds:</p>
  <ul><li><b>Restless</b>: the city withholds gold.</li>
  <li><b>Rioting</b> (${RIOT_AT}): no training or construction except compliance buildings, and the riots spread pressure to your nearby cities.</li>
  <li><b>Insurrection</b> (${INSURRECTION_AT}): insurgents may take up arms.</li>
  <li><b>Revolt</b> (${REVOLT_AT}): the garrison defects and the city founds a rebellion, or joins a nearby kindred one.</li></ul>
  <h3>Balance of power</h3>
  <p>AI tribes weigh three forces when choosing whom to fight:</p>
  <ul><li><b>Threat</b>: neighbours that are close, share a long border, have armies near their cities, or are stronger.</li>
  <li><b>Grudges</b>: whoever hurt them recently.</li>
  <li><b>Containment</b>: only when a single runaway power is clearly ahead of both the runner-up and the field.</li></ul>
  <p>Containment fades with distance and with how pressing a tribe's own threats are. A far-off tribe beset by neighbours won't march across the world.</p>
  <p>Each AI has a <b>temperament</b> that sets the weights, not rules:</p>
  <ul><li><i>Balancers</i> care most about containment.</li>
  <li><i>Opportunists</i> prey on the weak.</li>
  <li><i>Vengeful</i> tribes chase grudges.</li>
  <li><i>Steadfast</i> tribes are slow to commit and slow to quit.</li>
  <li><i>Appeasers</i> avoid provoking the leader, until it threatens them directly.</li></ul>
  <p>Tribes whose containment pull is strong enough call themselves a <b>coalition</b>, and they go easy on each other.</p>
  <h3>Rebellions</h3>
  <p>Revolts and insurrections give birth to new tribes, which take their turn after everyone else.</p>
  <ul><li>A rebellion takes the <b>homeland of the city it rises in</b>, so it faces the same culture penalties as everyone else.</li>
  <li>It inherits its parent's techs and holds a grudge against it.</li>
  <li>Kindred rebellions within 5 tiles merge.</li>
  <li>An uprising that never takes a city melts away once the unrest feeding it dies down.</li></ul>
  <p>Depending on game options, you can take over a rebellion when your tribe falls, or every rebellion can be a human seat.</p>
  <h3>War damage</h3>
  <p>Enemy units standing on a city's tiles cut it off: each occupied or damaged worked tile costs that city 1 gold, and enemies on its land raise unrest. A unit that spends a turn on an enemy improvement may <b>damage</b> it, then <b>destroy</b> it. Destroying it removes the pop it gave, so cities can shrink. Repair damaged improvements from the tile panel. Attacks on a city's garrison may wreck buildings, and a captured city loses each building with 35% chance. A city stripped of all its buildings in the sack may be <b>razed</b>, leaving ruins.</p>
  <h3>Building limits</h3><p>Each city can complete one building or wonder per turn, and none while a hostile unit stands next to it. When a city is captured, it may be razed:</p>
  <p>If the city survives the sack, you choose whether to keep it or raze it. Advisors weigh its expected unrest and its worth. Razing a city angers its people and its former rulers. The AI razes cities likely to be restless and unproductive, but never its own people's.</p>
  <ul><li>holding a wonder: 5%;</li>
  <li>buildings that survive the sack: never;</li>
  <li>stripped of every building it had: 50% at level 1, down to 10% for large cities;</li>
  <li>never built anything: 33% at level 1, down to 18% for large cities.</li></ul><p></p>
  <h3>Peoples</h3>
  <p>Every realm is built on a <b>people</b>. A founding people is named after its capital and its own word for "people", e.g. <i>Mardu</i> + <i>jana</i> gives <b>Mardujana</b>. Distant cities held for a long time may grow a regional identity, named after a major local city (<b>Eskjana</b>) or their land (<b>Hilljana</b>). Offshoots keep the family's word and a related colour, and count as kin.</p>
  <p>A conquered people goes by its own name joined to its ruler's, e.g. <b>Esko-Mardujana</b>. If it breaks free after long rule, it keeps the mark (<b>Mardu-Eskjana</b>). Names never stack beyond two parts, and only the latest influence is kept. Subject peoples feel unrest more strongly (+0.25 sensitivity) and regional offshoots slightly (+0.1). Revolts follow these lines: a rebellion takes its city's identity. Labels (<b>L</b>) name regions on every map mode except terrain.</p>
  <h3>Diplomacy</h3>
  <p>Tribes are at <b>war</b> until they make peace. Peace begins with a 10-turn <b>truce</b>. Units can't attack or enter the land of tribes they aren't at war with; allies share vision, may pass through each other's land, and defend each other when attacked. Declaring war on a partner earns grudges from the victim and from everyone who knows you. AI tribes use their temperament and their view of you to decide on war, peace, trade and alliances. Open <b>Diplomacy (D)</b> to deal with tribes you have met. Offers between humans wait for the other player's turn.</p>
  <h3>Gold</h3>
  <p>Gold is liquidity and influence. It comes from taxes (lighter than before), selling goods, tolls and tribute. It pays for army upkeep, subsidies, festivals, route upkeep and goods purchases, and it <b>hurries</b> construction. It also buys goodwill: a <b>gift</b> eases the recipient's grudges against you and builds favour that softens its stance for a while. A losing AI may sweeten a peace offer with gold, and an appeaser may court a dominant neighbour.</p>
  <h3>Tributaries</h3>
  <p>Instead of conquering a beaten enemy, <b>demand its submission</b>, or ask a stronger neighbour for <b>protection</b> when you are outmatched. A tributary keeps its cities, its people and its own unrest. It pays its overlord 25% of its gold income, ships surplus goods the overlord lacks along a raidable tribute route, and follows its overlord's wars and peace; the two share vision and passage. <b>Liberty desire</b> builds from distance, a foreign overlord, tribute and an overlord too weak to inspire awe, and eases with kinship and shared enemies. At 100 the vassal breaks free. An overlord can release a vassal, or <b>annex</b> it peacefully if their peoples are related, or after 30 turns of low liberty desire. An overlord whose only remaining rivals are its own subjects (at any depth) wins by conquest.</p>
  <h3>Managing subjects</h3>
  <p>In Diplomacy (D), set each subject's <b>terms</b>: tribute (none, light 15%, standard 25%, heavy 40%), a <b>subsidy</b> you pay them, and <b>war rights</b>. A <i>bound</i> subject only fights your wars; a <i>free hand</i> lets it wage its own, even against your other subjects, and you share 30% of the blame. Easing terms applies at once. Tightening them raises the subject's liberty desire and is a demand it may refuse, which means war. Each button shows whether an AI subject will accept, and the answer comes the moment you send it. A human subject answers on its turn.</p>
  <p>When two of your subjects fight, you can <b>force a truce</b>: the side that's winning resents it, and the loser is grateful. Or prop up the weaker side with a subsidy, keeping the stronger one busy and small.</p>
  <p>Subjects whose liberty desire reaches 50 <b>conspire</b> together. When the conspirators' combined strength reaches 80% of yours (plus half your loyal subjects'), they rise together as allies. Ease their terms or pay them off to break the pact (they leave below 35).</p>
  <p>On the map, an overlord's border runs around its subjects' land too, and borders between tribes at war are marked with a <b style="color:#ff4a3a">red dashed line</b>.</p>
  <p><b>Indirect rule:</b> when you take a city, or later from the city panel, you can release it as a <b>client</b> (a new tribe of its own people, subject to you) or <b>grant</b> it to one of your subjects nearby. Subjects can release their own clients too.</p>
  <h3>Strategic goods</h3>
  <p>Copper, tin, horses, timber and stone come from <b>deposits</b>: a Mine on a copper or tin deposit (the two metals lie in different regions), a Pasture on a horse herd, a Lumber Camp in a forest, a Quarry on hills. Each yields 1 per turn into your national stockpile, but only if its city is <b>connected</b> to your capital through land that isn't hostile or blocked by enemies. Advanced units and many buildings <b>require</b> goods, e.g. a Swordsman needs 1 bronze and Walls need 2 stone. Basic units and buildings never do. Armies also need <b>supply</b>: every 4 units that needed a good consume 1 of it per turn. Unsupplied units fight weaker and don't heal. Deposits are scarce and regional, so they're worth settling, conquering, raiding and protecting. <b>Bronze</b> is made from 1 copper + 1 tin at a Bronze Workshop, and trades at a markup. Press <b>G</b> for details, or <b>P</b> for the production-chain diagram.</p>
  <h3>The iron age</h3>
  <p><b>Iron Working</b> makes iron ore minable: it's common between the copper and tin regions, and lies in marsh bogs (Bog Iron Pit). A <b>Bloomery</b> smelts 1 iron ore with 1 timber (charcoal) into 1 iron. Every unit that needed bronze now takes any <b>metal</b>, iron first, so tin loses its grip and forests gain one. Iron alone arms the <b>Legionary</b>.</p>
  <p><b>Arms vs. industry:</b> units are unlocked by military techs (Shield Wall, Metal Arms, Legions, Siegecraft, Chivalry, plus Archery and Riding), not by knowing how to make their materials. You can field Legionaries without Iron Working if you can buy iron. A client or rebel realm keeps only the knowledge its own land uses.</p>
  <h3>Food & luxuries</h3>
  <p><b>Food</b> comes from Farms, Irrigation, Fisheries, Whaling and Reed Beds: up to 4 per city, doubled by a Granary. Cities of level 3+ eat (level − 2) food a turn from the national stockpile. Hungry cities stop leveling up and gain unrest. A city cut off from the capital eats only what it grows, so <b>sieges starve cities</b>.</p>
  <p><b>Luxuries</b>: wool from Pastures on sheep becomes <b>cloth</b> at a Weaver, and <b>spice</b> comes from Plantations on rare spice deposits (doubled by a Caravanserai). Each city of level 4+ takes one of each, and each calms it by 1. Cities of level 6+ with none grumble. Luxuries are scarce and regional, so they're worth trading for.</p>
  <h3>Trade routes</h3>
  <p>Open a <b>trade route</b> with a tribe at peace from the Diplomacy screen. It's a real path between your nearest connected cities, by sea once both of you know Sailing. Each turn goods flow automatically from surplus to deficit, up to 3 each way. Buyers pay the seller, plus a toll to every tribe whose land is crossed, so middlemen profit. Any tribe can close its land to another's trade. <b>Enemy units standing on a route seize its shipments</b>: raid your enemies' supply lines and guard your own. AI tribes take up arms against those who attack their suppliers, and covet cities that sit on goods they lack.</p>
  <h3>Map modes</h3><p>Press <b>M</b> or use the Map menu: Terrain, Political (tribe colours only), Culture (stripes mark peoples under foreign rule), Specialty (and what unclaimed land would become), and Unrest.</p>
  <h3>War</h3>
  <ul><li>Select a unit: white hexes = move, red = attack, gold = capture an undefended enemy city.</li>
  <li>Damage depends on attack vs. defense, health and terrain. Defenders in cities, hills, forests and mountains are tougher. Survivors in range strike back.</li>
  <li>Units next to an enemy are stopped (zone of control). Units that rest heal.</li>
  <li>Sailing lets units embark onto shallows; Navigation unlocks oceans. Coastal cities build Corsairs.</li></ul>
  <h3>Wonders</h3><p>Each land type has one wonder in the world. A level 5 city of that type can build it — first come, first served.</p>
  <h3>Winning</h3><p>Be the last tribe standing, or have the highest score when the turn limit ends.</p>
  <h3>Controls</h3><p>Drag to pan, wheel/pinch to zoom, click to select. <b>Space</b> next unit, <b>Enter</b> end turn, <b>T</b> tech, <b>S</b> settle, <b>Esc</b> deselect, right-click deselect. Click a unit's tile again to see the city/tile beneath.</p>
  <h3>Specialties</h3><table class="spectable">`;
  for (const s of SPECIALTY_KEYS) {
    const S = SPECIALTY[s], U = UNITS[S.unit];
    const W = Object.values(WONDERS).find(w => w.special === s);
    h += `<tr><td><b style="color:${S.color}">${S.name}</b><br><span class="dim">${S.title}</span></td><td>${S.desc}<br><b>${U.name}</b> (${U.atk}/${U.def}, mv ${U.mv}${U.rng > 1 ? ', range ' + U.rng : ''}) · <b>${BUILDINGS[S.building].name}</b>: ${BUILDINGS[S.building].desc}<br>Wonder: <b>${W.name}</b> — ${W.desc}</td></tr>`;
  }
  h += `</table><p class="dim">City type rule: hills → Hilltop, mountains → Mountain, river → Riverside, 2+ water neighbours → Coastal, otherwise the terrain itself.</p></div>`;
  openModal(h);
}

function showWin() {
  if (!game.winner) return;
  const w = game.players[game.winner.pid];
  let h = `<h2 style="color:${w.color}">${esc(w.name)} wins by ${game.winner.how}!</h2><p>Turn ${game.turn}.</p><table class="tribes"><tr><th></th><th>Tribe</th><th>Score</th></tr>`;
  for (const r of game.ranking()) {
    const p = game.players[r.id];
    h += `<tr><td>${chip(p)}</td><td>${esc(p.name)}${p.human ? ' (human)' : ''}</td><td>${p.alive ? r.score : 'fallen'}</td></tr>`;
  }
  h += `</table>${histomapHTML()}<p><button class="primary" id="btnAgain">New game</button> <button id="btnReveal">Reveal map</button></p>`;
  openModal(h);
  requestAnimationFrame(() => drawHistomap($('histo')));
  $('btnAgain').onclick = () => { closeModal(); $('menu').classList.remove('hidden'); };
  $('btnReveal').onclick = () => { R.revealAll = true; R.dirty = true; closeModal(); };
  try { localStorage.removeItem(SAVE_KEY); } catch { }
}

initMenu();
// debug hook
window.tyrrainy = { get game() { return game; }, get renderer() { return R; }, runAI, select: (s) => { select(s); refreshAll(); }, tap: (i) => onTileClick(i) };
