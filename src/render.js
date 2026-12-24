// Canvas renderer: terrain, rivers, borders, cities, units, fog, overlays.
// Look: "Atlas" — a hand-inked chronicle map. Parchment ground, ink coastlines and glyphs,
// watercolour realm washes, serif names. Readability rules underneath it: city garrisons ride on
// the city plate instead of standing as separate tokens, far zoom drops glyphs and shrinks units
// to dots, city names draw above units, and yields show as small pips.
import { hexToPixel, pixelToHex, hexCorners, SQRT3 } from './hex.js';
import { CENTER_FOOD } from './jobs.js';
import { TERRAIN, SPECIALTY, UNITS, RESOURCES, IMPROVEMENTS, STRATEGIC } from './data.js';

// ---- palette ----
export const INK = '#3d2e1f';
export const SEAL = '#8a1f12';
const PAPER = '#efe4c8';
const VELLUM = '#cdbd94'; // unexplored land
export const SERIF = '"Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif';
const ATLAS = { ocean: '#9db4b6', shallows: '#b7c9c1', plains: '#d3c994', steppe: '#ddd09c', desert: '#e8d9aa', forest: '#a9b283', marsh: '#b1b496', hills: '#cdb784', mountain: '#bcae94' };
const NEAR = 18; // tile size at and above which glyphs, houses and full unit tokens draw

function parse(c) {
  if (c[0] === '#') { const n = parseInt(c.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  const m = c.match(/\d+(\.\d+)?/g); return m ? m.slice(0, 3).map(Number) : [128, 128, 128];
}
const rgbStr = (a) => `rgb(${a.map(v => Math.max(0, Math.min(255, Math.round(v)))).join(',')})`;
function shade(c, f) { return rgbStr(parse(c).map(v => v * f)); }
function mix(a, b, t) { const x = parse(a), y = parse(b); return rgbStr(x.map((v, k) => v + (y[k] - v) * t)); }
function rgba(c, al) { const [r, g, b] = parse(c); return `rgba(${r},${g},${b},${al})`; }
// A tribe's colour as it reads on parchment: a near-white banner shows in its second colour.
function mapCol(p) { const [r, g, b] = parse(p.color); return 0.299 * r + 0.587 * g + 0.114 * b > 205 && p.color2 ? p.color2 : p.color; }
function light(c) { const [r, g, b] = parse(c); return 0.299 * r + 0.587 * g + 0.114 * b > 165; }

// What a unit is, for its icon.
export function unitClass(type) {
  const U = UNITS[type], tr = U.traits || [];
  if (tr.includes('settler')) return 'settle';
  if (tr.includes('naval')) return 'ship';
  if (tr.includes('mounted')) return U.rng > 1 ? 'horsebow' : 'horse';
  if (U.rng >= 3) return 'siege';
  if (U.rng === 2) return 'bow';
  if (U.def > U.atk) return 'shield';
  return 'sword';
}
// Unit icons drawn in a square of half-size s centred on (x, y).
function icon(ctx, kind, x, y, s, col, lw) {
  ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = lw; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const path = (pts, close, fill) => {
    ctx.beginPath();
    pts.forEach(([a, b], k) => (k ? ctx.lineTo(x + a * s, y + b * s) : ctx.moveTo(x + a * s, y + b * s)));
    if (close) ctx.closePath();
    if (fill) ctx.fill(); else ctx.stroke();
  };
  switch (kind) {
    case 'sword': path([[-0.55, 0.55], [0.55, -0.55]]); path([[-0.25, 0.05], [0.05, 0.35]]); path([[0.55, -0.55], [0.3, -0.5], [0.5, -0.3]], true, true); break;
    case 'shield': path([[-0.5, -0.55], [0.5, -0.55], [0.5, 0], [0, 0.6], [-0.5, 0]], true, true); break;
    case 'bow': ctx.beginPath(); ctx.arc(x - s * 0.55, y, s * 0.75, -0.95, 0.95); ctx.stroke(); path([[-0.12, -0.6], [-0.12, 0.6]]); path([[-0.6, 0], [0.6, 0]]); path([[0.6, 0], [0.38, -0.15], [0.38, 0.15]], true, true); break;
    case 'horse': path([[-0.45, 0.6], [-0.4, -0.05], [-0.05, -0.55], [0.35, -0.5], [0.6, -0.2], [0.45, -0.05], [0.15, -0.15], [0.05, 0.6]], true, true); break;
    case 'horsebow': path([[-0.55, 0.6], [-0.5, 0], [-0.2, -0.45], [0.15, -0.4], [0.3, -0.15], [-0.05, -0.1], [-0.1, 0.6]], true, true); ctx.beginPath(); ctx.arc(x + s * 0.05, y + s * 0.1, s * 0.55, -1.0, 1.0); ctx.stroke(); break;
    case 'siege': ctx.beginPath(); ctx.arc(x - s * 0.3, y + s * 0.38, s * 0.2, 0, Math.PI * 2); ctx.stroke(); ctx.beginPath(); ctx.arc(x + s * 0.3, y + s * 0.38, s * 0.2, 0, Math.PI * 2); ctx.stroke(); path([[-0.55, 0.15], [0.55, 0.15]]); path([[-0.2, 0.15], [0.45, -0.55]]); break;
    case 'ship': path([[-0.6, 0.15], [0.6, 0.15], [0.35, 0.5], [-0.35, 0.5]], true, true); path([[0, 0.1], [0, -0.6]]); path([[0.05, -0.55], [0.5, 0.0], [0.05, 0.0]], true, true); break;
    case 'settle': path([[-0.6, 0.5], [0, -0.55], [0.6, 0.5]], true, true); break;
  }
}
function star(ctx, x, y, r) {
  ctx.beginPath();
  for (let k = 0; k < 5; k++) {
    const a = -Math.PI / 2 + k * Math.PI * 0.4, a2 = a + Math.PI * 0.2;
    ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); ctx.lineTo(x + Math.cos(a2) * r * 0.45, y + Math.sin(a2) * r * 0.45);
  }
  ctx.closePath();
}
function rrect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r); else ctx.rect(x, y, w, h);
}

export class Renderer {
  constructor(canvas, game) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.game = game;
    this.size = 28;
    this.camX = 0; this.camY = 0;
    this.viewer = 0;
    this.highlights = new Map(); // idx -> 'move'|'attack'|'settle'
    this.selected = null;
    this.selKind = null; // 'unit' | 'city' | 'tile', set by the UI: a selected garrison draws as a full token
    this.hover = null;
    this.hoverCard = true; // tile/unit/city card under the pointer when no action preview shows
    this.anims = [];
    this.dirty = true;
    this.revealAll = false;
    this.mapMode = 'terrain'; // terrain | political | culture | specialty | unrest
    this.showLabels = true;
    this.showYields = false;
    this.patterns = new Map();
    this.dpr = window.devicePixelRatio || 1;
    this.resize();
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(r.width * this.dpr);
    this.canvas.height = Math.round(r.height * this.dpr);
    this.vw = r.width; this.vh = r.height;
    this.dirty = true;
  }

  // on a wrapping map the world width is exactly one period: the world repeats east–west
  worldSize() {
    const g = this.game;
    return [this.size * SQRT3 * (g.W + (g.wrap ? 0 : 0.5)), this.size * 1.5 * (g.H - 1) + this.size * 2];
  }
  // x2 moved by whole world widths to sit nearest x: lines across the seam stay short
  near(x, x2) {
    if (!this.game.wrap) return x2;
    const P = this.size * SQRT3 * this.game.W;
    return x2 + P * Math.round((x - x2) / P);
  }

  centerOn(i) {
    const [c, r] = this.game.cr(i);
    const [x, y] = hexToPixel(c, r, this.size);
    this.camX = x - this.vw / 2;
    this.camY = y - this.vh / 2;
    this.clampCam();
    this.dirty = true;
  }

  clampCam() {
    const [ww, wh] = this.worldSize();
    if (this.game?.wrap) this.camX = ((this.camX % ww) + ww) % ww;
    else this.camX = Math.max(-this.vw * 0.5, Math.min(ww - this.vw * 0.5, this.camX));
    this.camY = Math.max(-this.vh * 0.5, Math.min(wh - this.vh * 0.5, this.camY));
  }

  zoomAt(px, py, factor) {
    const wx = (px + this.camX) / this.size, wy = (py + this.camY) / this.size;
    this.size = Math.max(10, Math.min(70, this.size * factor));
    this.camX = wx * this.size - px;
    this.camY = wy * this.size - py;
    this.clampCam();
    this.dirty = true;
  }

  screenToTile(px, py) {
    let [c, r] = pixelToHex(px + this.camX, py + this.camY, this.size);
    if (this.game.wrap) c = ((c % this.game.W) + this.game.W) % this.game.W;
    if (c < 0 || r < 0 || c >= this.game.W || r >= this.game.H) return null;
    return r * this.game.W + c;
  }

  tileCenter(i) {
    const [c, r] = this.game.cr(i);
    const [x, y] = hexToPixel(c, r, this.size);
    return [x - this.camX + (this._ox || 0), y - this.camY];
  }

  addAnim(a) { a.t0 = performance.now(); this.anims.push(a); this.dirty = true; }

  draw() {
    const g = this.game, ctx = this.ctx, S = this.size;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = VELLUM;
    ctx.fillRect(0, 0, this.vw, this.vh);
    // a wrapping world is drawn once per copy that shows on screen
    const P = this.worldSize()[0];
    const copies = g.wrap ? [-1, 0, 1, 2].filter(k => k * P - this.camX < this.vw + S * 2 && (k + 1) * P - this.camX > -S * 2) : [0];
    const now = performance.now();
    for (const k of copies) { this._ox = k * P; this.drawWorld(now); }
    this._ox = 0;
    this.anims = this.anims.filter(a => now - a.t0 < a.dur);
    this.dirty = this.anims.length > 0;
  }

  drawWorld(now) {
    const g = this.game, ctx = this.ctx, S = this.size;
    const camX = this.camX - this._ox;
    const pl = g.players[this.viewer];
    const explored = this.revealAll ? null : pl.explored;
    const vis = this.revealAll ? null : (pl._vis || g.vision(this.viewer));
    const near = S >= NEAR;

    // visible tile range
    const r0 = Math.max(0, Math.floor((this.camY - S) / (S * 1.5)));
    const r1 = Math.min(g.H - 1, Math.ceil((this.camY + this.vh + S) / (S * 1.5)));
    const c0 = Math.max(0, Math.floor(camX / (S * SQRT3)) - 1);
    const c1 = Math.min(g.W - 1, Math.ceil((camX + this.vw) / (S * SQRT3)) + 1);
    const list = [];
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) list.push(r * g.W + c);
    const seen = (i) => !explored || explored[i];
    const water = (i) => TERRAIN[g.tiles[i].t].water;

    const terrainMode = this.mapMode === 'terrain' || this.mapMode === 'trade';
    // pass 1: terrain (or map-mode fills), with a faint paper mottle
    for (const i of list) {
      if (!seen(i)) continue;
      const [x, y] = this.tileCenter(i);
      const tl = g.tiles[i];
      const mottle = 0.97 + (((i * 2654435761) >>> 0) % 1000) / 1000 * 0.06;
      this.hexPath(x, y, S + 0.6);
      if (terrainMode) {
        ctx.fillStyle = shade(ATLAS[tl.t] || mix(TERRAIN[tl.t].color, PAPER, 0.6), mottle);
        ctx.fill();
        continue;
      }
      if (water(i)) { ctx.fillStyle = shade(TERRAIN[tl.t].deep ? '#a3b6b5' : '#b4c4bd', mottle); ctx.fill(); continue; }
      const m = this.modeFill(i);
      ctx.fillStyle = shade(mix(m.fill, PAPER, 0.3), mottle); ctx.fill();
      if (m.hatch) { ctx.fillStyle = this.hatch(m.hatch, m.thin); ctx.fill(); }
    }
    // coastline: an ink edge where land meets water, with a faint ripple offshore
    for (const i of list) {
      if (!seen(i) || water(i)) continue;
      const [x, y] = this.tileCenter(i);
      const coast = (n) => n !== null && seen(n) && water(n);
      if (terrainMode && near) { ctx.strokeStyle = rgba(INK, 0.22); ctx.lineWidth = 1; this.strokeEdges(x, y, S * 1.2, i, coast); }
      ctx.strokeStyle = INK; ctx.lineWidth = Math.max(1, S * 0.055); this.strokeEdges(x, y, S, i, coast);
    }
    if (terrainMode && near) for (const i of list) {
      if (!seen(i)) continue;
      const [x, y] = this.tileCenter(i);
      this.drawTerrainGlyph(g.tiles[i].t, x, y, S, i);
    }
    // rivers
    ctx.lineCap = 'round';
    for (const i of (terrainMode ? list : [])) {
      if (!seen(i)) continue;
      const tl = g.tiles[i];
      if (!tl.river || tl.riverTo < 0) continue;
      const [x, y] = this.tileCenter(i);
      let [x2, y2] = this.tileCenter(tl.riverTo);
      x2 = this.near(x, x2);
      ctx.strokeStyle = '#4f7f95';
      ctx.lineWidth = Math.max(1.5, S * 0.09);
      ctx.beginPath(); ctx.moveTo(x, y);
      const mx = (x + x2) / 2 + ((i * 7) % 5 - 2) * S * 0.05, my = (y + y2) / 2;
      ctx.quadraticCurveTo(mx, my, x2, y2);
      ctx.stroke();
    }
    // resources / improvements / ruins
    for (const i of (terrainMode ? list : [])) {
      if (!seen(i)) continue;
      const tl = g.tiles[i];
      const [x, y] = this.tileCenter(i);
      if (tl.res && tl.city < 0 && S >= 12) {
        const R = RESOURCES[tl.res];
        ctx.fillStyle = R.color; ctx.strokeStyle = INK; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(x + S * 0.4, y - S * 0.3, Math.max(2.5, S * 0.11), 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
      if (tl.imp && near) this.drawImprovement(tl.imp, x, y, S);
      if (tl.damaged) {
        ctx.strokeStyle = SEAL; ctx.lineWidth = Math.max(1.5, S * 0.07);
        ctx.beginPath(); ctx.moveTo(x - S * 0.22, y - S * 0.22); ctx.lineTo(x + S * 0.22, y + S * 0.22);
        ctx.moveTo(x + S * 0.22, y - S * 0.22); ctx.lineTo(x - S * 0.22, y + S * 0.22); ctx.stroke();
      }
      if (tl.ruin) {
        ctx.fillStyle = '#e3d6b4'; ctx.strokeStyle = INK; ctx.lineWidth = 1;
        for (let k = -1; k <= 1; k++) {
          const h = S * (0.3 + (k === 0 ? 0.1 : 0));
          ctx.beginPath(); ctx.rect(x + k * S * 0.18 - S * 0.06, y + S * 0.15 - h, S * 0.12, h); ctx.fill(); ctx.stroke();
        }
        ctx.beginPath(); ctx.moveTo(x - S * 0.3, y + S * 0.18); ctx.lineTo(x + S * 0.3, y + S * 0.18); ctx.stroke();
      }
    }
    // roads: dotted ink between neighbouring road tiles (cities count as road)
    if (terrainMode || this.mapMode === 'political') {
      ctx.strokeStyle = rgba('#5a3a1e', this.mapMode === 'political' ? 0.5 : 0.75);
      ctx.lineWidth = Math.max(1, S * 0.055); ctx.lineCap = 'round';
      ctx.setLineDash([Math.max(2, S * 0.15), Math.max(2, S * 0.12)]);
      ctx.beginPath();
      for (const i of list) {
        if (!seen(i)) continue;
        if (!g.isRoad(i)) continue;
        const [x, y] = this.tileCenter(i);
        for (const n of g.neighbors(i)) {
          // each segment once, and only where at least one end is a real road (not city to city)
          if (n < i || !g.isRoad(n) || !(g.tiles[i].road || g.tiles[n].road)) continue;
          if (!seen(n)) continue;
          const [x2, y2] = this.tileCenter(n);
          ctx.moveTo(x, y); ctx.lineTo(this.near(x, x2), y2);
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // realms. Each realm's land gets a light wash and a broad watercolour band inside its edge.
    // A bloc (an overlord and its subjects, at any depth) is outlined by a dotted ink line with the
    // overlord's colour just inside it; a subject's own band marks its share of the bloc.
    const top = (o) => (o < 0 ? -1 : g.topOverlord(o));
    const warEdges = [];
    for (const i of list) {
      if (!seen(i)) continue;
      const tl = g.tiles[i];
      if (tl.owner < 0) continue;
      const [x, y] = this.tileCenter(i);
      const own = g.players[tl.owner], T = top(tl.owner), lord = g.players[T];
      const nb = this.neighborDirs(i);
      const outside = (n) => n === null || top(g.tiles[n].owner) !== T;
      const otherOwner = (n) => n === null || g.tiles[n].owner !== tl.owner;
      if (terrainMode) {
        this.hexPath(x, y, S + 0.5); ctx.fillStyle = rgba(mapCol(own), water(i) ? 0.05 : 0.1); ctx.fill();
        ctx.lineCap = 'butt';
        ctx.strokeStyle = rgba(mapCol(own), water(i) ? 0.25 : 0.42); ctx.lineWidth = S * 0.36; this.strokeEdges(x, y, S * 0.8, i, otherOwner, nb);
      }
      ctx.strokeStyle = mapCol(lord); ctx.lineWidth = Math.max(1.5, S * 0.07); this.strokeEdges(x, y, S - Math.max(2, S * 0.09), i, outside, nb);
      ctx.strokeStyle = INK; ctx.lineWidth = Math.max(1, S * 0.05); ctx.setLineDash([Math.max(2, S * 0.12), Math.max(2, S * 0.09)]);
      this.strokeEdges(x, y, S - 0.5, i, outside, nb); ctx.setLineDash([]);
      ctx.lineCap = 'round';
      // fronts: borders between tribes at war (each edge once)
      const corners = hexCorners(x, y, S);
      for (let k = 0; k < 6; k++) {
        const n = nb[k];
        if (n === null || n < i || g.tiles[n].owner < 0 || g.tiles[n].owner === tl.owner) continue;
        if (!seen(n)) continue;
        if (!g.atWar(tl.owner, g.tiles[n].owner)) continue;
        warEdges.push(corners[(k + 5) % 6], corners[k]);
      }
    }
    if (warEdges.length) {
      ctx.strokeStyle = SEAL; ctx.lineWidth = Math.max(2, S * 0.1); ctx.lineCap = 'butt';
      ctx.setLineDash([Math.max(3, S * 0.22), Math.max(2, S * 0.14)]);
      ctx.beginPath();
      for (let k = 0; k < warEdges.length; k += 2) { ctx.moveTo(warEdges[k][0], warEdges[k][1]); ctx.lineTo(warEdges[k + 1][0], warEdges[k + 1][1]); }
      ctx.stroke(); ctx.setLineDash([]); ctx.lineCap = 'round';
    }
    // highlights
    for (const [i, kind] of this.highlights) {
      const [x, y] = this.tileCenter(i);
      this.hexPath(x, y, S * 0.86);
      if (kind === 'move') { ctx.fillStyle = rgba(INK, 0.12); ctx.fill(); ctx.strokeStyle = rgba(INK, 0.55); ctx.lineWidth = 1.5; ctx.stroke(); }
      else if (kind === 'attack') { ctx.fillStyle = 'rgba(160,30,20,0.22)'; ctx.fill(); ctx.strokeStyle = SEAL; ctx.lineWidth = 2.5; ctx.stroke(); }
      else if (kind === 'capture') { ctx.fillStyle = 'rgba(200,150,30,0.28)'; ctx.fill(); ctx.strokeStyle = '#8a5a08'; ctx.lineWidth = 2.5; ctx.stroke(); }
      else if (kind === 'site') { ctx.strokeStyle = '#3f7a3a'; ctx.setLineDash([4, 3]); ctx.lineWidth = 2; ctx.stroke(); ctx.setLineDash([]); }
    }
    // cities (their names come later, above the units)
    const onScreen = (x, y, m) => !(x < -m || y < -m || x > this.vw + m || y > this.vh + m);
    const shownCities = [];
    for (const c of g.cities) {
      if (!seen(c.idx)) continue;
      const [x, y] = this.tileCenter(c.idx);
      if (!onScreen(x, y, S * 3)) continue;
      this.drawCity(c, x, y, S);
      shownCities.push([c, x, y]);
    }
    // fog overlay for explored-but-not-visible: a sepia wash
    if (vis) {
      ctx.fillStyle = 'rgba(110,90,60,0.3)';
      for (const i of list) {
        if (!explored[i] || vis[i]) continue;
        const [x, y] = this.tileCenter(i);
        this.hexPath(x, y, S + 0.6);
        ctx.fill();
      }
    }
    // units; a city's own garrison rides on its plate unless it is the selected unit
    for (const u of g.units) {
      if (vis && !vis[u.idx]) continue;
      if (g.isHiddenFrom(u, this.viewer) && !this.revealAll) continue;
      if (this.isGarrison(u) && !(this.selKind === 'unit' && this.selected === u.idx)) continue;
      let [x, y] = this.tileCenter(u.idx);
      const mv = this.anims.find(a => a.type === 'move' && a.uid === u.id);
      if (mv) {
        const t = Math.min(1, (now - mv.t0) / mv.dur);
        let [fx, fy] = this.tileCenter(mv.from);
        fx = this.near(x, fx);
        const e = t * (2 - t);
        x = fx + (x - fx) * e; y = fy + (y - fy) * e;
      }
      if (!onScreen(x, y, S * 2)) continue;
      this.drawUnit(u, x, y, S);
    }
    if (this.showYields) this.drawYields(list, explored);
    for (const [c, x, y] of shownCities) this.drawCityLabel(c, x, y, S);
    // selection ring
    if (this.selected != null) {
      const [x, y] = this.tileCenter(this.selected);
      this.hexPath(x, y, S * 0.95);
      ctx.strokeStyle = PAPER; ctx.lineWidth = 5; ctx.stroke();
      ctx.strokeStyle = SEAL; ctx.lineWidth = 2.5; ctx.stroke();
    }
    if (this.hover != null) {
      const [x, y] = this.tileCenter(this.hover);
      this.hexPath(x, y, S * 0.95);
      ctx.strokeStyle = rgba(INK, 0.45); ctx.lineWidth = 1.5; ctx.stroke();
    }
    // goto path markers
    if (this.gotoMarks) for (const i of this.gotoMarks) {
      const [x, y] = this.tileCenter(i);
      ctx.strokeStyle = SEAL; ctx.lineWidth = 2; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.arc(x, y, S * 0.3, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
    }
    if (this.showLabels && !terrainMode) this.drawRegionLabels(explored);
    if (this.mapMode === 'trade') this.drawTrade(explored);
    // floating anims
    for (const a of this.anims) {
      const t = Math.min(1, (now - a.t0) / a.dur);
      if (a.type === 'text') {
        const [x, y] = this.tileCenter(a.idx);
        ctx.globalAlpha = 1 - t;
        ctx.font = `bold ${Math.max(13, S * 0.55)}px ${SERIF}`;
        ctx.textAlign = 'center';
        ctx.lineWidth = 3.5; ctx.strokeStyle = '#2a1f14';
        ctx.strokeText(a.text, x, y - S * 0.6 - t * S);
        ctx.fillStyle = a.color || PAPER;
        ctx.fillText(a.text, x, y - S * 0.6 - t * S);
        ctx.globalAlpha = 1;
      } else if (a.type === 'shot') {
        const [x1, y1] = this.tileCenter(a.from);
        let [x2, y2] = this.tileCenter(a.to);
        x2 = this.near(x1, x2);
        const px = x1 + (x2 - x1) * t, py = y1 + (y2 - y1) * t - Math.sin(t * Math.PI) * S * 0.8;
        ctx.fillStyle = INK;
        ctx.beginPath(); ctx.arc(px, py, Math.max(2, S * 0.08), 0, Math.PI * 2); ctx.fill();
      } else if (a.type === 'flash') {
        const [x, y] = this.tileCenter(a.idx);
        this.hexPath(x, y, S);
        ctx.fillStyle = `rgba(160,30,20,${0.45 * (1 - t)})`; ctx.fill();
      }
    }
    // pointer text: an action preview from the UI wins over the info card
    if (this.hover != null && this.hoverLabel) this.drawNote(this.hover, this.hoverLabel.split('\n').map((t, k) => [k ? 'n' : 'h', t]), true);
    else if (this.hover != null && this.hoverCard && seen(this.hover)) {
      const lines = this.tileInfo(this.hover);
      if (lines.length) this.drawNote(this.hover, lines, false);
    }
  }

  // Edges of a hex where test(neighbour) holds, stroked as one path.
  strokeEdges(x, y, rad, i, test, nb = this.neighborDirs(i)) {
    const ctx = this.ctx, cs = hexCorners(x, y, rad);
    ctx.beginPath();
    let any = false;
    for (let k = 0; k < 6; k++) {
      if (!test(nb[k])) continue;
      const a = cs[(k + 5) % 6], b = cs[k];
      ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); any = true;
    }
    if (any) ctx.stroke();
  }

  // A city's own unit standing in it.
  isGarrison(u) {
    const c = this.game.cityAt(u.idx);
    return !!c && c.owner === u.owner;
  }

  // Fill for non-terrain map modes (land tiles only).
  modeFill(i) {
    const g = this.game, tl = g.tiles[i];
    const NEUTRAL = '#c9bd9c';
    const city = tl.ownerCity != null ? g.cityById(tl.ownerCity) : null;
    const owner = tl.owner;
    switch (this.mapMode) {
      case 'political': {
        if (owner < 0) return { fill: NEUTRAL };
        const lord = g.overlordOf?.(owner);
        // a vassal's land carries its overlord's stripes: spheres of influence at a glance
        return lord != null ? { fill: mapCol(g.players[owner]), hatch: rgba(mapCol(g.players[lord]), 0.85) } : { fill: mapCol(g.players[owner]) };
      }
      case 'culture': {
        if (owner < 0 || !city) return { fill: NEUTRAL };
        const cul = g.cultures?.[city.culture];
        if (!cul) return { fill: g.players[owner].color };
        // a people under a foreign regime: their colour, striped with the ruler's
        if (!g.related(cul.id, g.players[owner].culture)) return { fill: cul.color, hatch: g.players[owner].color };
        const foreign = g.affinity(city) >= 2;
        return { fill: cul.color, hatch: foreign ? rgba(INK, 0.45) : null, thin: true };
      }
      case 'specialty': {
        if (city && owner >= 0) return { fill: SPECIALTY[city.specialty].color };
        return { fill: mix(SPECIALTY[g.specialtyAt(i)].color, NEUTRAL, 0.65) };
      }
      case 'unrest': {
        if (!city || owner < 0) return { fill: NEUTRAL };
        if (owner !== this.viewer && !this.revealAll) return { fill: mix(g.players[owner].color, NEUTRAL, 0.7) };
        const MOOD = { content: '#5c9a4a', calming: '#c2b44a', restless: '#d98a3a', rioting: '#b8432e', insurrection: '#6e1a12' };
        return { fill: MOOD[g.moodState(city)], hatch: city.subsidy ? ['', 'rgba(40,90,170,0.5)', 'rgba(40,90,170,0.75)', 'rgba(40,90,170,0.95)'][city.subsidy] : null, thin: city.subsidy < 3 };
      }
    }
    return { fill: NEUTRAL };
  }

  // Trade map mode: deposits highlighted, routes drawn in both partners' colours,
  // raided routes flagged red.
  drawTrade(explored) {
    const g = this.game, ctx = this.ctx, S = this.size;
    // deposits
    for (let i = 0; i < g.tiles.length; i++) {
      if (explored && !explored[i]) continue;
      const good = g.tileYield(i);
      if (!good) continue;
      const [x, y] = this.tileCenter(i);
      if (x < -S || y < -S || x > this.vw + S || y > this.vh + S) continue;
      ctx.fillStyle = STRATEGIC[good].color; ctx.strokeStyle = INK; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(x, y - S * 0.45, Math.max(3, S * 0.16), 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    for (const r of g.routes || []) {
      if (!r.path || r.path.length < 2) continue;
      if (explored && !this.revealAll && r.a !== this.viewer && r.b !== this.viewer && !r.path.some(t => explored[t])) continue;
      const pts = r.path.map(t => this.tileCenter(t));
      for (let k = 1; k < pts.length; k++) pts[k][0] = this.near(pts[k - 1][0], pts[k][0]);
      const draw = (col, w, dash) => {
        ctx.strokeStyle = col; ctx.lineWidth = w; ctx.setLineDash(dash);
        ctx.beginPath(); pts.forEach(([x, y], k) => k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); ctx.stroke();
      };
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      draw(rgba(INK, 0.7), Math.max(4, S * 0.2), []);
      draw(g.players[r.a].color, Math.max(2.5, S * 0.11), [S * 0.5, S * 0.5]);
      ctx.lineDashOffset = S * 0.5;
      draw(g.players[r.b].color, Math.max(2.5, S * 0.11), [S * 0.5, S * 0.5]);
      ctx.lineDashOffset = 0; ctx.setLineDash([]);
      if (r.last?.raided != null || r.last?.blocked) {
        const [mx, my] = pts[Math.floor(pts.length / 2)];
        ctx.fillStyle = r.last.raided != null ? SEAL : '#7a6a55'; ctx.strokeStyle = INK; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(mx, my, Math.max(5, S * 0.22), 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = PAPER; ctx.font = `bold ${Math.max(9, S * 0.3)}px ${SERIF}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(r.last.raided != null ? '!' : '×', mx, my + 1); ctx.textBaseline = 'alphabetic';
      }
    }
  }

  // Region key for labels in the current map mode.
  regionKey(i) {
    const g = this.game, tl = g.tiles[i];
    if (TERRAIN[tl.t].water) return null;
    const city = tl.ownerCity != null ? g.cityById(tl.ownerCity) : null;
    if (!city || tl.owner < 0) return null;
    switch (this.mapMode) {
      case 'political': return 'p' + tl.owner;
      case 'culture': return 'c' + city.culture + ':' + (g.related(city.culture, g.players[tl.owner].culture) ? '' : tl.owner);
      case 'specialty': return 's' + city.specialty;
      case 'unrest': return (tl.owner === this.viewer || this.revealAll) ? 'u' + g.moodState(city) : null;
    }
    return null;
  }
  regionText(key, i) {
    const g = this.game, tl = g.tiles[i];
    const city = g.cityById(tl.ownerCity);
    switch (key[0]) {
      case 'p': return g.players[tl.owner].name;
      case 'c': return g.peopleLabel(city);
      case 's': return SPECIALTY[city.specialty].name;
      case 'u': return { content: 'Content', calming: 'Calming', restless: 'Restless', rioting: 'Rioting', insurrection: 'Insurrection' }[g.moodState(city)];
    }
    return '';
  }
  // Connected regions sharing a key, labelled at their centroid. Cached per game state.
  drawRegionLabels(explored) {
    const g = this.game, ctx = this.ctx, S = this.size;
    const sig = [this.mapMode, g.turn, g.current, g.cities.length, g.cultures?.length, this.viewer, this.revealAll].join('|');
    if (this._labelSig !== sig) {
      const N = g.tiles.length, seen = new Uint8Array(N), regions = [];
      for (let i = 0; i < N; i++) {
        if (seen[i] || (explored && !explored[i])) continue;
        const key = this.regionKey(i);
        if (!key) continue;
        const tiles = [i]; seen[i] = 1;
        for (let k = 0; k < tiles.length; k++) for (const n of g.neighbors(tiles[k])) {
          if (seen[n] || (explored && !explored[n]) || this.regionKey(n) !== key) continue;
          seen[n] = 1; tiles.push(n);
        }
        if (tiles.length < 4) continue;
        let sx = 0, sy = 0;
        for (const t of tiles) { const [c, r] = g.cr(t); sx += c + 0.5 * (r & 1); sy += r; }
        sx /= tiles.length; sy /= tiles.length;
        // anchor on the member tile nearest the centroid so concave regions stay labelled inside
        let best = tiles[0], bd = Infinity;
        for (const t of tiles) { const [c, r] = g.cr(t); const d = (c + 0.5 * (r & 1) - sx) ** 2 + (r - sy) ** 2; if (d < bd) { bd = d; best = t; } }
        regions.push({ anchor: best, size: tiles.length, text: this.regionText(key, best) });
      }
      this._labels = regions;
      this._labelSig = sig;
    }
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const r of this._labels) {
      const [x, y] = this.tileCenter(r.anchor);
      if (x < -200 || y < -50 || x > this.vw + 200 || y > this.vh + 50) continue;
      const fs = Math.max(11, Math.min(30, S * (0.35 + Math.sqrt(r.size) * 0.09)));
      ctx.font = `italic bold ${fs}px ${SERIF}`;
      ctx.lineWidth = Math.max(3, fs * 0.25); ctx.strokeStyle = rgba(PAPER, 0.85); ctx.lineJoin = 'round';
      ctx.strokeText(r.text, x, y);
      ctx.fillStyle = INK;
      ctx.fillText(r.text, x, y);
    }
    ctx.textBaseline = 'alphabetic';
  }

  // Diagonal hatch pattern anchored to the world so it doesn't slide when panning.
  hatch(color, thin) {
    const key = color + (thin ? ':t' : '');
    let p = this.patterns.get(key);
    if (!p) {
      const c = document.createElement('canvas');
      c.width = c.height = 10;
      const x = c.getContext('2d');
      x.strokeStyle = color; x.lineWidth = thin ? 1.2 : 3.2;
      x.beginPath();
      for (const o of [-10, 0, 10]) { x.moveTo(o, 10); x.lineTo(o + 10, 0); }
      x.stroke();
      p = this.ctx.createPattern(c, 'repeat');
      this.patterns.set(key, p);
    }
    if (p.setTransform) p.setTransform(new DOMMatrix().translateSelf(-this.camX + (this._ox || 0), -this.camY));
    return p;
  }

  neighborDirs(i) {
    // returns neighbor idx in order matching hexCorners edges (E, SE?..) — computed by pixel direction
    const g = this.game;
    const [c, r] = g.cr(i);
    const odd = r & 1;
    // edge k is between corner k-1 and k; corner angles -30+60k: edge 0 (between -90 & -30) faces NE
    const dirs = odd
      ? [[1, -1], [1, 0], [1, 1], [0, 1], [-1, 0], [0, -1]]
      : [[0, -1], [1, 0], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
    return dirs.map(([dc, dr]) => {
      let nc = c + dc;
      const nr = r + dr;
      if (g.wrap) nc = (nc + g.W) % g.W;
      if (nc < 0 || nr < 0 || nc >= g.W || nr >= g.H) return null;
      return nr * g.W + nc;
    });
  }

  hexPath(x, y, s) {
    const ctx = this.ctx;
    ctx.beginPath();
    for (let k = 0; k < 6; k++) {
      const a = Math.PI / 180 * (60 * k - 30);
      const px = x + s * Math.cos(a), py = y + s * Math.sin(a);
      if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
  }

  // Ink glyphs for terrain, drawn only at near zoom.
  drawTerrainGlyph(t, x, y, S, i) {
    const ctx = this.ctx;
    const jx = (((i * 13) % 7) - 3) * S * 0.03, jy = (((i * 29) % 5) - 2) * S * 0.03;
    ctx.strokeStyle = rgba(INK, 0.72); ctx.fillStyle = rgba(INK, 0.72); ctx.lineWidth = Math.max(0.8, S * 0.04); ctx.lineCap = 'round';
    switch (t) {
      case 'forest':
        for (const [dx, dy] of [[-0.3, 0.1], [0.2, -0.2], [0.05, 0.32], [0.38, 0.16], [-0.12, -0.24]]) {
          const px = x + dx * S + jx, py = y + dy * S + jy;
          ctx.beginPath(); ctx.arc(px, py - S * 0.08, S * 0.1, 0, Math.PI * 2); ctx.fillStyle = 'rgba(110,130,80,0.9)'; ctx.fill(); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(px, py + S * 0.02); ctx.lineTo(px, py + S * 0.1); ctx.stroke();
        }
        break;
      case 'hills':
        for (const [dx, dy] of [[-0.22, 0.12], [0.22, -0.08]]) {
          const px = x + dx * S + jx, py = y + dy * S + jy;
          ctx.beginPath(); ctx.arc(px, py + S * 0.15, S * 0.22, Math.PI * 1.05, Math.PI * 1.95); ctx.stroke();
          for (let k = 0; k < 3; k++) { ctx.beginPath(); ctx.moveTo(px + S * (0.02 + k * 0.05), py - S * 0.02 + k * S * 0.03); ctx.lineTo(px + S * (0.06 + k * 0.05), py + S * 0.1); ctx.stroke(); }
        }
        break;
      case 'mountain':
        ctx.beginPath(); ctx.moveTo(x - S * 0.48, y + S * 0.3); ctx.lineTo(x - S * 0.08, y - S * 0.42); ctx.lineTo(x + S * 0.34, y + S * 0.3);
        ctx.fillStyle = '#d9cdb2'; ctx.fill(); ctx.stroke();
        for (let k = 0; k < 5; k++) { ctx.beginPath(); ctx.moveTo(x - S * 0.08 + k * S * 0.06, y - S * 0.38 + k * S * 0.12); ctx.lineTo(x - S * 0.02 + k * S * 0.06, y + S * 0.28); ctx.stroke(); }
        break;
      case 'marsh':
        for (let k = -1; k <= 1; k++) {
          ctx.beginPath(); ctx.moveTo(x - S * 0.25 + jx, y + k * S * 0.2 + jy); ctx.lineTo(x + S * 0.05 + jx, y + k * S * 0.2 + jy); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(x + S * 0.12 + jx, y + k * S * 0.2 + jy); ctx.lineTo(x + S * 0.12 + jx, y + k * S * 0.2 - S * 0.12 + jy); ctx.stroke();
        }
        break;
      case 'desert':
        for (let k = 0; k < 6; k++) { ctx.beginPath(); ctx.arc(x + ((k * 37) % 9 - 4) * S * 0.08, y + ((k * 53) % 7 - 3) * S * 0.08, Math.max(0.6, S * 0.02), 0, Math.PI * 2); ctx.fill(); }
        break;
      case 'steppe':
        for (const [dx, dy] of [[-0.22, 0.1], [0.2, -0.12], [0.05, 0.28]]) {
          const px = x + dx * S + jx, py = y + dy * S + jy;
          ctx.beginPath(); ctx.moveTo(px - S * 0.06, py - S * 0.1); ctx.lineTo(px, py); ctx.lineTo(px + S * 0.06, py - S * 0.1); ctx.stroke();
        }
        break;
      case 'ocean': case 'shallows':
        ctx.strokeStyle = rgba(INK, 0.16);
        ctx.beginPath(); ctx.moveTo(x - S * 0.25 + jx, y + jy); ctx.quadraticCurveTo(x - S * 0.12 + jx, y - S * 0.08 + jy, x + jx, y + jy); ctx.quadraticCurveTo(x + S * 0.12 + jx, y + S * 0.08 + jy, x + S * 0.25 + jx, y + jy); ctx.stroke();
        break;
    }
  }

  // Improvements sit in the lower-left of the tile so a unit token (lower right) never hides them.
  drawImprovement(k, x, y, S) {
    const ctx = this.ctx;
    ctx.lineWidth = Math.max(1, S * 0.045); ctx.lineCap = 'round';
    const ix = x - S * 0.22, iy = y + S * 0.28;
    switch (k) {
      case 'farm': case 'bigfarm': case 'irrigate': case 'reedbeds': {
        ctx.strokeStyle = k === 'irrigate' ? '#3f7f95' : k === 'reedbeds' ? '#5f7a40' : '#8a6a1e';
        const rows = k === 'bigfarm' ? 4 : 3;
        for (let d = 0; d < rows; d++) { ctx.beginPath(); ctx.moveTo(ix - S * 0.22, iy - S * 0.12 + d * S * 0.08); ctx.lineTo(ix + S * 0.2, iy - S * 0.12 + d * S * 0.08); ctx.stroke(); }
        break;
      }
      case 'pasture':
        ctx.strokeStyle = '#6a4a2a';
        ctx.strokeRect(ix - S * 0.18, iy - S * 0.14, S * 0.36, S * 0.24);
        break;
      case 'lumber':
        ctx.fillStyle = '#8a5a2a'; ctx.strokeStyle = INK; ctx.lineWidth = 0.8;
        for (const o of [0, -0.09]) { ctx.beginPath(); ctx.rect(ix - S * 0.18, iy + o * S, S * 0.36, S * 0.07); ctx.fill(); ctx.stroke(); }
        break;
      case 'mine': case 'quarry': case 'bogpit':
        ctx.fillStyle = INK;
        ctx.beginPath(); ctx.arc(ix, iy + S * 0.04, S * 0.13, Math.PI, 0); ctx.fill();
        ctx.fillStyle = k === 'quarry' ? '#d8d0b0' : '#a9a9b8';
        ctx.fillRect(ix - S * 0.18, iy + S * 0.04, S * 0.36, S * 0.05);
        break;
      case 'hunt': case 'gather': case 'plantation': case 'fishery': case 'whaling':
        ctx.strokeStyle = INK; ctx.fillStyle = k === 'fishery' || k === 'whaling' ? '#5a8a9a' : '#a07a3a';
        ctx.beginPath(); ctx.arc(ix, iy, S * 0.08, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        break;
    }
  }

  // Yields overlay. With a city selected: every tile of its land, worked ones outlined solid and
  // unworked dashed, each with its yield as pips (food dots, labour squares, a good's coloured
  // disc). With no city selected: only the tiles your cities work, so the map stays readable.
  drawYields(list, explored) {
    const g = this.game, ctx = this.ctx, S = this.size;
    if (S < 12) return;
    const jobs = g.jobsOn?.();
    const selCity = this.selected != null && this.selKind !== 'unit' ? g.cityAt(this.selected) : null;
    const cache = new Map();
    const workedBy = (c) => {
      if (!cache.has(c.id)) cache.set(c.id, new Set(jobs ? g.jobs(c).tiles : g.cityTiles(c)));
      return cache.get(c.id);
    };
    for (const i of list) {
      if (explored && !explored[i]) continue;
      const tl = g.tiles[i];
      if (tl.ownerCity == null) continue;
      const c = g.cityById(tl.ownerCity);
      if (!c) continue;
      if (selCity ? c !== selCity : (!this.revealAll && c.owner !== this.viewer)) continue;
      const [x, y] = this.tileCenter(i);
      if (x < -S || y < -S || x > this.vw + S || y > this.vh + S) continue;
      if (i === c.idx) {
        if (jobs && c === selCity) this.pips(x, y - S * 0.95, [['food', CENTER_FOOD]], true, '+');
        continue;
      }
      const worked = workedBy(c).has(i);
      if (!selCity && !worked) continue;
      let items;
      if (jobs) {
        const o = g.tileOut(c, i);
        items = [];
        if (o.food) items.push(['food', o.food]);
        if (o.prod) items.push(['prod', o.prod]);
        if (o.good && o.n) items.push([o.good, o.n]);
      } else {
        const good = g.tileYield(i);
        if (!tl.imp || !good) continue;
        items = [[good, 1]];
      }
      if (!items.length) continue;
      if (selCity) {
        this.hexPath(x, y, S * 0.88);
        ctx.strokeStyle = worked ? rgba(INK, 0.85) : rgba(INK, 0.4); ctx.lineWidth = worked ? 2 : 1;
        ctx.setLineDash(worked ? [] : [3, 3]); ctx.stroke(); ctx.setLineDash([]);
      }
      this.pips(x, y - S * 0.2, items, worked, '', jobs && g.pinnedTile(c, i), g.players[c.owner].color);
    }
  }
  // A row of yield pips centred at (x, y). Up to 4 of a kind draw as pips; more as a number.
  pips(x, y, items, worked, prefix = '', pinned = false, ownerCol = null) {
    const ctx = this.ctx, S = this.size;
    const r = Math.max(2.8, Math.min(6, S * 0.12)), gap = r * 2.25;
    const marks = [];
    for (const [k, n] of items) {
      const whole = Math.round(n * 2) / 2;
      if (whole > 4 || prefix) marks.push({ k, txt: prefix + (Math.round(n * 10) / 10) });
      else for (let q = 0; q < Math.floor(whole); q++) marks.push({ k });
      if (whole % 1 && whole <= 4 && !prefix) marks.push({ k, half: true });
    }
    ctx.font = `bold ${Math.max(9, Math.round(r * 2.2))}px ${SERIF}`;
    const widths = marks.map(m => (m.txt ? ctx.measureText(m.txt).width + r * 2.6 : gap));
    const total = widths.reduce((a, b) => a + b, 0);
    let px = x - total / 2;
    // a pale backing strip keeps the pips legible on any ground
    rrect(ctx, px - r * 0.6, y - r * 1.4, total + r * 1.2, r * 2.8, r * 1.4);
    ctx.fillStyle = worked ? 'rgba(239,228,200,0.92)' : 'rgba(239,228,200,0.55)'; ctx.fill();
    if (worked && ownerCol) { ctx.strokeStyle = ownerCol; ctx.lineWidth = 1.5; ctx.stroke(); }
    ctx.globalAlpha = worked ? 1 : 0.6;
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    marks.forEach((m, n) => {
      const cx = px + r * 1.1;
      const col = m.k === 'food' ? '#c9a227' : m.k === 'prod' ? '#9a5a2e' : STRATEGIC[m.k]?.color || '#888';
      ctx.fillStyle = col; ctx.strokeStyle = INK; ctx.lineWidth = 1;
      ctx.beginPath();
      if (m.k === 'prod') ctx.rect(cx - r * 0.85, y - r * 0.85, r * 1.7, r * 1.7); else ctx.arc(cx, y, r, 0, Math.PI * 2);
      if (m.half) { ctx.save(); ctx.clip(); ctx.fillRect(cx - r, y - r, r, r * 2); ctx.restore(); ctx.stroke(); }
      else { ctx.fill(); ctx.stroke(); }
      if (m.txt) { ctx.fillStyle = INK; ctx.fillText(m.txt, cx + r * 1.3, y + 0.5); }
      px += widths[n];
    });
    ctx.globalAlpha = 1;
    if (pinned) { // placed by hand: a wax-seal dot on the right
      ctx.beginPath(); ctx.arc(x + total / 2 + r * 0.9, y - r, r * 0.75, 0, Math.PI * 2);
      ctx.fillStyle = SEAL; ctx.fill(); ctx.strokeStyle = PAPER; ctx.lineWidth = 1; ctx.stroke();
    }
    ctx.textBaseline = 'alphabetic';
  }

  // City plate: a cream disc ringed in the owner's colour, with ink houses for its size.
  drawCity(c, x, y, S) {
    const ctx = this.ctx, g = this.game, p = g.players[c.owner];
    const near = S >= NEAR;
    const R = near ? S * 0.5 : Math.max(5, S * 0.48);
    ctx.beginPath(); ctx.arc(x + 1.5, y + 2, R, 0, Math.PI * 2); ctx.fillStyle = 'rgba(60,40,20,0.3)'; ctx.fill();
    ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2); ctx.fillStyle = PAPER; ctx.fill();
    ctx.strokeStyle = mapCol(p); ctx.lineWidth = Math.max(2, S * 0.09); ctx.stroke();
    ctx.beginPath(); ctx.arc(x, y, R + Math.max(1, S * 0.045), 0, Math.PI * 2); ctx.strokeStyle = INK; ctx.lineWidth = 1.2; ctx.stroke();
    if (c.buildings.includes('walls')) {
      ctx.beginPath(); ctx.arc(x, y, R + S * 0.12, 0, Math.PI * 2);
      ctx.setLineDash([Math.max(2, S * 0.08), Math.max(1.5, S * 0.05)]); ctx.lineWidth = Math.max(2, S * 0.07); ctx.strokeStyle = INK; ctx.stroke(); ctx.setLineDash([]);
    }
    if (near) {
      const n = Math.min(5, 1 + Math.floor(c.level / 2));
      const pos = [[0, -0.13], [-0.21, 0.05], [0.21, 0.05], [-0.1, 0.23], [0.12, 0.23]];
      for (let k = 0; k < n; k++) {
        const [dx, dy] = pos[k], hx = x + dx * S, hy = y + dy * S, w = S * 0.16;
        ctx.beginPath(); ctx.moveTo(hx - w / 2, hy + w * 0.4); ctx.lineTo(hx - w / 2, hy - w * 0.2); ctx.lineTo(hx, hy - w * 0.65); ctx.lineTo(hx + w / 2, hy - w * 0.2); ctx.lineTo(hx + w / 2, hy + w * 0.4); ctx.closePath();
        ctx.fillStyle = k === 0 ? p.color : '#f6efdc'; ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = 1; ctx.stroke();
      }
      // the garrison: a small token on the plate's rim
      const gu = this.garrisonOf(c);
      if (gu && !(this.selKind === 'unit' && this.selected === c.idx)) this.token(gu, x + R * 0.82, y + R * 0.62, S * 0.17, true);
    } else {
      ctx.fillStyle = INK; ctx.font = `bold ${Math.round(R * 1.1)}px ${SERIF}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(c.level), x, y + 0.5); ctx.textBaseline = 'alphabetic';
    }
  }
  garrisonOf(c) {
    const u = this.game.unitAt(c.idx);
    if (!u || u.owner !== c.owner) return null;
    if (!this.revealAll && this.game.isHiddenFrom(u, this.viewer)) return null;
    const vis = this.revealAll ? null : (this.game.players[this.viewer]._vis || null);
    return vis && !vis[c.idx] ? null : u;
  }

  // City name, drawn after units so a token never covers it: italic serif name with flags,
  // then a line with its size and trouble, then its growth bar.
  drawCityLabel(c, x, y, S) {
    if (S < 13) return;
    const ctx = this.ctx, g = this.game;
    const mine = c.owner === this.viewer || this.revealAll;
    const fs = Math.max(11, Math.min(16, S * 0.46));
    const ly = y + (S >= NEAR ? S * 0.82 : S * 0.75);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
    const label = c.name + (c.capital ? ' ✠' : '');
    ctx.font = `italic bold ${fs}px ${SERIF}`;
    const tw = ctx.measureText(label).width;
    ctx.lineWidth = 4; ctx.strokeStyle = rgba(PAPER, 0.92); ctx.strokeText(label, x, ly);
    ctx.fillStyle = INK; ctx.fillText(label, x, ly);
    // size and trouble
    let sub = 'pop. ' + c.level, bad = false;
    if (mine) {
      const un = g.unrest(c).net, riot = (c.unrest || 0) >= 6;
      if (riot) { sub += ' · rioting'; bad = true; } else if (un > 0) { sub += ' · unrest'; bad = true; }
      if (c.owner === this.viewer && !g.isConnected(c)) { sub += ' · cut off'; bad = true; }
    }
    const fs2 = Math.round(fs * 0.76), sy = ly + fs * 0.95;
    ctx.font = `${fs2}px ${SERIF}`;
    ctx.lineWidth = 3; ctx.strokeText(sub, x, sy);
    ctx.fillStyle = bad ? SEAL : rgba(INK, 0.85); ctx.fillText(sub, x, sy);
    if (S >= NEAR) { // growth toward the next level
      const { need, filled } = g.growthPips(c);
      const bw = Math.max(26, Math.min(tw, 70)), by = sy + fs2 * 0.75;
      ctx.fillStyle = rgba(PAPER, 0.9); ctx.fillRect(x - bw / 2 - 1, by - 1, bw + 2, 5);
      ctx.fillStyle = '#6b8f3a'; ctx.fillRect(x - bw / 2, by, bw * Math.min(1, need ? filled / need : 0), 3);
      ctx.strokeStyle = rgba(INK, 0.6); ctx.lineWidth = 0.8; ctx.strokeRect(x - bw / 2, by, bw, 3);
    }
    ctx.textBaseline = 'alphabetic';
  }

  // A unit: an owner-coloured token with an ink rim and an icon for what it is. At far zoom a dot.
  drawUnit(u, x, y, S) {
    const ctx = this.ctx, g = this.game, p = g.players[u.owner];
    if (S < NEAR) {
      ctx.beginPath(); ctx.arc(x + S * 0.28, y + S * 0.25, Math.max(2.5, S * 0.18), 0, Math.PI * 2);
      ctx.fillStyle = p.color; ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = 1; ctx.stroke();
      return;
    }
    this.token(u, x + S * 0.2, y + S * 0.2, S * 0.27, false);
  }
  token(u, cx, cy, r, small) {
    const ctx = this.ctx, g = this.game, p = g.players[u.owner], U = UNITS[u.type];
    const kind = g.embarked(u) ? 'ship' : unitClass(u.type);
    ctx.beginPath(); ctx.arc(cx + 1.5, cy + 2, r, 0, Math.PI * 2); ctx.fillStyle = 'rgba(60,40,20,0.35)'; ctx.fill();
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fillStyle = p.color; ctx.fill();
    ctx.strokeStyle = INK; ctx.lineWidth = small ? 1.2 : 1.6; ctx.stroke();
    if (!small) { ctx.beginPath(); ctx.arc(cx, cy, r * 0.8, 0, Math.PI * 2); ctx.strokeStyle = light(p.color) ? rgba(INK, 0.35) : 'rgba(255,248,230,0.55)'; ctx.lineWidth = 1; ctx.stroke(); }
    icon(ctx, kind, cx, cy, r * 0.56, light(p.color) ? INK : '#fbf4e2', Math.max(1, r * 0.16));
    if (small) return;
    if (U.unique) { // a people's own unit: a gold notch
      ctx.beginPath(); ctx.arc(cx, cy, r, -Math.PI * 0.45, -Math.PI * 0.05); ctx.strokeStyle = '#c8a040'; ctx.lineWidth = 3; ctx.stroke();
    }
    if (u.vet) { ctx.fillStyle = '#d8a82a'; ctx.strokeStyle = INK; ctx.lineWidth = 0.8; star(ctx, cx - r * 0.95, cy - r * 0.85, Math.max(3, r * 0.34)); ctx.fill(); ctx.stroke(); }
    const mh = g.maxHp(u);
    if (u.hp < mh) {
      const bw = r * 1.9, f = u.hp / mh;
      ctx.fillStyle = rgba(PAPER, 0.9); ctx.fillRect(cx - bw / 2 - 1, cy + r + 2, bw + 2, 5);
      ctx.fillStyle = f > 0.5 ? '#5c8a3a' : f > 0.25 ? '#c08a20' : SEAL; ctx.fillRect(cx - bw / 2, cy + r + 3, bw * f, 3);
    }
    // spent for the turn: faded
    if (u.owner === g.current && g.players[u.owner].human && u.mvLeft <= 0 && (u.attacked || g.attackTargets(u).length === 0)) {
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fillStyle = 'rgba(239,228,200,0.5)'; ctx.fill();
    }
  }

  // What the pointer is over, as card lines: [kind, text], kind 'h' heading, 'n' normal, 'w' warning.
  tileInfo(i) {
    const g = this.game, tl = g.tiles[i], T = TERRAIN[tl.t], out = [];
    const visible = this.revealAll || g.visibleTo(this.viewer, i);
    const city = g.cityAt(i);
    const u = visible ? g.unitAt(i) : null;
    const seeU = u && (this.revealAll || !g.isHiddenFrom(u, this.viewer));
    if (city) {
      out.push(['h', `${city.name} · pop. ${city.level}`]);
      out.push(['n', g.players[city.owner].name + (city.capital ? ', capital' : '')]);
    }
    if (seeU) {
      const U = UNITS[u.type], mine = u.owner === this.viewer;
      out.push([city ? 'n' : 'h', `${U.name}${u.vet ? ' (veteran)' : ''}${city ? ' in garrison' : ''}`]);
      out.push(['n', `${mine ? 'Yours' : g.players[u.owner].name} · ${u.hp}/${g.maxHp(u)} hp${mine ? ` · ${Math.max(0, u.mvLeft)}/${U.mv} moves` : ''}`]);
      if (!mine && u.owner >= 0 && g.atWar(this.viewer, u.owner)) out.push(['w', 'At war with you']);
    }
    const bits = [T.name];
    if (tl.river && !T.water) bits.push('river');
    if (tl.res) bits.push(RESOURCES[tl.res].name.toLowerCase());
    out.push([out.length ? 'n' : 'h', bits.join(', ')]);
    if (tl.imp) out.push(['n', (IMPROVEMENTS[tl.imp]?.name || tl.imp) + (tl.damaged ? ' (damaged)' : '')]);
    if (!city && tl.owner >= 0) {
      const oc = tl.ownerCity != null ? g.cityById(tl.ownerCity) : null;
      out.push(['n', `Land of ${oc ? oc.name : g.players[tl.owner].name}`]);
      if (oc && g.jobsOn?.() && (oc.owner === this.viewer || this.revealAll)) {
        const o = g.tileOut(oc, i), f = (n) => Math.round(n * 10) / 10, y = [];
        if (o.food) y.push(`${f(o.food)} food`);
        if (o.prod) y.push(`${f(o.prod)} labour`);
        if (o.good && o.n) y.push(`${f(o.n)} ${STRATEGIC[o.good].name.toLowerCase()}`);
        const worked = g.jobs(oc).tiles.includes(i);
        if (y.length) out.push(['n', `${y.join(', ')}${worked ? ' · worked' : ''}`]);
      }
    }
    if (!T.water && T.def !== 1) out.push(['n', `Defence ${T.def > 1 ? '+' : ''}${Math.round((T.def - 1) * 100)}%`]);
    if (tl.damaged || (tl.owner >= 0 && seeU && u.owner !== tl.owner && g.atWar(u.owner, tl.owner))) {
      if (!out.some(l => l[0] === 'w')) out.push(['w', 'Occupied or damaged land yields nothing']);
    }
    return out;
  }

  // A small parchment note beside a tile. warn: an action preview, edged in red.
  drawNote(i, lines, warn) {
    const ctx = this.ctx, S = this.size;
    const [x, y] = this.tileCenter(i);
    const lh = 17, pad = 9;
    let w = 0;
    for (const [k, t] of lines) { ctx.font = `${k === 'h' ? 'bold 14px' : '13px'} ${SERIF}`; w = Math.max(w, ctx.measureText(t).width); }
    w += pad * 2 + 6; const h = lines.length * lh + pad * 1.4;
    let bx = x + S * 0.95, by = y - h / 2;
    if (bx + w > this.vw - 8) bx = x - S * 0.95 - w;
    by = Math.max(56, Math.min(this.vh - h - 8, by));
    ctx.fillStyle = 'rgba(60,40,20,0.25)'; rrect(ctx, bx + 2, by + 3, w, h, 5); ctx.fill();
    ctx.fillStyle = PAPER; rrect(ctx, bx, by, w, h, 5); ctx.fill();
    ctx.strokeStyle = warn ? SEAL : INK; ctx.lineWidth = warn ? 1.6 : 1; ctx.stroke();
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    lines.forEach(([k, t], n) => {
      ctx.font = `${k === 'h' ? 'bold 14px' : '13px'} ${SERIF}`;
      ctx.fillStyle = k === 'w' ? SEAL : k === 'h' ? INK : rgba(INK, 0.82);
      ctx.fillText(t, bx + pad, by + pad * 0.7 + lh / 2 + n * lh);
    });
    ctx.textBaseline = 'alphabetic';
  }

  drawMinimap(mc) {
    const g = this.game, ctx = mc.getContext('2d');
    const w = mc.width, h = mc.height;
    const sx = w / (g.W + 0.5), sy = h / g.H;
    ctx.fillStyle = VELLUM; ctx.fillRect(0, 0, w, h);
    const pl = g.players[this.viewer];
    for (let i = 0; i < g.tiles.length; i++) {
      if (!this.revealAll && !pl.explored[i]) continue;
      const [c, r] = g.cr(i);
      const tl = g.tiles[i];
      const base = ATLAS[tl.t] || PAPER;
      ctx.fillStyle = tl.owner >= 0 && !TERRAIN[tl.t].water ? mix(base, mapCol(g.players[tl.owner]), 0.55) : base;
      ctx.fillRect((c + 0.5 * (r & 1)) * sx, r * sy, sx + 0.5, sy + 0.5);
      if (tl.city >= 0) { ctx.fillStyle = INK; ctx.fillRect((c + 0.5 * (r & 1)) * sx - 1, r * sy - 1, sx + 2, sy + 2); }
    }
    // viewport
    const [ww, wh] = this.worldSize();
    ctx.strokeStyle = SEAL; ctx.lineWidth = 1.5;
    const rx = this.camX / ww * w, ry = this.camY / wh * h, rw = this.vw / ww * w, rh = this.vh / wh * h;
    ctx.strokeRect(rx, ry, rw, rh);
    if (g.wrap && rx + rw > w) ctx.strokeRect(rx - w, ry, rw, rh); // the view runs over the seam
  }
}
