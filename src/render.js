// Canvas renderer: terrain, rivers, borders, cities, units, fog, overlays.
import { hexToPixel, pixelToHex, hexCorners, SQRT3 } from './hex.js';
import { CENTER_FOOD } from './jobs.js';
import { TERRAIN, SPECIALTY, UNITS, RESOURCES, IMPROVEMENTS, STRATEGIC } from './data.js';

function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  r = Math.min(255, Math.max(0, Math.round(r * f)));
  g = Math.min(255, Math.max(0, Math.round(g * f)));
  b = Math.min(255, Math.max(0, Math.round(b * f)));
  return `rgb(${r},${g},${b})`;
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
    this.hover = null;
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
    ctx.fillStyle = '#0b1622';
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

    // visible tile range
    const r0 = Math.max(0, Math.floor((this.camY - S) / (S * 1.5)));
    const r1 = Math.min(g.H - 1, Math.ceil((this.camY + this.vh + S) / (S * 1.5)));
    const c0 = Math.max(0, Math.floor(camX / (S * SQRT3)) - 1);
    const c1 = Math.min(g.W - 1, Math.ceil((camX + this.vw) / (S * SQRT3)) + 1);
    const list = [];
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) list.push(r * g.W + c);

    const terrainMode = this.mapMode === 'terrain' || this.mapMode === 'trade';
    // pass 1: terrain (or map-mode fills)
    for (const i of list) {
      if (explored && !explored[i]) continue;
      const [x, y] = this.tileCenter(i);
      const tl = g.tiles[i];
      const T = TERRAIN[tl.t];
      const elevTint = 0.92 + ((g.elev[i] * 997) % 1) * 0.12;
      this.hexPath(x, y, S + 0.6);
      if (terrainMode) {
        ctx.fillStyle = shade(T.color, elevTint);
        ctx.fill();
        this.drawTerrainGlyph(tl.t, x, y, S, i);
        continue;
      }
      if (T.water) { ctx.fillStyle = T.deep ? '#10161d' : '#18212b'; ctx.fill(); continue; } // neutral seas never clash with tribe colours
      const m = this.modeFill(i);
      ctx.fillStyle = m.fill; ctx.fill();
      if (m.hatch) { ctx.fillStyle = this.hatch(m.hatch, m.thin); ctx.fill(); }
    }
    // rivers
    ctx.lineCap = 'round';
    for (const i of (terrainMode ? list : [])) {
      if (explored && !explored[i]) continue;
      const tl = g.tiles[i];
      if (!tl.river || tl.riverTo < 0) continue;
      const [x, y] = this.tileCenter(i);
      let [x2, y2] = this.tileCenter(tl.riverTo);
      x2 = this.near(x, x2);
      ctx.strokeStyle = '#4aa6e0';
      ctx.lineWidth = Math.max(2, S * 0.16);
      ctx.beginPath(); ctx.moveTo(x, y);
      const mx = (x + x2) / 2 + ((i * 7) % 5 - 2) * S * 0.05, my = (y + y2) / 2;
      ctx.quadraticCurveTo(mx, my, x2, y2);
      ctx.stroke();
    }
    // resources / improvements / ruins
    for (const i of (terrainMode ? list : [])) {
      if (explored && !explored[i]) continue;
      const tl = g.tiles[i];
      const [x, y] = this.tileCenter(i);
      if (tl.res && tl.city < 0) {
        const R = RESOURCES[tl.res];
        ctx.fillStyle = R.color;
        ctx.strokeStyle = 'rgba(0,0,0,0.55)';
        ctx.lineWidth = 1;
        const rx = x + S * 0.38, ry = y + S * 0.3, rr = S * 0.13;
        ctx.beginPath(); ctx.arc(rx, ry, rr, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
      if (tl.imp) this.drawImprovement(tl.imp, x, y, S);
      if (tl.damaged) {
        ctx.strokeStyle = '#ff3a2a'; ctx.lineWidth = Math.max(1.5, S * 0.08);
        ctx.beginPath(); ctx.moveTo(x - S * 0.25, y - S * 0.25); ctx.lineTo(x + S * 0.25, y + S * 0.25);
        ctx.moveTo(x + S * 0.25, y - S * 0.25); ctx.lineTo(x - S * 0.25, y + S * 0.25); ctx.stroke();
      }
      if (tl.ruin) {
        ctx.fillStyle = '#6d5b4b'; ctx.strokeStyle = '#2a2018'; ctx.lineWidth = 1;
        for (let k = -1; k <= 1; k++) {
          ctx.fillRect(x + k * S * 0.18 - S * 0.06, y - S * 0.15 - (k === 0 ? S * 0.1 : 0), S * 0.12, S * 0.32 + (k === 0 ? S * 0.1 : 0));
        }
        ctx.fillRect(x - S * 0.3, y + S * 0.15, S * 0.6, S * 0.07);
      }
    }
    // roads: lines between neighbouring road tiles (cities count as road)
    if (terrainMode || this.mapMode === 'political') {
      ctx.strokeStyle = this.mapMode === 'political' ? 'rgba(255,255,255,0.35)' : '#9a7448';
      ctx.lineWidth = Math.max(1.5, S * 0.13); ctx.lineCap = 'round';
      ctx.beginPath();
      for (const i of list) {
        if (explored && !explored[i]) continue;
        if (!g.isRoad(i)) continue;
        const [x, y] = this.tileCenter(i);
        for (const n of g.neighbors(i)) {
          // each segment once, and only where at least one end is a real road (not city to city)
          if (n < i || !g.isRoad(n) || !(g.tiles[i].road || g.tiles[n].road)) continue;
          if (explored && !explored[n]) continue;
          const [x2, y2] = this.tileCenter(n);
          ctx.moveTo(x, y); ctx.lineTo(this.near(x, x2), y2);
        }
      }
      ctx.stroke();
    }
    // borders. A bloc (an overlord and its subjects, at any depth) is outlined in the overlord's
    // two-tone border; inside it, each subject's own colour marks its land.
    const bw = Math.max(1.5, S * 0.08);
    const top = (o) => (o < 0 ? -1 : g.topOverlord(o));
    const warEdges = [];
    for (const i of list) {
      if (explored && !explored[i]) continue;
      const tl = g.tiles[i];
      if (tl.owner < 0) continue;
      const [x, y] = this.tileCenter(i);
      const own = g.players[tl.owner], T = top(tl.owner), lord = g.players[T];
      const nb = this.neighborDirs(i);
      const outside = (n) => n === null || top(g.tiles[n].owner) !== T;
      const otherOwner = (n) => n === null || g.tiles[n].owner !== tl.owner;
      const lines = [[S - 0.5 - bw / 2, lord.color2 || '#111', bw, outside], [S - 0.5 - bw * 1.5, lord.color, bw, outside]];
      if (T !== tl.owner) lines.push([S - 0.5 - bw * 2.4, own.color, bw * 0.8, otherOwner]); // the subject's own line
      for (const [rad, c, w, edge] of lines) {
        const corners = hexCorners(x, y, rad);
        ctx.strokeStyle = c;
        ctx.lineWidth = w;
        ctx.beginPath();
        for (let k = 0; k < 6; k++) {
          if (!edge(nb[k])) continue;
          const a = corners[(k + 5) % 6], b = corners[k];
          ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
        }
        ctx.stroke();
      }
      // fronts: borders between tribes at war (each edge once)
      const corners = hexCorners(x, y, S);
      for (let k = 0; k < 6; k++) {
        const n = nb[k];
        if (n === null || n < i || g.tiles[n].owner < 0 || g.tiles[n].owner === tl.owner) continue;
        if (explored && !explored[n]) continue;
        if (!g.atWar(tl.owner, g.tiles[n].owner)) continue;
        warEdges.push(corners[(k + 5) % 6], corners[k]);
      }
      if (!terrainMode) continue;
      ctx.globalAlpha = 0.12;
      this.hexPath(x, y, S);
      ctx.fillStyle = own.color; ctx.fill();
      ctx.globalAlpha = 1;
    }
    if (warEdges.length) {
      ctx.strokeStyle = '#ff2a1a'; ctx.lineWidth = Math.max(2, S * 0.11); ctx.lineCap = 'butt';
      ctx.setLineDash([Math.max(3, S * 0.22), Math.max(2, S * 0.16)]);
      ctx.beginPath();
      for (let k = 0; k < warEdges.length; k += 2) { ctx.moveTo(warEdges[k][0], warEdges[k][1]); ctx.lineTo(warEdges[k + 1][0], warEdges[k + 1][1]); }
      ctx.stroke(); ctx.setLineDash([]); ctx.lineCap = 'round';
    }
    // highlights
    for (const [i, kind] of this.highlights) {
      const [x, y] = this.tileCenter(i);
      this.hexPath(x, y, S * 0.86);
      if (kind === 'move') { ctx.fillStyle = 'rgba(255,255,255,0.22)'; ctx.fill(); ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.lineWidth = 1.5; ctx.stroke(); }
      else if (kind === 'attack') { ctx.fillStyle = 'rgba(255,60,40,0.28)'; ctx.fill(); ctx.strokeStyle = '#ff5a40'; ctx.lineWidth = 2.5; ctx.stroke(); }
      else if (kind === 'capture') { ctx.fillStyle = 'rgba(255,200,40,0.3)'; ctx.fill(); ctx.strokeStyle = '#ffd040'; ctx.lineWidth = 2.5; ctx.stroke(); }
      else if (kind === 'site') { ctx.strokeStyle = 'rgba(120,255,140,0.8)'; ctx.setLineDash([4, 3]); ctx.lineWidth = 2; ctx.stroke(); ctx.setLineDash([]); }
    }
    // cities
    for (const c of g.cities) {
      if (explored && !explored[c.idx]) continue;
      const [x, y] = this.tileCenter(c.idx);
      if (x < -S * 2 || y < -S * 2 || x > this.vw + S * 2 || y > this.vh + S * 2) continue;
      this.drawCity(c, x, y, S);
    }
    // fog overlay for explored-but-not-visible
    if (vis) {
      ctx.fillStyle = 'rgba(8,14,22,0.42)';
      for (const i of list) {
        if (!explored[i] || vis[i]) continue;
        const [x, y] = this.tileCenter(i);
        this.hexPath(x, y, S + 0.6);
        ctx.fill();
      }
    }
    // units
    for (const u of g.units) {
      if (vis && !vis[u.idx]) continue;
      if (g.isHiddenFrom(u, this.viewer) && !this.revealAll) continue;
      let [x, y] = this.tileCenter(u.idx);
      const mv = this.anims.find(a => a.type === 'move' && a.uid === u.id);
      if (mv) {
        const t = Math.min(1, (now - mv.t0) / mv.dur);
        let [fx, fy] = this.tileCenter(mv.from);
        fx = this.near(x, fx);
        const e = t * (2 - t);
        x = fx + (x - fx) * e; y = fy + (y - fy) * e;
      }
      this.drawUnit(u, x, y, S);
    }
    if (this.showYields) this.drawYields(list, explored);
    // selection ring
    if (this.selected != null) {
      const [x, y] = this.tileCenter(this.selected);
      this.hexPath(x, y, S * 0.95);
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5; ctx.stroke();
    }
    if (this.hover != null) {
      const [x, y] = this.tileCenter(this.hover);
      this.hexPath(x, y, S * 0.95);
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 1.5; ctx.stroke();
    }
    if (this.hover != null && this.hoverLabel) {
      const [x, y] = this.tileCenter(this.hover);
      ctx.font = 'bold 13px sans-serif'; ctx.textAlign = 'center';
      const lines = this.hoverLabel.split('\n');
      const w = Math.max(...lines.map(l => ctx.measureText(l).width)) + 14;
      const hgt = lines.length * 16 + 8;
      ctx.fillStyle = 'rgba(10,14,20,0.92)'; ctx.strokeStyle = '#ff7a50'; ctx.lineWidth = 1;
      ctx.fillRect(x - w / 2, y - S - hgt, w, hgt); ctx.strokeRect(x - w / 2, y - S - hgt, w, hgt);
      ctx.fillStyle = '#fff';
      lines.forEach((l, k) => ctx.fillText(l, x, y - S - hgt + 18 + k * 16));
    }
    // goto path markers
    if (this.gotoMarks) for (const i of this.gotoMarks) {
      const [x, y] = this.tileCenter(i);
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.setLineDash([3, 3]);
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
        ctx.font = `bold ${Math.max(12, S * 0.55)}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.lineWidth = 3; ctx.strokeStyle = '#000';
        ctx.strokeText(a.text, x, y - S * 0.6 - t * S);
        ctx.fillStyle = a.color || '#fff';
        ctx.fillText(a.text, x, y - S * 0.6 - t * S);
        ctx.globalAlpha = 1;
      } else if (a.type === 'shot') {
        const [x1, y1] = this.tileCenter(a.from);
        let [x2, y2] = this.tileCenter(a.to);
        x2 = this.near(x1, x2);
        const px = x1 + (x2 - x1) * t, py = y1 + (y2 - y1) * t - Math.sin(t * Math.PI) * S * 0.8;
        ctx.fillStyle = '#ffeb90';
        ctx.beginPath(); ctx.arc(px, py, S * 0.1, 0, Math.PI * 2); ctx.fill();
      } else if (a.type === 'flash') {
        const [x, y] = this.tileCenter(a.idx);
        this.hexPath(x, y, S);
        ctx.fillStyle = `rgba(255,80,40,${0.5 * (1 - t)})`; ctx.fill();
      }
    }
  }

  // Fill for non-terrain map modes (land tiles only).
  modeFill(i) {
    const g = this.game, tl = g.tiles[i];
    const NEUTRAL = '#3a3f45';
    const city = tl.ownerCity != null ? g.cityById(tl.ownerCity) : null;
    const owner = tl.owner;
    switch (this.mapMode) {
      case 'political': {
        if (owner < 0) return { fill: NEUTRAL };
        const lord = g.overlordOf?.(owner);
        // a vassal's land carries its overlord's stripes: spheres of influence at a glance
        return lord != null ? { fill: g.players[owner].color, hatch: g.players[lord].color } : { fill: g.players[owner].color };
      }
      case 'culture': {
        if (owner < 0 || !city) return { fill: NEUTRAL };
        const cul = g.cultures?.[city.culture];
        if (!cul) return { fill: g.players[owner].color };
        // a people under a foreign regime: their colour, striped with the ruler's
        if (!g.related(cul.id, g.players[owner].culture)) return { fill: cul.color, hatch: g.players[owner].color };
        const foreign = g.affinity(city) >= 2;
        return { fill: cul.color, hatch: foreign ? 'rgba(0,0,0,0.45)' : null, thin: true };
      }
      case 'specialty': {
        if (city && owner >= 0) return { fill: SPECIALTY[city.specialty].color };
        return { fill: shade(SPECIALTY[g.specialtyAt(i)].color, 0.45) };
      }
      case 'unrest': {
        if (!city || owner < 0) return { fill: NEUTRAL };
        if (owner !== this.viewer && !this.revealAll) return { fill: shade(g.players[owner].color, 0.4) };
        const MOOD = { content: '#4caf50', calming: '#c8c840', restless: '#f09030', rioting: '#e04030', insurrection: '#901818' };
        return { fill: MOOD[g.moodState(city)], hatch: city.subsidy ? ['', 'rgba(80,160,255,0.6)', 'rgba(80,160,255,0.85)', 'rgba(150,200,255,1)'][city.subsidy] : null, thin: city.subsidy < 3 };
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
      ctx.fillStyle = STRATEGIC[good].color; ctx.strokeStyle = '#111'; ctx.lineWidth = 1.5;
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
      draw('rgba(0,0,0,0.6)', Math.max(4, S * 0.22), []);
      draw(g.players[r.a].color, Math.max(2.5, S * 0.12), [S * 0.5, S * 0.5]);
      ctx.lineDashOffset = S * 0.5;
      draw(g.players[r.b].color, Math.max(2.5, S * 0.12), [S * 0.5, S * 0.5]);
      ctx.lineDashOffset = 0; ctx.setLineDash([]);
      if (r.last?.raided != null || r.last?.blocked) {
        const [mx, my] = pts[Math.floor(pts.length / 2)];
        ctx.fillStyle = r.last.raided != null ? '#ff3a2a' : '#999'; ctx.strokeStyle = '#111'; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(mx, my, Math.max(5, S * 0.22), 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#fff'; ctx.font = `bold ${Math.max(9, S * 0.3)}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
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
      const fs = Math.max(10, Math.min(30, S * (0.35 + Math.sqrt(r.size) * 0.09)));
      ctx.font = `bold ${fs}px sans-serif`;
      ctx.lineWidth = Math.max(3, fs * 0.22); ctx.strokeStyle = 'rgba(0,0,0,0.75)';
      ctx.strokeText(r.text.toUpperCase(), x, y);
      ctx.fillStyle = '#fff';
      ctx.fillText(r.text.toUpperCase(), x, y);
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

  drawTerrainGlyph(t, x, y, S, i) {
    const ctx = this.ctx;
    const jx = (((i * 13) % 7) - 3) * S * 0.03, jy = (((i * 29) % 5) - 2) * S * 0.03;
    if (S < 14) return;
    switch (t) {
      case 'forest': {
        ctx.fillStyle = '#2a5e2a';
        for (const [dx, dy] of [[-0.3, 0.05], [0.25, -0.1], [0, 0.3]]) {
          const px = x + dx * S + jx, py = y + dy * S + jy;
          ctx.beginPath(); ctx.moveTo(px, py - S * 0.32); ctx.lineTo(px + S * 0.18, py + S * 0.05); ctx.lineTo(px - S * 0.18, py + S * 0.05); ctx.closePath(); ctx.fill();
        }
        break;
      }
      case 'hills': {
        ctx.strokeStyle = '#7a6a3a'; ctx.lineWidth = Math.max(1.2, S * 0.07);
        for (const [dx, dy] of [[-0.25, 0.1], [0.22, -0.12]]) {
          ctx.beginPath(); ctx.arc(x + dx * S + jx, y + dy * S + S * 0.15 + jy, S * 0.25, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke();
        }
        break;
      }
      case 'mountain': {
        ctx.fillStyle = '#6c6762';
        ctx.beginPath(); ctx.moveTo(x - S * 0.5, y + S * 0.3); ctx.lineTo(x - S * 0.1, y - S * 0.42); ctx.lineTo(x + S * 0.25, y + S * 0.3); ctx.fill();
        ctx.fillStyle = '#7b7671';
        ctx.beginPath(); ctx.moveTo(x - S * 0.05, y + S * 0.3); ctx.lineTo(x + S * 0.25, y - S * 0.2); ctx.lineTo(x + S * 0.55, y + S * 0.3); ctx.fill();
        ctx.fillStyle = '#f0f0f0';
        ctx.beginPath(); ctx.moveTo(x - S * 0.1, y - S * 0.42); ctx.lineTo(x - S * 0.2, y - S * 0.22); ctx.lineTo(x, y - S * 0.22); ctx.fill();
        break;
      }
      case 'marsh': {
        ctx.strokeStyle = '#3e5a48'; ctx.lineWidth = Math.max(1, S * 0.05);
        for (let k = -1; k <= 1; k++) {
          ctx.beginPath(); ctx.moveTo(x - S * 0.3 + jx, y + k * S * 0.22 + jy); ctx.lineTo(x + S * 0.3 + jx, y + k * S * 0.22 + jy); ctx.stroke();
        }
        ctx.strokeStyle = '#7a9a5a';
        ctx.beginPath(); ctx.moveTo(x + S * 0.15, y + S * 0.1); ctx.lineTo(x + S * 0.12, y - S * 0.25); ctx.moveTo(x + S * 0.22, y + S * 0.1); ctx.lineTo(x + S * 0.28, y - S * 0.18); ctx.stroke();
        break;
      }
      case 'desert': {
        ctx.strokeStyle = '#c9b06a'; ctx.lineWidth = Math.max(1, S * 0.05);
        ctx.beginPath(); ctx.moveTo(x - S * 0.4 + jx, y + jy); ctx.quadraticCurveTo(x - S * 0.1 + jx, y - S * 0.2 + jy, x + S * 0.2 + jx, y + jy); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x - S * 0.1 - jx, y + S * 0.25); ctx.quadraticCurveTo(x + S * 0.15, y + S * 0.05, x + S * 0.4, y + S * 0.25); ctx.stroke();
        break;
      }
      case 'steppe': {
        ctx.strokeStyle = '#a69d55'; ctx.lineWidth = Math.max(1, S * 0.045);
        for (const [dx, dy] of [[-0.25, 0.1], [0.2, -0.15], [0.1, 0.3]]) {
          const px = x + dx * S + jx, py = y + dy * S + jy;
          ctx.beginPath(); ctx.moveTo(px - S * 0.08, py - S * 0.12); ctx.lineTo(px, py); ctx.lineTo(px + S * 0.08, py - S * 0.12); ctx.moveTo(px, py); ctx.lineTo(px, py - S * 0.15); ctx.stroke();
        }
        break;
      }
      case 'plains': {
        ctx.fillStyle = 'rgba(255,255,255,0.08)';
        ctx.beginPath(); ctx.arc(x + jx, y + jy, S * 0.25, 0, Math.PI * 2); ctx.fill();
        break;
      }
      case 'ocean': case 'shallows': {
        ctx.strokeStyle = t === 'ocean' ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.15)';
        ctx.lineWidth = Math.max(1, S * 0.05);
        ctx.beginPath(); ctx.moveTo(x - S * 0.3 + jx, y + jy); ctx.quadraticCurveTo(x - S * 0.15 + jx, y - S * 0.12 + jy, x + jx, y + jy); ctx.quadraticCurveTo(x + S * 0.15 + jx, y + S * 0.12 + jy, x + S * 0.3 + jx, y + jy); ctx.stroke();
        break;
      }
    }
  }

  drawImprovement(k, x, y, S) {
    const ctx = this.ctx;
    ctx.lineWidth = Math.max(1, S * 0.05);
    switch (k) {
      case 'farm': case 'irrigate': case 'reedbeds':
        ctx.strokeStyle = k === 'farm' ? '#e8d050' : k === 'irrigate' ? '#50c8e0' : '#a0c070';
        for (let d = -2; d <= 2; d++) { ctx.beginPath(); ctx.moveTo(x - S * 0.45, y + d * S * 0.12); ctx.lineTo(x + S * 0.45, y + d * S * 0.12); ctx.stroke(); }
        break;
      case 'pasture':
        ctx.strokeStyle = '#7a5a3a';
        ctx.strokeRect(x - S * 0.35, y - S * 0.25, S * 0.7, S * 0.5);
        break;
      case 'lumber':
        ctx.fillStyle = '#8a5a2a';
        ctx.fillRect(x - S * 0.3, y + S * 0.15, S * 0.6, S * 0.1); ctx.fillRect(x - S * 0.25, y + S * 0.03, S * 0.5, S * 0.1);
        break;
      case 'mine': case 'quarry':
        ctx.fillStyle = '#2a2a2a';
        ctx.beginPath(); ctx.arc(x, y + S * 0.15, S * 0.16, Math.PI, 0); ctx.fill();
        ctx.fillStyle = k === 'mine' ? '#c0c0d8' : '#d8d0b0';
        ctx.fillRect(x - S * 0.22, y + S * 0.15, S * 0.44, S * 0.06);
        break;
    }
  }

  // Yields overlay: what each improved tile in a city's land makes, and which ones a citizen works.
  // Worked tiles get a filled badge with the owner's color; placed-by-hand ones a pin. The selected
  // city's land is outlined and its center shows its free food.
  drawYields(list, explored) {
    const g = this.game, ctx = this.ctx, S = this.size;
    if (S < 9) return;
    const jobs = g.jobsOn?.();
    const selCity = this.selected != null ? g.cityAt(this.selected) : null;
    const cache = new Map();
    const workedBy = (c) => {
      if (!cache.has(c.id)) cache.set(c.id, new Set(jobs ? g.jobs(c).tiles : g.cityTiles(c)));
      return cache.get(c.id);
    };
    const fs = Math.max(9, Math.round(S * 0.36));
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const i of list) {
      if (explored && !explored[i]) continue;
      const tl = g.tiles[i];
      if (tl.ownerCity == null) continue;
      const c = g.cityById(tl.ownerCity);
      if (!c) continue;
      if (!this.revealAll && c.owner !== this.viewer && c !== selCity) continue;
      const [x, y] = this.tileCenter(i);
      if (x < -S || y < -S || x > this.vw + S || y > this.vh + S) continue;
      if (selCity && c === selCity) {
        this.hexPath(x, y, S * 0.9);
        ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = 1.2; ctx.setLineDash([3, 3]); ctx.stroke(); ctx.setLineDash([]);
      }
      if (i === c.idx) {
        if (jobs && c === selCity) this.yieldBadge(x + S * 0.55, y - S * 0.55, `+${CENTER_FOOD}`, STRATEGIC.food.color, true, false, g.players[c.owner].color, fs);
        continue;
      }
      let label, color;
      if (jobs) { // every tile yields something: food first, then labor (⚒), then a good
        const o = g.tileOut(c, i), r = (n) => String(Math.round(n * 10) / 10);
        const bits = [o.food ? r(o.food) : '', o.prod ? r(o.prod) + '⚒' : '', o.good && o.n ? STRATEGIC[o.good].short + (o.n !== 1 ? r(o.n) : '') : ''].filter(Boolean);
        if (!bits.length) continue;
        label = bits.join(' ');
        color = o.good ? STRATEGIC[o.good].color : o.food ? STRATEGIC.food.color : '#d8b070';
      } else {
        const good = g.tileYield(i);
        if (!tl.imp || !good) continue;
        label = good === 'food' ? '1' : STRATEGIC[good].short;
        color = STRATEGIC[good].color;
      }
      const worked = workedBy(c).has(i);
      const pinned = jobs && g.pinnedTile(c, i);
      this.yieldBadge(x, y + S * 0.48, label, color, worked, pinned, g.players[c.owner].color, fs);
    }
    ctx.textBaseline = 'alphabetic';
  }
  yieldBadge(x, y, label, color, worked, pinned, ownerCol, fs) {
    const ctx = this.ctx;
    ctx.font = `bold ${fs}px sans-serif`;
    const w = Math.max(fs * 1.5, ctx.measureText(label).width + fs * 0.7), h = fs * 1.25;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x - w / 2, y - h / 2, w, h, h / 2); else ctx.rect(x - w / 2, y - h / 2, w, h);
    ctx.fillStyle = worked ? 'rgba(12,18,26,0.92)' : 'rgba(12,18,26,0.45)';
    ctx.fill();
    ctx.lineWidth = worked ? 2 : 1;
    ctx.strokeStyle = worked ? ownerCol : 'rgba(255,255,255,0.35)';
    ctx.stroke();
    ctx.fillStyle = worked ? color : 'rgba(220,220,220,0.55)';
    ctx.fillText(label, x, y + 0.5);
    if (worked) { // a citizen: small head above the badge
      ctx.beginPath(); ctx.arc(x - w / 2 + 1, y - h / 2 + 1, fs * 0.28, 0, Math.PI * 2);
      ctx.fillStyle = ownerCol; ctx.fill(); ctx.strokeStyle = '#111'; ctx.lineWidth = 1; ctx.stroke();
    }
    if (pinned) { // placed by hand: a white pin on the right
      const px = x + w / 2, py = y - h / 2;
      ctx.beginPath(); ctx.arc(px, py, fs * 0.26, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
      ctx.strokeStyle = '#c03030'; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.beginPath(); ctx.moveTo(px, py + fs * 0.26); ctx.lineTo(px, py + fs * 0.6); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
    }
  }

  drawCity(c, x, y, S) {
    const ctx = this.ctx, g = this.game;
    const col = g.players[c.owner].color;
    const spec = SPECIALTY[c.specialty];
    // base plate in specialty color
    ctx.fillStyle = spec.color;
    ctx.strokeStyle = '#111'; ctx.lineWidth = 1.5;
    this.hexPath(x, y, S * 0.62); ctx.fill(); ctx.stroke();
    // buildings: houses count by level
    const n = Math.min(5, 1 + Math.floor(c.level / 2));
    const pos = [[0, -0.1], [-0.25, 0.1], [0.25, 0.1], [-0.12, 0.3], [0.14, 0.3]];
    for (let k = 0; k < n; k++) {
      const [dx, dy] = pos[k];
      const hx = x + dx * S, hy = y + dy * S, w = S * 0.22;
      ctx.fillStyle = col;
      ctx.fillRect(hx - w / 2, hy - w * 0.4, w, w * 0.7);
      ctx.fillStyle = g.players[c.owner].color2 || '#5a3a2a';
      ctx.beginPath(); ctx.moveTo(hx - w * 0.6, hy - w * 0.4); ctx.lineTo(hx, hy - w); ctx.lineTo(hx + w * 0.6, hy - w * 0.4); ctx.fill();
      ctx.strokeStyle = '#111'; ctx.lineWidth = 0.8; ctx.strokeRect(hx - w / 2, hy - w * 0.4, w, w * 0.7);
    }
    if (c.buildings.includes('walls')) {
      ctx.strokeStyle = '#ddd'; ctx.lineWidth = Math.max(1.5, S * 0.07);
      this.hexPath(x, y, S * 0.7); ctx.stroke();
    }
    if (c.capital) {
      ctx.fillStyle = '#ffd700';
      const sx = x, sy = y - S * 0.62;
      ctx.beginPath();
      for (let k = 0; k < 5; k++) {
        const a = -Math.PI / 2 + k * Math.PI * 2 / 5, a2 = a + Math.PI / 5;
        ctx.lineTo(sx + Math.cos(a) * S * 0.16, sy + Math.sin(a) * S * 0.16);
        ctx.lineTo(sx + Math.cos(a2) * S * 0.07, sy + Math.sin(a2) * S * 0.07);
      }
      ctx.fill();
    }
    // label
    if (S >= 14) {
      const fs = Math.max(10, Math.min(15, S * 0.42));
      ctx.font = `bold ${fs}px sans-serif`;
      ctx.textAlign = 'center';
      const cutOff = c.owner === this.viewer && !g.isConnected(c);
      const label = `${c.level} ${c.name}${cutOff ? ' ⚠' : ''}`;
      const tw = ctx.measureText(label).width + 10;
      const ly = y + S * 0.95;
      ctx.fillStyle = 'rgba(10,10,15,0.78)';
      ctx.fillRect(x - tw / 2, ly - fs * 0.85, tw, fs * 1.25);
      ctx.fillStyle = col;
      ctx.fillRect(x - tw / 2, ly - fs * 0.85, 4, fs * 1.25);
      ctx.fillStyle = g.players[c.owner].color2 || col;
      ctx.fillRect(x - tw / 2 + 4, ly - fs * 0.85, 2, fs * 1.25);
      ctx.fillStyle = '#fff';
      ctx.fillText(label, x, ly + fs * 0.1);
      // unrest marker
      if (c.owner === this.viewer || this.revealAll) {
        const un = g.unrest(c).net;
        if (un > 0 || (c.unrest || 0) >= 6 || c.subsidy) {
          const mx = x + tw / 2 + 7, my = ly - fs * 0.25;
          ctx.fillStyle = (c.unrest || 0) >= 6 ? '#ff4030' : un > 0 ? '#ffa030' : '#70b0e0';
          ctx.beginPath(); ctx.arc(mx, my, 7, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = '#111'; ctx.font = 'bold 11px sans-serif'; ctx.fillText(un > 0 || (c.unrest || 0) >= 6 ? '!' : '$', mx, my + 4);
          ctx.font = `bold ${fs}px sans-serif`;
        }
      }
      // pop pips
      const { need, filled } = g.growthPips(c);
      const pw = Math.min(6, (tw - 8) / need);
      for (let k = 0; k < need; k++) {
        ctx.fillStyle = k < filled ? '#7ddc6a' : 'rgba(255,255,255,0.25)';
        ctx.fillRect(x - (need * pw) / 2 + k * pw + 0.5, ly + fs * 0.45, pw - 1, 3);
      }
    }
  }

  drawUnit(u, x, y, S) {
    const ctx = this.ctx, g = this.game;
    const col = g.players[u.owner].color;
    const U = UNITS[u.type];
    const embarked = g.embarked(u);
    const rad = S * 0.36;
    const cy = y - S * 0.05;
    if (embarked || U.traits?.includes('naval')) {
      ctx.fillStyle = '#6a4a2a';
      ctx.beginPath(); ctx.moveTo(x - rad * 1.3, cy + rad * 0.3); ctx.lineTo(x + rad * 1.3, cy + rad * 0.3); ctx.lineTo(x + rad * 0.9, cy + rad * 0.9); ctx.lineTo(x - rad * 0.9, cy + rad * 0.9); ctx.closePath(); ctx.fill();
    }
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath(); ctx.ellipse(x, y + rad * 0.85, rad * 0.9, rad * 0.3, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = col;
    ctx.strokeStyle = g.players[u.owner].color2 || '#111';
    ctx.lineWidth = Math.max(2, rad * 0.22);
    ctx.beginPath();
    if (U.traits?.includes('mounted')) {
      ctx.moveTo(x, cy - rad); ctx.lineTo(x + rad, cy); ctx.lineTo(x, cy + rad); ctx.lineTo(x - rad, cy); ctx.closePath();
    } else if (U.rng > 1) {
      ctx.moveTo(x, cy - rad); ctx.lineTo(x + rad * 0.95, cy + rad * 0.75); ctx.lineTo(x - rad * 0.95, cy + rad * 0.75); ctx.closePath();
    } else if (u.type === 'settler') {
      ctx.rect(x - rad * 0.8, cy - rad * 0.8, rad * 1.6, rad * 1.6);
    } else {
      ctx.arc(x, cy, rad, 0, Math.PI * 2);
    }
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = `bold ${Math.max(9, rad * 1.05)}px sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineWidth = 2.5; ctx.strokeStyle = 'rgba(0,0,0,0.7)';
    const gl = U.glyph;
    ctx.strokeText(gl, x, cy + (U.rng > 1 ? rad * 0.2 : 0));
    ctx.fillText(gl, x, cy + (U.rng > 1 ? rad * 0.2 : 0));
    ctx.textBaseline = 'alphabetic';
    if (u.vet) {
      ctx.fillStyle = '#ffd700'; ctx.strokeStyle = '#111'; ctx.lineWidth = 1;
      const sx = x + rad * 0.95, sy = cy - rad * 0.85, r1 = Math.max(3, rad * 0.32);
      ctx.beginPath();
      for (let k = 0; k < 5; k++) { const a = -Math.PI / 2 + k * Math.PI * 0.4, a2 = a + Math.PI * 0.2; ctx.lineTo(sx + Math.cos(a) * r1, sy + Math.sin(a) * r1); ctx.lineTo(sx + Math.cos(a2) * r1 * 0.45, sy + Math.sin(a2) * r1 * 0.45); }
      ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    // hp bar
    const mh = g.maxHp(u);
    if (u.hp < mh) {
      const bw = rad * 1.8;
      ctx.fillStyle = '#300'; ctx.fillRect(x - bw / 2, cy - rad - 6, bw, 4);
      ctx.fillStyle = u.hp / mh > 0.5 ? '#6f6' : u.hp / mh > 0.25 ? '#fc4' : '#f44';
      ctx.fillRect(x - bw / 2, cy - rad - 6, bw * u.hp / mh, 4);
    }
    // exhausted indicator
    if (u.owner === g.current && g.players[u.owner].human && u.mvLeft <= 0 && (u.attacked || g.attackTargets(u).length === 0)) {
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.beginPath(); ctx.arc(x, cy, rad, 0, Math.PI * 2); ctx.fill();
    }
  }

  drawMinimap(mc) {
    const g = this.game, ctx = mc.getContext('2d');
    const w = mc.width, h = mc.height;
    const sx = w / (g.W + 0.5), sy = h / g.H;
    ctx.fillStyle = '#0b1622'; ctx.fillRect(0, 0, w, h);
    const pl = g.players[this.viewer];
    for (let i = 0; i < g.tiles.length; i++) {
      if (!this.revealAll && !pl.explored[i]) continue;
      const [c, r] = g.cr(i);
      const tl = g.tiles[i];
      ctx.fillStyle = tl.owner >= 0 ? g.players[tl.owner].color : (this.mapMode === 'terrain' || TERRAIN[tl.t].water ? TERRAIN[tl.t].color : '#3a3f45');
      if (tl.owner >= 0 && tl.city < 0) ctx.globalAlpha = 0.7;
      ctx.fillRect((c + 0.5 * (r & 1)) * sx, r * sy, sx + 0.5, sy + 0.5);
      ctx.globalAlpha = 1;
      if (tl.city >= 0) { ctx.fillStyle = '#fff'; ctx.fillRect((c + 0.5 * (r & 1)) * sx - 1, r * sy - 1, sx + 2, sy + 2); }
    }
    // viewport
    const [ww, wh] = this.worldSize();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1;
    const rx = this.camX / ww * w, ry = this.camY / wh * h, rw = this.vw / ww * w, rh = this.vh / wh * h;
    ctx.strokeRect(rx, ry, rw, rh);
    if (g.wrap && rx + rw > w) ctx.strokeRect(rx - w, ry, rw, rh); // the view runs over the seam
  }
}
