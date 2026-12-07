(() => {
'use strict';

const $ = s => document.querySelector(s);
const W = 64, H = 64;

// ---------------------------------------------------------------- texture
const img = new ImageData(W, H);
const pix = img.data;
const texCanvas = document.createElement('canvas');
texCanvas.width = W; texCanvas.height = H;
const tctx = texCanvas.getContext('2d', { willReadFrequently: true });

const state = {
  tool: 'pencil', size: 1, variation: 0, mirror: false,
  layer: 0, slim: false, showOverlay: true, grid: true, walk: false,
  color: [47, 158, 143], hsv: [0, 0, 0],
  partVisible: [true, true, true, true, true, true],
};
let dirtyTex = true, dirty3d = true, dirty2d = true;
const touch = () => { dirtyTex = true; };

// ---------------------------------------------------------------- model
// Player faces +Z; the player's right side is -X. Units are skin pixels.
const PART_MIRROR = [0, 1, 3, 2, 5, 4];
const FACE_MIRROR = [2, 1, 0, 3, 4, 5];
let parts = [], boxes = [];
const lookup = new Int32Array(W * H); // texel -> box*6+face, or -1

// Six faces of a box: geometry from min/max, texture rects from the skin layout.
function cubeFaces([x0, y0, z0], [x1, y1, z1], r) {
  const X = x1 - x0, Y = y1 - y0, Z = z1 - z0;
  return [
    { name: 'Right', rect: r[0], O: [x0, y1, z0], U: [0, 0, Z], V: [0, -Y, 0], n: [-1, 0, 0] },
    { name: 'Front', rect: r[1], O: [x0, y1, z1], U: [X, 0, 0], V: [0, -Y, 0], n: [0, 0, 1] },
    { name: 'Left', rect: r[2], O: [x1, y1, z1], U: [0, 0, -Z], V: [0, -Y, 0], n: [1, 0, 0] },
    { name: 'Back', rect: r[3], O: [x1, y1, z0], U: [-X, 0, 0], V: [0, -Y, 0], n: [0, 0, -1] },
    { name: 'Top', rect: r[4], O: [x0, y1, z0], U: [X, 0, 0], V: [0, 0, Z], n: [0, 1, 0] },
    { name: 'Bottom', rect: r[5], O: [x0, y0, z0], U: [X, 0, 0], V: [0, 0, Z], n: [0, -1, 0] },
  ];
}
function makeFaces(p, u, v, g) {
  const [w, h, d] = p.size;
  const min = p.min.map(c => c - g), max = p.min.map((c, k) => c + p.size[k] + g);
  const faces = cubeFaces(min, max, [
    [u, v + d, d, h], [u + d, v + d, w, h], [u + d + w, v + d, d, h],
    [u + 2 * d + w, v + d, w, h], [u + d, v, w, d], [u + d + w, v, w, d]]);
  return { min, max, faces };
}

function buildModel() {
  const a = state.slim ? 3 : 4;
  parts = [
    { name: 'Head', short: 'HEAD', uv: [0, 0], ouv: [32, 0], size: [8, 8, 8], min: [-4, 24, -4], inflate: .5, pivot: [0, 24, 0] },
    { name: 'Body', short: 'BODY', uv: [16, 16], ouv: [16, 32], size: [8, 12, 4], min: [-4, 12, -2], inflate: .25, pivot: [0, 24, 0] },
    { name: 'Right Arm', short: 'R ARM', uv: [40, 16], ouv: [40, 32], size: [a, 12, 4], min: [-4 - a, 12, -2], inflate: .25, pivot: [-6, 22, 0] },
    { name: 'Left Arm', short: 'L ARM', uv: [32, 48], ouv: [48, 48], size: [a, 12, 4], min: [4, 12, -2], inflate: .25, pivot: [6, 22, 0] },
    { name: 'Right Leg', short: 'R LEG', uv: [0, 16], ouv: [0, 32], size: [4, 12, 4], min: [-4, 0, -2], inflate: .25, pivot: [-2, 12, 0] },
    { name: 'Left Leg', short: 'L LEG', uv: [16, 48], ouv: [0, 48], size: [4, 12, 4], min: [0, 0, -2], inflate: .25, pivot: [2, 12, 0] },
  ];
  boxes = [];
  lookup.fill(-1);
  parts.forEach((p, pi) => {
    for (let layer = 0; layer < 2; layer++) {
      const [u, v] = layer ? p.ouv : p.uv;
      const m = makeFaces(p, u, v, layer ? p.inflate : 0);
      const bi = boxes.length;
      m.faces.forEach((f, fi) => {
        const [rx, ry, rw, rh] = f.rect;
        for (let y = ry; y < ry + rh; y++) for (let x = rx; x < rx + rw; x++) lookup[y * W + x] = bi * 6 + fi;
      });
      boxes.push({ part: pi, layer, min: m.min, max: m.max, faces: m.faces, uv: [u, v], dims: p.size });
    }
  });
  buildGeometry();
  buildGear();
  paintGear();
  buildMask();
  dirty3d = dirty2d = true;
}

function faceAt(x, y) {
  const id = lookup[y * W + x];
  if (id < 0) return null;
  const box = boxes[(id / 6) | 0];
  return { id, box, fi: id % 6, face: box.faces[id % 6] };
}

function mirrorTexel(x, y) {
  const hit = faceAt(x, y);
  if (!hit) return null;
  const [rx, ry, rw] = hit.face.rect;
  const mb = boxes[PART_MIRROR[hit.box.part] * 2 + hit.box.layer];
  const [mx, my] = mb.faces[FACE_MIRROR[hit.fi]].rect;
  return [mx + (rw - 1 - (x - rx)), my + (y - ry)];
}

// ---------------------------------------------------------------- color
const hexToRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const rgbToHex = c => '#' + c.map(v => v.toString(16).padStart(2, '0')).join('');
function hsvToRgb(h, s, v) {
  const f = n => { const k = (n + h / 60) % 6; return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1)))); };
  return [f(5), f(3), f(1)];
}
function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), d = mx - Math.min(r, g, b);
  let h = 0;
  if (d) {
    if (mx === r) h = ((g - b) / d + 6) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
    h *= 60;
  }
  return [h, mx ? d / mx : 0, mx];
}

// ---------------------------------------------------------------- editing
const undoStack = [], redoStack = [];
function pushUndo() {
  undoStack.push(pix.slice());
  if (undoStack.length > 200) undoStack.shift();
  redoStack.length = 0;
  updateHistoryButtons();
}
function stepHistory(from, to) {
  if (!from.length) return;
  to.push(pix.slice());
  pix.set(from.pop());
  touch(); scheduleSave(); updateHistoryButtons();
}
function updateHistoryButtons() {
  $('#btnUndo').disabled = !undoStack.length;
  $('#btnRedo').disabled = !redoStack.length;
}

function varied(c) {
  if (!state.variation) return c;
  const k = 1 + (Math.random() * 2 - 1) * state.variation / 100;
  return c.map(v => Math.max(0, Math.min(255, Math.round(v * k))));
}
function setPx(idx, c, a = 255) {
  const o = idx * 4;
  pix[o] = c[0]; pix[o + 1] = c[1]; pix[o + 2] = c[2]; pix[o + 3] = a;
}

// Texels covered by the brush centred on (x,y), clipped to the face it is on.
function brushTexels(x, y, size) {
  const hit = faceAt(x, y);
  const [bx, by, bw, bh] = hit ? hit.face.rect : [0, 0, W, H];
  const off = (size - 1) >> 1;
  const out = new Set();
  for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) {
    const px = x - off + dx, py = y - off + dy;
    if (px < bx || py < by || px >= bx + bw || py >= by + bh) continue;
    if (!hit && lookup[py * W + px] >= 0) continue;
    out.add(py * W + px);
    if (state.mirror) { const m = mirrorTexel(px, py); if (m) out.add(m[1] * W + m[0]); }
  }
  return out;
}

let stroke = null; // { tool, seen:Set, last:[x,y] }
function effectiveTool(e) { return e.altKey ? 'picker' : state.tool; }

function strokeStart(x, y, e) {
  const tool = effectiveTool(e);
  if (tool === 'pose') return;
  stroke = { tool, seen: new Set(), last: [x, y] };
  if (tool === 'picker') return pickColor(x, y);
  pushUndo();
  if (tool === 'fill') {
    floodFill(x, y, e.shiftKey);
    if (state.mirror) { const m = mirrorTexel(x, y); if (m) floodFill(m[0], m[1], e.shiftKey); }
    return;
  }
  dab(x, y);
}
function strokeMove(x, y) {
  if (!stroke || stroke.tool === 'fill') return;
  if (stroke.tool === 'picker') return pickColor(x, y);
  let [lx, ly] = stroke.last;
  if (lx === x && ly === y) return;
  if (lookup[ly * W + lx] === lookup[y * W + x]) {
    // same face: connect with a line so fast strokes have no gaps
    const dx = Math.abs(x - lx), dy = -Math.abs(y - ly), sx = lx < x ? 1 : -1, sy = ly < y ? 1 : -1;
    let err = dx + dy;
    while (lx !== x || ly !== y) {
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; lx += sx; }
      if (e2 <= dx) { err += dx; ly += sy; }
      dab(lx, ly);
    }
  } else dab(x, y);
  stroke.last = [x, y];
}
function strokeEnd() {
  if (!stroke) return;
  if (stroke.tool === 'pencil' || stroke.tool === 'fill') addRecent(rgbToHex(state.color));
  if (stroke.tool !== 'picker') scheduleSave();
  stroke = null;
}

function dab(x, y) {
  const t = stroke.tool;
  for (const idx of brushTexels(x, y, state.size)) {
    if (stroke.seen.has(idx)) continue;
    stroke.seen.add(idx);
    const o = idx * 4;
    if (t === 'pencil') setPx(idx, varied(state.color));
    else if (t === 'eraser') setPx(idx, [0, 0, 0], 0);
    else if (pix[o + 3]) {
      for (let k = 0; k < 3; k++) pix[o + k] = t === 'lighten' ? pix[o + k] + (255 - pix[o + k]) * .12 : pix[o + k] * .88;
    }
  }
  touch();
}

function floodFill(x, y, wholeFace) {
  const hit = faceAt(x, y);
  if (!hit) return;
  const [bx, by, bw, bh] = hit.face.rect;
  const o = (y * W + x) * 4;
  const target = [pix[o], pix[o + 1], pix[o + 2], pix[o + 3]];
  const same = i => wholeFace || (pix[i * 4] === target[0] && pix[i * 4 + 1] === target[1] && pix[i * 4 + 2] === target[2] && pix[i * 4 + 3] === target[3]);
  const seen = new Set([y * W + x]), queue = [[x, y]];
  while (queue.length) {
    const [cx, cy] = queue.pop();
    for (const [nx, ny] of [[cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]]) {
      const ni = ny * W + nx;
      if (nx < bx || ny < by || nx >= bx + bw || ny >= by + bh || seen.has(ni) || !same(ni)) continue;
      seen.add(ni); queue.push([nx, ny]);
    }
  }
  for (const i of seen) setPx(i, varied(state.color));
  touch();
}

function pickColor(x, y) {
  const o = (y * W + x) * 4;
  if (pix[o + 3]) setColor([pix[o], pix[o + 1], pix[o + 2]]);
}

// ---------------------------------------------------------------- hover
const hl = new Uint8Array(W * H);
let hover = null;
function setHover(x, y, e) {
  const key = x == null ? null : y * W + x;
  if (key === hover) return;
  hover = key;
  hl.fill(0);
  if (key != null) {
    const t = e ? effectiveTool(e) : state.tool;
    const size = (t === 'fill' || t === 'picker') ? 1 : state.size;
    for (const i of brushTexels(x, y, size)) hl[i] = 255;
    const hit = faceAt(x, y);
    $('#status').textContent = hit
      ? `${parts[hit.box.part].name}${hit.box.layer ? ' overlay' : ''} · ${hit.face.name} · ${x - hit.face.rect[0]}, ${y - hit.face.rect[1]}`
      : `Unused area · ${x}, ${y}`;
  }
  hlDirty = true; dirty3d = dirty2d = true;
}
let hlDirty = true;

// ---------------------------------------------------------------- WebGL
const glc = $('#gl');
const gl = glc.getContext('webgl', { alpha: false, antialias: true });
const hasDeriv = gl && gl.getExtension('OES_standard_derivatives');
let prog, vbo, gearVbo, texGL, hlGL, gearGL, uni = {};

const VS = `
attribute vec3 aPos; attribute vec2 aUV; attribute vec3 aN; attribute vec4 aRect;
uniform mat4 uVP, uM; uniform vec3 uLight;
varying vec2 vUV; varying float vL; varying vec4 vRect;
void main(){
  vUV = aUV; vRect = aRect;
  vL = 0.72 + 0.28 * max(dot(normalize(mat3(uM) * aN), uLight), 0.0);
  gl_Position = uVP * uM * vec4(aPos, 1.0);
}`;
const FS = `
${hasDeriv ? '#extension GL_OES_standard_derivatives : enable' : ''}
precision mediump float;
uniform sampler2D uTex, uHL; uniform float uGrid, uGear;
varying vec2 vUV; varying float vL; varying vec4 vRect;
void main(){
  vec2 uv = clamp(vUV, vRect.xy, vRect.zw); // MSAA can extrapolate past the face edge
  vec4 c = texture2D(uTex, uv);
  float h = texture2D(uHL, uv).a * (1.0 - uGear);
  if (c.a < 0.5 && h < 0.5) discard;
  vec3 col = c.a < 0.5 ? vec3(0.5) : c.rgb * vL;
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  vec3 contrast = lum > 0.55 ? vec3(0.0) : vec3(1.0);
  vec2 t = uv * 64.0;
  vec2 f = abs(fract(t) - 0.5);
  ${hasDeriv ? 'vec2 fw = fwidth(t) * 0.75;' : 'vec2 fw = vec2(0.04);'}
  float line = max(step(0.5 - fw.x, f.x), step(0.5 - fw.y, f.y));
  col = mix(col, contrast, 0.16 * line * uGrid * (1.0 - uGear));
  col = mix(col, contrast, 0.4 * h);
  gl_FragColor = vec4(col, 1.0);
}`;

function initGL() {
  const sh = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
  gl.bindAttribLocation(prog, 0, 'aPos');
  gl.bindAttribLocation(prog, 1, 'aUV');
  gl.bindAttribLocation(prog, 2, 'aN');
  gl.bindAttribLocation(prog, 3, 'aRect');
  gl.linkProgram(prog);
  gl.useProgram(prog);
  for (const n of ['uVP', 'uM', 'uLight', 'uTex', 'uHL', 'uGrid', 'uGear']) uni[n] = gl.getUniformLocation(prog, n);
  vbo = gl.createBuffer(); gearVbo = gl.createBuffer();
  for (let i = 0; i < 4; i++) gl.enableVertexAttribArray(i);
  const mkTex = unit => {
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]])
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  };
  texGL = mkTex(0); hlGL = mkTex(1); gearGL = mkTex(2);
  gl.uniform1i(uni.uTex, 0); gl.uniform1i(uni.uHL, 1);
  gl.enable(gl.DEPTH_TEST);
  gl.clearColor(0.396, 0.333, 0.380, 1);
}

function pushFace(data, f, ox, ts) {
  const [rx, ry, rw, rh] = f.rect;
  for (const [s, t] of [[0, 0], [0, 1], [1, 1], [0, 0], [1, 1], [1, 0]]) data.push(
    f.O[0] + s * f.U[0] + t * f.V[0], f.O[1] + s * f.U[1] + t * f.V[1], f.O[2] + s * f.U[2] + t * f.V[2],
    (ox + rx + s * rw) / ts, (ry + t * rh) / ts,
    f.n[0], f.n[1], f.n[2],
    (ox + rx + .01) / ts, (ry + .01) / ts, (ox + rx + rw - .01) / ts, (ry + rh - .01) / ts);
}
function bindBuf(buf) {
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 48, 0);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 48, 12);
  gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 48, 20);
  gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 48, 32);
}
function buildGeometry() {
  if (!gl) return;
  const data = [];
  for (const b of boxes) for (const f of b.faces) pushFace(data, f, 0, W);
  bindBuf(vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
}

// ---------------------------------------------------------------- gear (armor + held items)
// Preview only: drawn from its own 128x128 texture. Armor reuses the skin layout
// (left half: helmet/chestplate/boots, right half: leggings); item sprites sit below.
const GW = 128;
const gearImg = new ImageData(GW, GW);
const gear = {
  material: 'iron', helmet: false, chest: false, legs: false, boots: false, right: 'none', left: 'none',
  armorPx: [null, null],              // 64x32 RGBA per armor layer when loaded from a game file
  heldPx: { right: null, left: null }, // 16x16 RGBA per hand when loaded from a game file
};
let gearMeshes = [], gearDirty = true;
const MATERIALS = { leather: '#9c6238', iron: '#d5d9de', gold: '#f3d443', diamond: '#52e3d4', obsidian: '#4a4458' };
const ARMOR = [ // piece, part, inflate, texture x offset
  ['helmet', 0, 1, 0], ['chest', 1, 1.02, 0], ['chest', 2, 1, 0], ['chest', 3, 1, 0],
  ['legs', 1, .5, 64], ['legs', 4, .5, 64], ['legs', 5, .52, 64], ['boots', 4, 1, 0], ['boots', 5, 1.02, 0],
];
// Armor always uses 4px arms, like the game does.
function armorPart(pi) {
  const p = parts[pi];
  return pi === 2 || pi === 3 ? { ...p, size: [4, 12, 4], min: [pi === 2 ? -8 : 4, 12, -2] } : p;
}
const armorRect = (pi, fi) => makeFaces(armorPart(pi), ...parts[pi].uv, 0).faces[fi].rect;

// 16x16 RGBA for the item in a hand: the loaded game texture, or a built-in placeholder sprite
function heldPixels(hand) {
  if (gear.heldPx[hand]) return gear.heldPx[hand];
  const it = ITEMS[gear[hand]];
  if (!it) return null;
  const mat = hexToRgb(MATERIALS[gear.material] || MATERIALS.iron);
  const cols = { '#': [27, 27, 34], m: mat, n: mat.map(v => v * .72), h: [122, 82, 48], y: [255, 213, 74], o: [255, 138, 31] };
  const px = new Uint8ClampedArray(16 * 16 * 4);
  it.rows.forEach((row, j) => [...row].forEach((ch, i) => { if (ch !== '.') px.set([...cols[ch], 255], (j * 16 + i) * 4); }));
  return px;
}

// 16x16 sprites: # outline, m/n material light/dark, h handle, y/o flame; grip = hand position
const ITEMS = {
  sword: { grip: [2, 13], rows: [
    '.............###', '............#mm#', '...........#mnm#', '..........#mnm#.', '.........#mnm#..', '........#mnm#...',
    '.......#mnm#....', '..##..#mnm#.....', '..#n##mnm#......', '...#nnnm#.......', '....#nn#........', '...#h#nn#.......',
    '..#h#.#n#.......', '.#h#...##.......', '#h#.............', '##..............'] },
  pickaxe: { grip: [2, 13], rows: [
    '....########....', '...#mmmmmmmm#...', '....####hmmmm#..', '.......#hh#mmm#.', '......#hh#.#mm#.', '.....#hh#..#mm#.',
    '....#hh#....#mm#', '...#hh#.....#mm#', '..#hh#......#mm#', '.#hh#........#m#', '#hh#.........#m#', '#h#...........#.',
    '##..............', '................', '................', '................'] },
  axe: { grip: [2, 13], rows: [
    '................', '.........###....', '........#mmm#...', '.......#mmmmm#..', '......#hmmmmn#..', '.....#hh#mmnn#..',
    '....#hh#.#nn#...', '...#hh#...##....', '..#hh#..........', '.#hh#...........', '#hh#............', '#h#.............',
    '##..............', '................', '................', '................'] },
  torch: { grip: [2, 13], rows: [
    '................', '................', '...........yy...', '..........yooy..', '..........yooy..', '.........#hyy...',
    '........#hh#....', '.......#hh#.....', '......#hh#......', '.....#hh#.......', '....#hh#........', '...#hh#.........',
    '..#hh#..........', '.#hh#...........', '#hh#............', '###.............'] },
};

function buildGear() {
  if (!gl) return;
  const data = [];
  gearMeshes = [];
  const add = (key, part, fn) => {
    const start = data.length / 12;
    fn();
    gearMeshes.push({ key, part, start, count: data.length / 12 - start });
  };
  for (const [piece, pi, g, ox] of ARMOR)
    add(piece, pi, () => { for (const f of makeFaces(armorPart(pi), ...parts[pi].uv, g).faces) pushFace(data, f, ox, GW); });
  [['right', 2, 0], ['left', 3, 16]].forEach(([hand, pi, ox]) => {
    const px = heldPixels(hand);
    if (!px) return;
    const grip = (ITEMS[gear[hand]] || { grip: [2, 13] }).grip, p = parts[pi], cx = p.min[0] + p.size[0] / 2, sc = .9;
    add(hand, pi, () => {
      for (let j = 0; j < 16; j++) for (let i = 0; i < 16; i++) {
        if (px[(j * 16 + i) * 4 + 3] < 128) continue;
        const z = 1 + (i - grip[0] - .5) * sc, y = 13 + (grip[1] - j - .5) * sc, r = [ox + i, 64 + j, 1, 1];
        for (const f of cubeFaces([cx - .5, y, z], [cx + .5, y + sc, z + sc], [r, r, r, r, r, r])) pushFace(data, f, 0, GW);
      }
    });
  });
  bindBuf(gearVbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
  bindBuf(vbo);
  dirty3d = true;
}

function paintGear() {
  const g = gearImg.data;
  g.fill(0);
  const mat = hexToRgb(MATERIALS[gear.material] || MATERIALS.iron);
  const put = (x, y, c, k) => g.set([...c.map(v => Math.max(0, Math.min(255, Math.round(v * k)))), 255], (y * GW + x) * 4);
  const armor = (pi, ox, fis, test) => {
    for (const fi of fis) {
      const [rx, ry, rw, rh] = armorRect(pi, fi);
      for (let j = 0; j < rh; j++) for (let i = 0; i < rw; i++) {
        if (!test(i, j, fi)) continue;
        const k = (i === 0 || i === rw - 1 ? .86 : 1) * (j === 0 || !test(i, j - 1, fi) ? 1.12 : 1) *
          (j === rh - 1 || !test(i, j + 1, fi) ? .78 : 1) * (.97 + Math.random() * .06);
        put(ox + rx + i, ry + j, mat, k);
      }
    }
  };
  // Game armor textures are 64x32 with right limbs only; left limbs are the mirror image.
  gear.armorPx.forEach((src, L) => {
    if (!src) return;
    const ox = L * 64;
    for (let y = 0; y < 32; y++) g.set(src.subarray(y * 256, y * 256 + 256), (y * GW + ox) * 4);
    for (const pi of [3, 5]) for (let fi = 0; fi < 6; fi++) {
      const [lx, ly, lw, lh] = armorRect(pi, fi), [rx, ry] = armorRect(PART_MIRROR[pi], FACE_MIRROR[fi]);
      for (let j = 0; j < lh; j++) for (let i = 0; i < lw; i++) {
        const o = ((ry + j) * GW + ox + rx + lw - 1 - i) * 4;
        g.copyWithin(((ly + j) * GW + ox + lx + i) * 4, o, o + 4);
      }
    }
  });
  const builtin = !gear.material.startsWith('mc:'); // placeholder art until game textures are loaded
  if (builtin) {
    armor(0, 0, [0, 1, 2, 3, 4], (i, j, fi) => fi === 4 || (j < 7 && !(fi === 1 && j >= 3 && i >= 1 && i <= 6)));
    armor(1, 0, [0, 1, 2, 3, 4], (i, j, fi) => fi === 4 || j < 10);
    for (const p of [2, 3]) armor(p, 0, [0, 1, 2, 3, 4], (i, j, fi) => fi === 4 || j < 5);
    for (const p of [4, 5]) armor(p, 0, [0, 1, 2, 3, 5], (i, j, fi) => fi === 5 || j >= 8);
  }
  if (builtin) {
    armor(1, 64, [0, 1, 2, 3], (i, j) => j >= 8);
    for (const p of [4, 5]) armor(p, 64, [0, 1, 2, 3], (i, j) => j < 9);
  }
  [['right', 0], ['left', 16]].forEach(([hand, ox]) => {
    const px = heldPixels(hand);
    if (px) for (let y = 0; y < 16; y++) g.set(px.subarray(y * 64, y * 64 + 64), ((64 + y) * GW + ox) * 4);
  });
  gearDirty = true; dirty3d = true;
}

// camera
const cam = { yaw: 0.5, pitch: 0.25, dist: 62, target: [0, 16, 0], fov: 40 * Math.PI / 180 };
const pose = Array.from({ length: 6 }, () => [0, 0, 0]); // per-part XYZ rotation about its pivot
const walkOff = [0, 0, 0, 0, 0, 0];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; };

function camBasis() {
  const cp = Math.cos(cam.pitch);
  const eye = [cam.target[0] + cam.dist * Math.sin(cam.yaw) * cp, cam.target[1] + cam.dist * Math.sin(cam.pitch), cam.target[2] + cam.dist * Math.cos(cam.yaw) * cp];
  const f = norm(sub(cam.target, eye));
  const r = norm(cross(f, [0, 1, 0]));
  const u = cross(r, f);
  return { eye, f, r, u };
}
function mul(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++)
    o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
}
function partRot(pi) { // row-major 3x3, R = Rz * Ry * Rx
  const [x, y, z] = pose[pi];
  const cx = Math.cos(x + walkOff[pi]), sx = Math.sin(x + walkOff[pi]), cy = Math.cos(y), sy = Math.sin(y), cz = Math.cos(z), sz = Math.sin(z);
  return [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
    sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
    -sy, cy * sx, cy * cx];
}
function partMatrix(pi) {
  const R = partRot(pi), p = parts[pi].pivot;
  return new Float32Array([R[0], R[3], R[6], 0, R[1], R[4], R[7], 0, R[2], R[5], R[8], 0,
    p[0] - (R[0] * p[0] + R[1] * p[1] + R[2] * p[2]),
    p[1] - (R[3] * p[0] + R[4] * p[1] + R[5] * p[2]),
    p[2] - (R[6] * p[0] + R[7] * p[1] + R[8] * p[2]), 1]);
}

function render3d() {
  const w = glc.clientWidth, h = glc.clientHeight, dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (glc.width !== Math.round(w * dpr) || glc.height !== Math.round(h * dpr)) { glc.width = Math.round(w * dpr); glc.height = Math.round(h * dpr); }
  gl.viewport(0, 0, glc.width, glc.height);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  const { eye, f, r, u } = camBasis();
  const view = new Float32Array([r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, -dot(r, eye), -dot(u, eye), dot(f, eye), 1]);
  const n = 1, fa = 400, t = 1 / Math.tan(cam.fov / 2);
  const proj = new Float32Array([t / (w / h), 0, 0, 0, 0, t, 0, 0, 0, 0, (fa + n) / (n - fa), -1, 0, 0, 2 * fa * n / (n - fa), 0]);
  gl.uniformMatrix4fv(uni.uVP, false, mul(proj, view));
  gl.uniform3fv(uni.uLight, norm([u[0] * .5 + r[0] * .3 - f[0], u[1] * .5 + r[1] * .3 - f[1], u[2] * .5 + r[2] * .3 - f[2]]));
  gl.uniform1f(uni.uGrid, state.grid ? 1 : 0);
  boxes.forEach((b, i) => {
    if (!state.partVisible[b.part] || (b.layer && !state.showOverlay)) return;
    gl.uniformMatrix4fv(uni.uM, false, partMatrix(b.part));
    gl.drawArrays(gl.TRIANGLES, i * 36, 36);
  });
  const shown = gearMeshes.filter(m => m.count && state.partVisible[m.part] && (m.key === 'right' || m.key === 'left' || gear[m.key]));
  if (shown.length) {
    bindBuf(gearVbo);
    gl.uniform1i(uni.uTex, 2); gl.uniform1f(uni.uGear, 1);
    for (const m of shown) {
      gl.uniformMatrix4fv(uni.uM, false, partMatrix(m.part));
      gl.drawArrays(gl.TRIANGLES, m.start, m.count);
    }
    bindBuf(vbo);
    gl.uniform1i(uni.uTex, 0); gl.uniform1f(uni.uGear, 0);
  }
}

// Ray pick against the boxes of the active layer -> texel [x, y] or null
function pick(clientX, clientY, baseOnly) {
  const rc = glc.getBoundingClientRect();
  const nx = (clientX - rc.left) / rc.width * 2 - 1, ny = 1 - (clientY - rc.top) / rc.height * 2;
  const { eye, f, r, u } = camBasis();
  const th = Math.tan(cam.fov / 2), asp = rc.width / rc.height;
  const rd = [0, 1, 2].map(k => f[k] + r[k] * nx * th * asp + u[k] * ny * th);
  let best = null;
  for (const b of boxes) {
    if (b.layer !== (baseOnly ? 0 : state.layer) || !state.partVisible[b.part]) continue;
    // bring the ray into the part's unposed space (inverse rotation = transpose)
    const R = partRot(b.part), p = parts[b.part].pivot, q = sub(eye, p);
    const o = [0, 1, 2].map(k => R[k] * q[0] + R[3 + k] * q[1] + R[6 + k] * q[2] + p[k]);
    const d = [0, 1, 2].map(k => R[k] * rd[0] + R[3 + k] * rd[1] + R[6 + k] * rd[2]);
    let tmin = -Infinity, tmax = Infinity, axis = -1, side = 0, miss = false;
    for (let k = 0; k < 3 && !miss; k++) {
      if (Math.abs(d[k]) < 1e-9) { miss = o[k] < b.min[k] || o[k] > b.max[k]; continue; }
      let t1 = (b.min[k] - o[k]) / d[k], t2 = (b.max[k] - o[k]) / d[k], sd = -1;
      if (t1 > t2) { [t1, t2] = [t2, t1]; sd = 1; }
      if (t1 > tmin) { tmin = t1; axis = k; side = sd; }
      tmax = Math.min(tmax, t2);
    }
    if (miss || tmin > tmax || tmin < 0 || (best && tmin >= best.t)) continue;
    const fi = axis === 0 ? (side < 0 ? 0 : 2) : axis === 1 ? (side > 0 ? 4 : 5) : (side > 0 ? 1 : 3);
    const fc = b.faces[fi];
    const rel = sub([o[0] + d[0] * tmin, o[1] + d[1] * tmin, o[2] + d[2] * tmin], fc.O);
    const i = Math.max(0, Math.min(fc.rect[2] - 1, Math.floor(dot(rel, fc.U) / dot(fc.U, fc.U) * fc.rect[2])));
    const j = Math.max(0, Math.min(fc.rect[3] - 1, Math.floor(dot(rel, fc.V) / dot(fc.V, fc.V) * fc.rect[3])));
    best = { t: tmin, x: fc.rect[0] + i, y: fc.rect[1] + j, part: b.part };
  }
  return best;
}

// 3D pointer input
let drag = null, posePart = 0; // 'paint' | 'orbit' | 'pose'
const posing = e => state.tool === 'pose' && !e.altKey;
glc.addEventListener('contextmenu', e => e.preventDefault());
glc.addEventListener('pointerdown', e => {
  glc.setPointerCapture(e.pointerId);
  const hit = e.button === 0 ? pick(e.clientX, e.clientY, posing(e)) : null;
  if (hit && posing(e)) {
    if (hit.part === 1) drag = 'orbit'; // the body stays put
    else { drag = 'pose'; posePart = hit.part; $('#pose').value = 'custom'; }
  } else if (hit) { drag = 'paint'; strokeStart(hit.x, hit.y, e); }
  else { drag = 'orbit'; setHover(null); }
});
glc.addEventListener('pointermove', e => {
  if (drag === 'orbit') {
    cam.yaw -= e.movementX * .008;
    cam.pitch = Math.max(-1.5, Math.min(1.5, cam.pitch + e.movementY * .008));
    dirty3d = true;
    return;
  }
  if (drag === 'pose') {
    const front = Math.cos(cam.yaw) >= 0 ? 1 : -1, p = pose[posePart];
    p[0] += e.movementY * .012 * front;
    p[posePart ? 2 : 1] += e.movementX * .012 * front;
    dirty3d = true;
    return;
  }
  if (posing(e)) {
    const h = pick(e.clientX, e.clientY, true);
    setHover(null);
    glc.style.cursor = h && h.part !== 1 ? 'move' : 'grab';
    $('#status').textContent = h ? (h.part === 1 ? 'Body (fixed)' : parts[h.part].name + ' · drag to pose') : 'Pose · drag the head, arms or legs';
    return;
  }
  const hit = pick(e.clientX, e.clientY);
  glc.style.cursor = hit ? 'crosshair' : 'grab';
  if (hit) { setHover(hit.x, hit.y, e); if (drag === 'paint') strokeMove(hit.x, hit.y); }
  else setHover(null);
});
const endDrag = () => { if (drag === 'paint') strokeEnd(); drag = null; };
glc.addEventListener('pointerup', endDrag);
glc.addEventListener('pointercancel', endDrag);
glc.addEventListener('pointerleave', () => { if (!drag) setHover(null); });
glc.addEventListener('wheel', e => {
  e.preventDefault();
  cam.dist = Math.max(20, Math.min(160, cam.dist * Math.exp(e.deltaY * .001)));
  dirty3d = true;
}, { passive: false });

// ---------------------------------------------------------------- 2D view
const tex2d = $('#tex');
const c2 = tex2d.getContext('2d');
const S = tex2d.width / W;
const mask = document.createElement('canvas'); mask.width = W; mask.height = H;

function buildMask() { // dims texels no model face uses
  const m = mask.getContext('2d'), d = m.createImageData(W, H);
  for (let i = 0; i < W * H; i++) if (lookup[i] < 0) d.data[i * 4 + 3] = 170;
  m.putImageData(d, 0, 0);
}

function render2d() {
  c2.imageSmoothingEnabled = false;
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    c2.fillStyle = (x + y) & 1 ? '#8c8c8c' : '#737373';
    c2.fillRect(x * S * 4, y * S * 4, S * 4, S * 4);
  }
  c2.drawImage(texCanvas, 0, 0, W * S, H * S);
  c2.drawImage(mask, 0, 0, W * S, H * S);
  if (state.grid) {
    c2.strokeStyle = '#00000022'; c2.lineWidth = 1; c2.beginPath();
    for (let i = 1; i < W; i++) { c2.moveTo(i * S + .5, 0); c2.lineTo(i * S + .5, H * S); c2.moveTo(0, i * S + .5); c2.lineTo(W * S, i * S + .5); }
    c2.stroke();
  }
  c2.lineWidth = 2;
  c2.font = 'bold 11px Tahoma, Verdana, sans-serif'; c2.textBaseline = 'top';
  for (const b of boxes) {
    const col = b.layer ? '#59c8ff' : '#ffd166';
    c2.globalAlpha = b.layer === state.layer ? .9 : .35;
    c2.strokeStyle = col;
    for (const f of b.faces) c2.strokeRect(f.rect[0] * S, f.rect[1] * S, f.rect[2] * S, f.rect[3] * S);
    c2.fillStyle = col;
    c2.fillText(parts[b.part].short + (b.layer ? ' +' : ''), b.uv[0] * S + 4, b.uv[1] * S + 4, b.dims[2] * S - 6);
  }
  c2.globalAlpha = 1;
  c2.strokeStyle = '#fff'; c2.fillStyle = '#ffffff40';
  for (let i = 0; i < W * H; i++) if (hl[i]) {
    const x = (i % W) * S, y = ((i / W) | 0) * S;
    c2.fillRect(x, y, S, S); c2.strokeRect(x + 1, y + 1, S - 2, S - 2);
  }
}

function texelFromEvent(e) {
  const rc = tex2d.getBoundingClientRect();
  const x = Math.floor((e.clientX - rc.left) / rc.width * W), y = Math.floor((e.clientY - rc.top) / rc.height * H);
  return (x < 0 || y < 0 || x >= W || y >= H) ? null : [x, y];
}
let painting2d = false;
tex2d.addEventListener('contextmenu', e => e.preventDefault());
tex2d.addEventListener('pointerdown', e => {
  const t = texelFromEvent(e);
  if (!t || e.button !== 0) return;
  tex2d.setPointerCapture(e.pointerId);
  painting2d = true;
  strokeStart(t[0], t[1], e);
});
tex2d.addEventListener('pointermove', e => {
  const t = texelFromEvent(e);
  if (!t) return setHover(null);
  setHover(t[0], t[1], e);
  if (painting2d) strokeMove(t[0], t[1]);
});
const end2d = () => { if (painting2d) strokeEnd(); painting2d = false; };
tex2d.addEventListener('pointerup', end2d);
tex2d.addEventListener('pointercancel', end2d);
tex2d.addEventListener('pointerleave', () => { if (!painting2d) setHover(null); });

// ---------------------------------------------------------------- frame loop
function frame(now) {
  if (state.walk) {
    const s = Math.sin(now / 280) * .7;
    walkOff[2] = s; walkOff[3] = -s; walkOff[4] = -s; walkOff[5] = s;
    dirty3d = true;
  }
  if (dirtyTex) {
    tctx.putImageData(img, 0, 0);
    if (gl) {
      gl.activeTexture(gl.TEXTURE0);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(pix.buffer));
    }
    dirtyTex = false; dirty3d = dirty2d = true;
  }
  if (gearDirty && gl) {
    gl.activeTexture(gl.TEXTURE2);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, GW, GW, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(gearImg.data.buffer));
    gearDirty = false; dirty3d = true;
  }
  if (hlDirty && gl) {
    gl.activeTexture(gl.TEXTURE1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.ALPHA, W, H, 0, gl.ALPHA, gl.UNSIGNED_BYTE, hl);
    hlDirty = false;
  }
  if (dirty3d && gl) { render3d(); dirty3d = false; }
  if (dirty2d) { render2d(); dirty2d = false; }
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- template
function paintFace(pi, layer, fi, fn) {
  const [rx, ry, rw, rh] = boxes[pi * 2 + layer].faces[fi].rect;
  for (let j = 0; j < rh; j++) for (let i = 0; i < rw; i++) {
    const c = fn(fi === 2 ? rw - 1 - i : i, j, rw, rh); // side faces: i=0 is the back edge
    if (c) {
      const k = .96 + Math.random() * .08;
      setPx((ry + j) * W + rx + i, hexToRgb(c).map(v => Math.min(255, Math.round(v * k))));
    }
  }
}
function template() {
  pix.fill(0);
  const skin = '#e8b48c', hair = '#3a2a4d', top = '#2f9e8f', topD = '#27857a', pants = '#34405e', shoe = '#2a2a30';
  const R = 0, F = 1, L = 2, B = 3, T = 4, U = 5;
  paintFace(0, 0, T, () => hair);
  paintFace(0, 0, B, () => hair);
  paintFace(0, 0, U, () => skin);
  for (const s of [R, L]) paintFace(0, 0, s, (i, j) => (j < 4 || (i < 3 && j < 7)) ? hair : skin);
  paintFace(0, 0, F, (i, j) => {
    if (j < 2 || (j === 2 && (i === 0 || i === 7))) return hair;
    if (j === 4) return (i === 1 || i === 6) ? '#ffffff' : (i === 2 || i === 5) ? '#2b3a67' : skin;
    if (j === 6 && (i === 3 || i === 4)) return '#b97a5e';
    return skin;
  });
  for (const f of [R, L, B, T, U]) paintFace(1, 0, f, (i, j, w, h) => (f < 4 && j === h - 1) ? topD : top);
  paintFace(1, 0, F, (i, j) => (j === 11 || (j >= 7 && j <= 9 && i >= 2 && i <= 5)) ? topD : top);
  for (const p of [2, 3]) {
    for (const f of [R, F, L, B]) paintFace(p, 0, f, (i, j) => j >= 10 ? skin : j === 9 ? topD : top);
    paintFace(p, 0, T, () => top);
    paintFace(p, 0, U, () => skin);
  }
  for (const p of [4, 5]) {
    for (const f of [R, F, L, B]) paintFace(p, 0, f, (i, j) => j >= 10 ? shoe : pants);
    paintFace(p, 0, T, () => pants);
    paintFace(p, 0, U, () => shoe);
  }
  touch();
}

// ---------------------------------------------------------------- files
let saveTimer = 0;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    tctx.putImageData(img, 0, 0);
    try { localStorage.setItem('skinmaker', JSON.stringify({ png: texCanvas.toDataURL(), slim: state.slim })); } catch { /* storage unavailable */ }
  }, 400);
}

function loadImage(image) {
  tctx.clearRect(0, 0, W, H);
  tctx.imageSmoothingEnabled = false;
  const legacy = image.width === 64 && image.height === 32;
  if (legacy) tctx.drawImage(image, 0, 0); else tctx.drawImage(image, 0, 0, W, H);
  pix.set(tctx.getImageData(0, 0, W, H).data);
  if (legacy) { // old format has no left limbs: mirror the right ones
    for (const p of [3, 5]) for (const f of boxes[p * 2].faces) {
      const [rx, ry, rw, rh] = f.rect;
      for (let y = ry; y < ry + rh; y++) for (let x = rx; x < rx + rw; x++) {
        const m = mirrorTexel(x, y), s = (m[1] * W + m[0]) * 4;
        pix.set(pix.subarray(s, s + 4), (y * W + x) * 4);
      }
    }
  }
  touch(); scheduleSave();
}
function importFile(file) {
  if (!file || !file.type.startsWith('image/')) return;
  const url = URL.createObjectURL(file), im = new Image();
  im.onload = () => { pushUndo(); loadImage(im); URL.revokeObjectURL(url); };
  im.src = url;
}
function exportPng() {
  tctx.putImageData(img, 0, 0);
  const a = document.createElement('a');
  a.download = 'skin.png'; a.href = texCanvas.toDataURL('image/png');
  a.click();
}

// ---------------------------------------------------------------- game textures
// Armor and item textures are read straight out of the user's own game .jar
// (or a resource pack .zip) in the browser; nothing is bundled with this app.
const mc = { armor: {}, items: new Map() };

async function readZip(file) {
  const buf = await file.arrayBuffer(), dv = new DataView(buf), td = new TextDecoder();
  let e = buf.byteLength - 22;
  while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a .jar or .zip file');
  const entries = new Map();
  let off = dv.getUint32(e + 16, true);
  for (let n = dv.getUint16(e + 10, true); n > 0 && dv.getUint32(off, true) === 0x02014b50; n--) {
    const nl = dv.getUint16(off + 28, true);
    entries.set(td.decode(new Uint8Array(buf, off + 46, nl)),
      { buf, method: dv.getUint16(off + 10, true), size: dv.getUint32(off + 20, true), at: dv.getUint32(off + 42, true) });
    off += 46 + nl + dv.getUint16(off + 30, true) + dv.getUint16(off + 32, true);
  }
  return entries;
}
async function pngPixels(ent, w, h) {
  const dv = new DataView(ent.buf);
  const raw = new Uint8Array(ent.buf, ent.at + 30 + dv.getUint16(ent.at + 26, true) + dv.getUint16(ent.at + 28, true), ent.size);
  const body = ent.method === 0 ? raw : await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
  const bmp = await createImageBitmap(new Blob([body], { type: 'image/png' }));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d');
  x.imageSmoothingEnabled = false;
  // items can be animation strips: use the top square frame
  x.drawImage(bmp, 0, 0, bmp.width, w === h ? Math.min(bmp.width, bmp.height) : bmp.height, 0, 0, w, h);
  return x.getImageData(0, 0, w, h).data;
}

async function loadPack(file) {
  const armor = {}, items = new Map();
  try {
    for (const [name, ent] of await readZip(file)) {
      let m;
      if ((m = name.match(/textures\/models\/armor\/([a-z_]+?)_(?:layer_)?([12])\.png$/))) (armor[m[1]] ||= {})[m[2]] = ent;
      else if ((m = name.match(/textures\/entity\/equipment\/(humanoid|humanoid_leggings)\/([a-z_]+)\.png$/))) {
        if (!m[2].endsWith('_overlay')) (armor[m[2]] ||= {})[m[1] === 'humanoid' ? 1 : 2] = ent;
      } else if ((m = name.match(/textures\/items?\/([a-z0-9_]+)\.png$/))) items.set(m[1], ent);
    }
  } catch (err) {
    $('#status').textContent = `Could not read ${file.name}: ${err.message}`;
    return;
  }
  if (!Object.keys(armor).length && !items.size) {
    $('#status').textContent = `No armor or item textures found in ${file.name}`;
    return;
  }
  mc.armor = armor; mc.items = items;
  const pretty = n => n.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
  const group = (sel, names) => {
    sel.querySelector('optgroup')?.remove();
    if (!names.length) return;
    const g = document.createElement('optgroup'); g.label = 'From ' + file.name;
    g.append(...names.sort().map(n => new Option(pretty(n), 'mc:' + n)));
    sel.append(g);
  };
  group($('#material'), Object.keys(armor));
  for (const sel of document.querySelectorAll('[data-hand]')) {
    group(sel, [...items.keys()]);
    if (!sel.value) { sel.value = 'none'; setHeld(sel.dataset.hand, 'none'); }
  }
  const mats = Object.keys(armor);
  if (mats.length) {
    $('#material').value = 'mc:' + (armor.iron ? 'iron' : mats[0]);
    await setMaterial($('#material').value);
  } else if (!$('#material').value) { $('#material').value = 'iron'; await setMaterial('iron'); }
  $('#status').textContent = `Loaded ${mats.length} armor sets and ${items.size} items from ${file.name}`;
}

async function setMaterial(v) {
  gear.material = v;
  let px = [null, null];
  if (v.startsWith('mc:')) {
    const a = mc.armor[v.slice(3)] || {};
    const tint = v === 'mc:leather' ? [160, 101, 64] : null; // leather is stored grey and dyed by the game
    px = await Promise.all([a[1], a[2]].map(async ent => {
      if (!ent) return null;
      const p = await pngPixels(ent, 64, 32);
      if (tint) for (let i = 0; i < p.length; i += 4) for (let k = 0; k < 3; k++) p[i + k] = p[i + k] * tint[k] / 255;
      return p;
    }));
    if (gear.material !== v) return;
  }
  gear.armorPx = px;
  paintGear();
}
async function setHeld(hand, v) {
  gear[hand] = v;
  let px = null;
  if (v.startsWith('mc:')) {
    px = await pngPixels(mc.items.get(v.slice(3)), 16, 16);
    if (gear[hand] !== v) return;
  }
  gear.heldPx[hand] = px;
  buildGear(); paintGear();
}

// ---------------------------------------------------------------- UI
const sv = $('#sv'), svc = sv.getContext('2d');
function drawSV() {
  const [h, s, v] = state.hsv, w = sv.width, ht = sv.height;
  svc.fillStyle = `hsl(${h},100%,50%)`; svc.fillRect(0, 0, w, ht);
  let g = svc.createLinearGradient(0, 0, w, 0); g.addColorStop(0, '#fff'); g.addColorStop(1, '#fff0');
  svc.fillStyle = g; svc.fillRect(0, 0, w, ht);
  g = svc.createLinearGradient(0, 0, 0, ht); g.addColorStop(0, '#0000'); g.addColorStop(1, '#000');
  svc.fillStyle = g; svc.fillRect(0, 0, w, ht);
  svc.beginPath(); svc.arc(s * w, (1 - v) * ht, 5, 0, 7);
  svc.lineWidth = 2; svc.strokeStyle = v > .5 ? '#000' : '#fff'; svc.stroke();
}
function setColor(rgb, hsv) {
  state.color = rgb;
  state.hsv = hsv || rgbToHsv(...rgb);
  const hex = rgbToHex(rgb);
  $('#swatch').style.background = hex;
  if (document.activeElement !== $('#hex')) $('#hex').value = hex;
  $('#hue').value = state.hsv[0];
  drawSV();
}
const svPick = e => {
  const rc = sv.getBoundingClientRect();
  const s = Math.max(0, Math.min(1, (e.clientX - rc.left) / rc.width)), v = 1 - Math.max(0, Math.min(1, (e.clientY - rc.top) / rc.height));
  setColor(hsvToRgb(state.hsv[0], s, v), [state.hsv[0], s, v]);
};
sv.addEventListener('pointerdown', e => { sv.setPointerCapture(e.pointerId); svPick(e); });
sv.addEventListener('pointermove', e => { if (e.buttons) svPick(e); });
$('#hue').addEventListener('input', e => {
  const h = +e.target.value % 360;
  setColor(hsvToRgb(h, state.hsv[1], state.hsv[2]), [h, state.hsv[1], state.hsv[2]]);
});
$('#hex').addEventListener('input', e => {
  let v = e.target.value.trim();
  if (v[0] !== '#') v = '#' + v;
  if (/^#[0-9a-f]{6}$/i.test(v)) setColor(hexToRgb(v));
});

const PALETTE = ['#ffffff', '#c8ccd4', '#8a90a0', '#4b5060', '#2a2a30', '#000000', '#5b3a29', '#8a5a3c', '#c68e5f', '#e8b48c',
  '#f6d2b5', '#e23d3d', '#f07c2e', '#f5c542', '#8fd14f', '#2f9e6b', '#2f9e8f', '#3fb8e0', '#3b6cf0', '#34405e',
  '#6a4fd8', '#a04fd8', '#e05fb0', '#f7a8c8', '#7a1f2b', '#b5651d', '#6b8e23', '#1f5f4a', '#1b2a49', '#3a2a4d'];
function swatches(el, list) {
  el.replaceChildren(...list.map(h => {
    const s = document.createElement('span');
    s.style.background = h; s.title = h;
    s.onclick = () => setColor(hexToRgb(h));
    return s;
  }));
}
let recent = [];
function addRecent(hex) {
  recent = [hex, ...recent.filter(h => h !== hex)].slice(0, 10);
  swatches($('#recent'), recent);
}

// 12x12 pixel icons: # outline, o white, b blue
const ICONS = {
  pencil: '........##../.......#oo#./......#oo#o#/.....#oo#oo#/....#oo#oo#./...#oo#oo#../..#oo#oo#.../.#o#ooo#..../.#oo#o#...../.#ooo#....../.####......./............',
  eraser: '............/.....####.../....#oooo#../...#oooo#o#./..#oooo#oo#./.#oooo#oo#../.#oooo#o#.../.#oooo##..../.######...../............/............/............',
  fill: '............/....#......./...#o#....../..#ooo#...../.#ooooo#.b../#ooooooo#b../.#ooooo#.bb./..#ooo#..bb./...#o#...b../....#......./............/............',
  picker: '.........##./........####/......#####./.......###../......#o##../.....#oo#.#./....#oo#..../...#oo#...../..#oo#....../.#o##......./.##........./............',
  lighten: '.....#....../.#...#...#../..#.....#.../....###...../...#ooo#..../##.#ooo#.##./...#ooo#..../....###...../..#.....#.../.#...#...#../.....#....../............',
  pose: '....###...../...#ooo#..../...#ooo#..../....###...../.#########../.....#....../.....#....../.....#....../....#.#...../...#...#..../..#.....#.../.#.......#..',
  darken: '....####..../..##oo#...../.#ooo#....../.#oo#......./#ooo#......./#ooo#......./#oooo#....#./.#oooo####o#/.#oooooooo#./..##oooo##../....####..../............',
};
function buildIcons() {
  const c = document.createElement('canvas'); c.width = c.height = 12;
  const x = c.getContext('2d');
  for (const b of $('#tools').children) {
    x.clearRect(0, 0, 12, 12);
    ICONS[b.dataset.tool].split('/').forEach((row, j) => [...row].forEach((ch, i) => {
      if (ch === '.') return;
      x.fillStyle = ch === '#' ? '#000' : ch === 'o' ? '#fff' : '#2c4c91';
      x.fillRect(i, j, 1, 1);
    }));
    const im = new Image(); im.src = c.toDataURL(); im.alt = b.dataset.tool;
    b.append(im);
  }
}

function setTool(t) {
  state.tool = t;
  for (const b of $('#tools').children) b.classList.toggle('on', b.dataset.tool === t);
}
$('#tools').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setTool(b.dataset.tool); });

function setSize(n) {
  state.size = Math.max(1, Math.min(4, n));
  $('#size').value = state.size; $('#sizeOut').textContent = state.size;
}
$('#size').addEventListener('input', e => setSize(+e.target.value));
$('#variation').addEventListener('input', e => { state.variation = +e.target.value; $('#varOut').textContent = state.variation + '%'; });
$('#mirror').addEventListener('change', e => { state.mirror = e.target.checked; });

function setLayer(l) {
  state.layer = l;
  for (const b of $('#layerSeg').children) b.classList.toggle('on', +b.dataset.layer === l);
  if (l) { state.showOverlay = true; $('#showOverlay').checked = true; }
  dirty3d = dirty2d = true;
}
$('#layerSeg').addEventListener('click', e => { if (e.target.dataset.layer) setLayer(+e.target.dataset.layer); });
$('#showOverlay').addEventListener('change', e => {
  state.showOverlay = e.target.checked;
  if (!state.showOverlay && state.layer) setLayer(0);
  dirty3d = true;
});
$('#grid').addEventListener('change', e => { state.grid = e.target.checked; dirty3d = dirty2d = true; });
$('#walk').addEventListener('change', e => { state.walk = e.target.checked; if (!state.walk) walkOff.fill(0); dirty3d = true; });

function setSlim(slim) {
  state.slim = slim;
  for (const b of $('#modelSeg').children) b.classList.toggle('on', (b.dataset.slim === '1') === slim);
  buildModel(); scheduleSave();
}
$('#modelSeg').addEventListener('click', e => { if (e.target.dataset.slim) setSlim(e.target.dataset.slim === '1'); });

$('#btnNew').onclick = () => { pushUndo(); template(); scheduleSave(); };
$('#btnClear').onclick = () => { pushUndo(); pix.fill(0); touch(); scheduleSave(); };
$('#btnImport').onclick = () => $('#file').click();
$('#file').onchange = e => { importFile(e.target.files[0]); e.target.value = ''; };
$('#btnExport').onclick = exportPng;
$('#btnUndo').onclick = () => stepHistory(undoStack, redoStack);
$('#btnRedo').onclick = () => stepHistory(redoStack, undoStack);

// poses: part index -> [x, y, z] radians
const POSES = {
  stand: {},
  stride: { 2: [-.6, 0, 0], 3: [.6, 0, 0], 4: [.6, 0, 0], 5: [-.6, 0, 0] },
  wave: { 0: [0, 0, .12], 3: [0, 0, 2.5], 2: [0, 0, -.1] },
  tpose: { 2: [0, 0, -1.5708], 3: [0, 0, 1.5708] },
  sit: { 2: [-.5, 0, -.1], 3: [-.5, 0, .1], 4: [-1.45, 0, -.2], 5: [-1.45, 0, .2] },
  attack: { 0: [-.15, 0, 0], 2: [-2.2, 0, -.1], 3: [.35, 0, .1], 4: [.35, 0, 0], 5: [-.35, 0, 0] },
  reach: { 2: [-1.5708, 0, 0], 3: [-1.5708, 0, 0] },
};
$('#pose').addEventListener('change', e => {
  const p = POSES[e.target.value];
  if (!p) return;
  pose.forEach((a, i) => a.splice(0, 3, ...(p[i] || [0, 0, 0])));
  dirty3d = true;
});
$('#material').addEventListener('change', e => setMaterial(e.target.value));
for (const c of document.querySelectorAll('[data-piece]')) c.addEventListener('change', () => { gear[c.dataset.piece] = c.checked; dirty3d = true; });
for (const c of document.querySelectorAll('[data-hand]')) c.addEventListener('change', () => setHeld(c.dataset.hand, c.value));
$('#btnPack').onclick = () => $('#pack').click();
$('#pack').onchange = e => { if (e.target.files[0]) loadPack(e.target.files[0]); e.target.value = ''; };

let dragDepth = 0;
addEventListener('dragenter', e => { e.preventDefault(); dragDepth++; document.body.classList.add('drop'); });
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('drop'); } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => {
  e.preventDefault(); dragDepth = 0; document.body.classList.remove('drop');
  const f = e.dataTransfer.files[0];
  if (f && /\.(jar|zip|mcpack)$/i.test(f.name)) loadPack(f); else importFile(f);
});

addEventListener('keydown', e => {
  if (e.target.matches('input[type=text]')) return;
  const k = e.key.toLowerCase();
  if (e.ctrlKey || e.metaKey) {
    if (k === 'z') { e.preventDefault(); e.shiftKey ? stepHistory(redoStack, undoStack) : stepHistory(undoStack, redoStack); }
    else if (k === 'y') { e.preventDefault(); stepHistory(redoStack, undoStack); }
    else if (k === 's') { e.preventDefault(); exportPng(); }
    return;
  }
  const tool = { p: 'pose', b: 'pencil', e: 'eraser', g: 'fill', i: 'picker', l: 'lighten', d: 'darken' }[k];
  if (tool) setTool(tool);
  else if (k === 'm') { state.mirror = !state.mirror; $('#mirror').checked = state.mirror; }
  else if (k === '[') setSize(state.size - 1);
  else if (k === ']') setSize(state.size + 1);
});
addEventListener('resize', () => { dirty3d = true; });
new ResizeObserver(() => { dirty3d = true; }).observe(glc);

// ---------------------------------------------------------------- boot
function boot() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('skinmaker')); } catch { /* ignore */ }
  state.slim = !!(saved && saved.slim);
  if (gl) initGL(); else $('#status').textContent = 'WebGL is unavailable - the 2D editor still works.';
  setSlim(state.slim);
  $('#parts').replaceChildren(...parts.map((p, i) => {
    const l = document.createElement('label'); l.className = 'check';
    const c = document.createElement('input'); c.type = 'checkbox'; c.checked = true;
    c.onchange = () => { state.partVisible[i] = c.checked; dirty3d = true; };
    l.append(c, ' ' + p.name);
    return l;
  }));
  buildIcons();
  swatches($('#palette'), PALETTE);
  setColor(state.color);
  updateHistoryButtons();
  if (saved && saved.png) {
    const im = new Image();
    im.onload = () => loadImage(im);
    im.onerror = template;
    im.src = saved.png;
  } else template();
  requestAnimationFrame(frame);
}
boot();
})();
