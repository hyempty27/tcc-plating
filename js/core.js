// TCC core: operando optical microscopy Li plating analysis, pure JS (browser).
// Everything runs on the user's machine; no image ever leaves the browser.

export const DEFAULTS = {
  downsample: 4,        // 3840x2160 -> 960x540
  frameStep: 1,         // analyse every n-th frame
  nRef: 20,             // reference frames (before plating)
  blurSigma: 2.0,       // px after downsample
  relThr: 0.10,         // |dI/I| threshold
  zThr: 4.0,            // AND |z| threshold (units of reference noise)
  persist: 4,           // consecutive frames above threshold to call onset
  polarity: "both",     // "darker" | "brighter" | "both"
  minBlobPx: 6,
  driftCorrect: true,
  borderPx: 10,
  masks: [[3480, 2000, 3840, 2160]],   // full-res px; default = Leica overlay
  roi: null,
  refEndT: null,        // s from first image: reference = the nRef frames just before this (charge start)            // [[x,y],...] full-res polygon (e.g. cathode outline); null = whole field
  defaultIntervalS: 15,
};

const TS_RE = /(\d{4})-(\d{2})-(\d{2})[ _T]?(\d{2})(\d{2})(\d{2})/;
const IMG_RE = /\.(jpe?g|png|bmp|tiff?|webp)$/i;

// ------------------------------------------------------------------ files
export function listFrames(fileList, defaultIntervalS = 15) {
  const files = [...fileList].filter(f => IMG_RE.test(f.name));
  let rows = files.map(f => {
    const m = TS_RE.exec(f.name);
    const ts = m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
    return { file: f, name: f.name, ts };
  });
  const allTs = rows.length && rows.every(r => r.ts);
  if (allTs) rows.sort((a, b) => a.ts - b.ts);
  else rows.sort((a, b) => a.name.localeCompare(b.name));
  const t0 = allTs ? rows[0].ts.getTime() : 0;
  rows.forEach((r, i) => { r.t = allTs ? (r.ts.getTime() - t0) / 1000 : i * defaultIntervalS; });
  return { frames: rows, tsSource: allTs ? "filename" : "fixed_interval", t0: allTs ? rows[0].ts : null };
}

export async function imageSize(file) {
  const bmp = await createImageBitmap(file);
  const s = { w: bmp.width, h: bmp.height };
  bmp.close();
  return s;
}

// decode at reduced resolution -> grayscale Float32Array
export async function readGray(file, W, H) {
  const bmp = await createImageBitmap(file, { resizeWidth: W, resizeHeight: H, resizeQuality: "medium" });
  const cv = new OffscreenCanvas(W, H);
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const d = ctx.getImageData(0, 0, W, H).data;
  const g = new Float32Array(W * H);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
  return g;
}

// rasterise polygon (full-res coords) to a W x H mask (scanline, even-odd)
export function polygonMask(poly, W, H, scale) {
  const m = new Uint8Array(W * H);
  const P = poly.map(([x, y]) => [x * scale, y * scale]);
  for (let y = 0; y < H; y++) {
    const yc = y + 0.5, xs = [];
    for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
      const [xi, yi] = P[i], [xj, yj] = P[j];
      if ((yi > yc) !== (yj > yc)) xs.push(xi + (yc - yi) * (xj - xi) / (yj - yi));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const a = Math.max(0, Math.ceil(xs[k] - 0.5)), b = Math.min(W, Math.floor(xs[k + 1] - 0.5) + 1);
      if (b > a) m.fill(1, y * W + a, y * W + b);
    }
  }
  return m;
}

// chamfer (3-4) distance to the outside of mask, in px of the mask grid
export function distanceInside(mask, W, H) {
  const INF = 1e9, d = new Float32Array(W * H);
  for (let k = 0; k < d.length; k++) d[k] = mask[k] ? INF : 0;
  const at = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? 0 : d[y * W + x]);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const k = y * W + x; if (!d[k]) continue;
    d[k] = Math.min(d[k], at(x - 1, y) + 3, at(x, y - 1) + 3, at(x - 1, y - 1) + 4, at(x + 1, y - 1) + 4);
  }
  for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) {
    const k = y * W + x; if (!d[k]) continue;
    d[k] = Math.min(d[k], at(x + 1, y) + 3, at(x, y + 1) + 3, at(x + 1, y + 1) + 4, at(x - 1, y + 1) + 4);
  }
  for (let k = 0; k < d.length; k++) d[k] /= 3;
  return d;
}

export function buildValid(W, H, masks, scale, border, roi) {
  const v = roi && roi.length >= 3 ? polygonMask(roi, W, H, scale) : new Uint8Array(W * H).fill(1);
  for (const [x0, y0, x1, y1] of masks) {
    const a = Math.max(0, Math.floor(x0 * scale)), b = Math.min(W, Math.ceil(x1 * scale));
    const c = Math.max(0, Math.floor(y0 * scale)), e = Math.min(H, Math.ceil(y1 * scale));
    for (let y = c; y < e; y++) v.fill(0, y * W + a, y * W + b);
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++)
    if (x < border || y < border || x >= W - border || y >= H - border) v[y * W + x] = 0;
  return v;
}

// ------------------------------------------------------------------ stats helpers
function quickselect(arr, k) {
  let l = 0, r = arr.length - 1;
  while (l < r) {
    const p = arr[(l + r) >> 1];
    let i = l, j = r;
    while (i <= j) {
      while (arr[i] < p) i++;
      while (arr[j] > p) j--;
      if (i <= j) { const t = arr[i]; arr[i] = arr[j]; arr[j] = t; i++; j--; }
    }
    if (k <= j) r = j; else if (k >= i) l = i; else return arr[k];
  }
  return arr[k];
}
export function percentile(values, q) {
  const a = Float32Array.from(values);
  if (!a.length) return NaN;
  return quickselect(a, Math.min(a.length - 1, Math.floor((q / 100) * (a.length - 1))));
}
// sampled values from valid pixels (fast medians on ~70k px)
function sampleValid(arr, idx, fn) {
  const out = new Float32Array(idx.length);
  let n = 0;
  for (let k = 0; k < idx.length; k++) { const v = fn ? fn(arr[idx[k]]) : arr[idx[k]]; if (v === v) out[n++] = v; }
  return out.subarray(0, n);
}

// ------------------------------------------------------------------ image ops
export function gaussianBlur(src, W, H, sigma) {
  const r = Math.max(1, Math.ceil(3 * sigma));
  const k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); s += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  const tmp = new Float32Array(W * H), out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      let acc = 0;
      for (let i = -r; i <= r; i++) {
        let xx = x + i; xx = xx < 0 ? -xx - 1 : xx >= W ? 2 * W - xx - 1 : xx;
        acc += src[row + xx] * k[i + r];
      }
      tmp[row + x] = acc;
    }
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let acc = 0;
      for (let i = -r; i <= r; i++) {
        let yy = y + i; yy = yy < 0 ? -yy - 1 : yy >= H ? 2 * H - yy - 1 : yy;
        acc += tmp[yy * W + x] * k[i + r];
      }
      out[y * W + x] = acc;
    }
  }
  return out;
}

// out(x,y) = img(x+dx, y+dy), NaN outside
export function shiftImage(img, W, H, dx, dy) {
  const out = new Float32Array(W * H);
  const ix = Math.floor(dx), iy = Math.floor(dy), fx = dx - ix, fy = dy - iy;
  for (let y = 0; y < H; y++) {
    const sy = y + iy;
    for (let x = 0; x < W; x++) {
      const sx = x + ix;
      if (sx < 0 || sy < 0 || sx + 1 >= W || sy + 1 >= H) { out[y * W + x] = NaN; continue; }
      const p = sy * W + sx;
      out[y * W + x] = (img[p] * (1 - fx) + img[p + 1] * fx) * (1 - fy) + (img[p + W] * (1 - fx) + img[p + W + 1] * fx) * fy;
    }
  }
  return out;
}

export function focusMetric(img, W, H, valid) {
  let s = 0, s2 = 0, n = 0;
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x += 2) {
    const i = y * W + x;
    if (!valid[i]) continue;
    const l = img[i - 1] + img[i + 1] + img[i - W] + img[i + W] - 4 * img[i];
    s += l; s2 += l * l; n++;
  }
  const m = s / n;
  return s2 / n - m * m;
}

// ------------------------------------------------------------------ FFT / phase correlation
function fft1d(re, im, inv) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (2 * Math.PI / len) * (inv ? 1 : -1);
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let j = 0; j < len / 2; j++) {
        const a = i + j, b = a + len / 2;
        const ur = re[a], ui = im[a];
        const vr = re[b] * cr - im[b] * ci, vi = re[b] * ci + im[b] * cr;
        re[a] = ur + vr; im[a] = ui + vi; re[b] = ur - vr; im[b] = ui - vi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}
function fft2d(re, im, N, M, inv) { // N cols, M rows
  const rr = new Float64Array(N), ri = new Float64Array(N);
  for (let y = 0; y < M; y++) {
    for (let x = 0; x < N; x++) { rr[x] = re[y * N + x]; ri[x] = im[y * N + x]; }
    fft1d(rr, ri, inv);
    for (let x = 0; x < N; x++) { re[y * N + x] = rr[x]; im[y * N + x] = ri[x]; }
  }
  const cr = new Float64Array(M), ci = new Float64Array(M);
  for (let x = 0; x < N; x++) {
    for (let y = 0; y < M; y++) { cr[y] = re[y * N + x]; ci[y] = im[y * N + x]; }
    fft1d(cr, ci, inv);
    for (let y = 0; y < M; y++) { re[y * N + x] = cr[y]; im[y * N + x] = ci[y]; }
  }
}
const pow2floor = v => 1 << Math.floor(Math.log2(v));

export function makePhaseCorr(ref, W, H) {
  const N = Math.min(512, pow2floor(W)), M = Math.min(512, pow2floor(H));
  const ox = (W - N) >> 1, oy = (H - M) >> 1;
  const win = new Float64Array(N * M);
  for (let y = 0; y < M; y++) for (let x = 0; x < N; x++)
    win[y * N + x] = (0.5 - 0.5 * Math.cos(2 * Math.PI * x / (N - 1))) * (0.5 - 0.5 * Math.cos(2 * Math.PI * y / (M - 1)));
  const spec = img => {
    let mean = 0;
    for (let y = 0; y < M; y++) for (let x = 0; x < N; x++) mean += img[(y + oy) * W + x + ox];
    mean /= N * M;
    const re = new Float64Array(N * M), im = new Float64Array(N * M);
    for (let y = 0; y < M; y++) for (let x = 0; x < N; x++) re[y * N + x] = (img[(y + oy) * W + x + ox] - mean) * win[y * N + x];
    fft2d(re, im, N, M, false);
    return [re, im];
  };
  const [Rr, Ri] = spec(ref);
  return function estimate(img) {
    const [Ar, Ai] = spec(img);
    const re = new Float64Array(N * M), im = new Float64Array(N * M);
    for (let i = 0; i < N * M; i++) { // A * conj(R)
      const pr = Ar[i] * Rr[i] + Ai[i] * Ri[i], pi = Ai[i] * Rr[i] - Ar[i] * Ri[i];
      const m = Math.hypot(pr, pi) + 1e-12;
      re[i] = pr / m; im[i] = pi / m;
    }
    fft2d(re, im, N, M, true);
    let best = -Infinity, bi = 0;
    for (let i = 0; i < N * M; i++) if (re[i] > best) { best = re[i]; bi = i; }
    const px = bi % N, py = (bi / N) | 0;
    const at = (x, y) => re[((y + M) % M) * N + ((x + N) % N)];
    const sub = (a, b, c) => { const d = a - 2 * b + c; return d === 0 ? 0 : 0.5 * (a - c) / d; };
    let dx = px + sub(at(px - 1, py), best, at(px + 1, py));
    let dy = py + sub(at(px, py - 1), best, at(px, py + 1));
    if (dx > N / 2) dx -= N;
    if (dy > M / 2) dy -= M;
    return { dx, dy, response: best / (N * M) };
  };
}

// ------------------------------------------------------------------ main analysis (streaming)
export async function analyse(frames, p, onProgress) {
  let sel = frames.filter((_, i) => i % p.frameStep === 0);
  // charge start given: reference = last nRef frames of the rest, analysis starts there
  if (p.refEndT != null && p.refEndT === p.refEndT) {
    const e = sel.filter(f => f.t < p.refEndT).length;
    if (e >= p.nRef) sel = sel.slice(e - p.nRef);
  }
  const n = sel.length;
  if (n < p.nRef + p.persist + 1) throw new Error(`too few frames (${n}) for nRef=${p.nRef}`);

  const full = await imageSize(sel[0].file);
  const W = Math.round(full.w / p.downsample), H = Math.round(full.h / p.downsample);
  const scale = W / full.w;
  const valid = buildValid(W, H, p.masks, scale, p.borderPx, p.roi);
  let nIn = 0; for (let i = 0; i < valid.length; i++) nIn += valid[i];
  if (nIn < 100) throw new Error("ROI가 너무 작거나 mask와 겹쳐요");
  const vIdx = [];
  const stride = Math.max(1, Math.min(7, Math.floor(nIn / 20000)));
  for (let i = 0; i < W * H; i += stride) if (valid[i]) vIdx.push(i);
  const sIdx = Uint32Array.from(vIdx);
  let nValid = 0; for (let i = 0; i < valid.length; i++) nValid += valid[i];

  const first = await readGray(sel[0].file, W, H);
  const pc = makePhaseCorr(first, W, H);

  // prefetch next decode while processing current
  let next = readGray(sel[0].file, W, H);
  async function prep(i) {
    const img = await next;
    if (i + 1 < n) next = readGray(sel[i + 1].file, W, H);
    const foc = focusMetric(img, W, H, valid);
    let dx = 0, dy = 0, resp = 1, sh = img;
    if (p.driftCorrect) { ({ dx, dy, response: resp } = pc(img)); sh = shiftImage(img, W, H, dx, dy); }
    const glob = percentile(sampleValid(sh, sIdx), 50);
    const filled = new Float32Array(W * H);
    for (let k = 0; k < sh.length; k++) filled[k] = sh[k] === sh[k] ? sh[k] : glob;
    const sm = gaussianBlur(filled, W, H, p.blurSigma);
    for (let k = 0; k < sh.length; k++) if (sh[k] !== sh[k]) sm[k] = NaN;
    return { sm, glob, dx, dy, resp, foc };
  }

  const qc = [];
  const refStack = [];
  for (let i = 0; i < p.nRef; i++) {
    const r = await prep(i);
    const a = new Float32Array(W * H);
    for (let k = 0; k < a.length; k++) a[k] = r.sm[k] / r.glob;
    refStack.push(a);
    qc.push({ t: sel[i].t, name: sel[i].name, dx: r.dx, dy: r.dy, pcResponse: r.resp, focus: r.foc, globalI: r.glob, hitFrac: NaN, medianAbsRel: NaN, p95AbsRel: NaN });
    onProgress?.(i / n);
  }
  const ref = new Float32Array(W * H), mad = new Float32Array(W * H);
  const col = new Float32Array(p.nRef);
  for (let k = 0; k < W * H; k++) {
    let m = 0;
    for (let j = 0; j < p.nRef; j++) col[j] = refStack[j][k];
    const c = col.slice().filter(v => v === v);
    if (!c.length) { ref[k] = NaN; mad[k] = NaN; continue; }
    c.sort(); m = c[c.length >> 1]; ref[k] = m;
    for (let j = 0; j < c.length; j++) c[j] = Math.abs(c[j] - m);
    c.sort(); mad[k] = 1.4826 * c[c.length >> 1];
  }
  refStack.length = 0;
  const madFloor = percentile(sampleValid(mad, sIdx), 50);
  const noise = new Float32Array(W * H);
  for (let k = 0; k < noise.length; k++) noise[k] = Math.max(mad[k] || 0, madFloor);

  const onset = new Float32Array(W * H).fill(NaN);
  const onsetSign = new Int8Array(W * H);     // -1 darker, +1 brighter at onset
  const run = new Int16Array(W * H);
  const relMax = new Float32Array(W * H);
  const rel = new Float32Array(W * H);
  const pol = p.polarity;

  for (let i = p.nRef; i < n; i++) {
    const r = await prep(i);
    let hits = 0;
    for (let k = 0; k < W * H; k++) {
      if (!valid[k]) { rel[k] = 0; run[k] = 0; continue; }
      const d = r.sm[k] / r.glob - ref[k];
      if (d !== d) { rel[k] = 0; run[k] = 0; continue; }
      const rl = d / ref[k], z = d / noise[k];
      rel[k] = rl;
      let hit;
      if (pol === "darker") hit = rl < -p.relThr && z < -p.zThr;
      else if (pol === "brighter") hit = rl > p.relThr && z > p.zThr;
      else hit = Math.abs(rl) > p.relThr && Math.abs(z) > p.zThr;
      if (hit) {
        hits++;
        run[k]++;
        if (run[k] === p.persist && onset[k] !== onset[k]) {
          onset[k] = sel[i - p.persist + 1].t;
          onsetSign[k] = rl < 0 ? -1 : 1;
        }
      } else run[k] = 0;
      const a = Math.abs(rl); if (a > relMax[k]) relMax[k] = a;
    }
    const absRel = sampleValid(rel, sIdx, Math.abs);
    qc.push({ t: sel[i].t, name: sel[i].name, dx: r.dx, dy: r.dy, pcResponse: r.resp, focus: r.foc, globalI: r.glob,
      hitFrac: hits / nValid, medianAbsRel: percentile(absRel, 50), p95AbsRel: percentile(absRel, 95) });
    onProgress?.(i / n);
  }

  // remove tiny blobs
  const { labels, count, areas } = label(onset, W, H);
  for (let k = 0; k < W * H; k++) if (labels[k] && areas[labels[k]] < p.minBlobPx) { onset[k] = NaN; onsetSign[k] = 0; }

  // cumulative plated area from onset map
  const vals = [];
  for (let k = 0; k < onset.length; k++) if (onset[k] === onset[k]) vals.push(onset[k]);
  vals.sort((a, b) => a - b);
  let j = 0;
  for (const q of qc) { while (j < vals.length && vals[j] <= q.t) j++; q.platedFrac = j / nValid; }
  addQcFlags(qc, p.nRef);

  return { W, H, fullW: full.w, fullH: full.h, scale, onset, onsetSign, relMax, ref, valid, noise, qc, params: p, frames: sel, nValid };
}

export function addQcFlags(qc, nRef, o = {}) {
  const focusDrop = o.focusDrop ?? 0.25, illumJump = o.illumJump ?? 0.02;
  const med = a => { const s = a.filter(v => v === v).sort((x, y) => x - y); return s.length ? s[s.length >> 1] : NaN; };
  const f0 = med(qc.slice(0, 20).map(q => q.focus));
  const steps = qc.map((q, i) => i ? Math.hypot(q.dx - qc[i - 1].dx, q.dy - qc[i - 1].dy) : 0);
  const driftThr = o.driftPx ?? Math.max(1, 6 * med(steps) + 0.5);
  const g0 = med(qc.slice(nRef, nRef + 20).map(q => q.medianAbsRel));
  const globThr = o.globalRel ?? Math.max(0.02, 4 * (g0 || 0));
  qc.forEach((q, i) => {
    q.flagFocus = q.focus < (1 - focusDrop) * f0;
    q.flagIllum = i > 0 && Math.abs(q.globalI / qc[i - 1].globalI - 1) > illumJump;
    q.flagDriftJump = steps[i] > driftThr;
    q.flagGlobalChange = q.medianAbsRel > globThr;
    q.flagAny = q.flagFocus || q.flagIllum || q.flagDriftJump || q.flagGlobalChange;
  });
}

// 8-connected labelling of non-NaN pixels
export function label(onset, W, H) {
  const labels = new Int32Array(W * H);
  const areas = [0];
  const stack = new Int32Array(W * H);
  let count = 0;
  for (let s = 0; s < W * H; s++) {
    if (labels[s] || onset[s] !== onset[s]) continue;
    count++; let area = 0, top = 0;
    stack[top++] = s; labels[s] = count;
    while (top) {
      const k = stack[--top]; area++;
      const x = k % W, y = (k / W) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const q = yy * W + xx;
        if (!labels[q] && onset[q] === onset[q]) { labels[q] = count; stack[top++] = q; }
      }
    }
    areas.push(area);
  }
  return { labels, count, areas };
}

// ------------------------------------------------------------------ spatial summaries
export function blobTable(res, umPerPx) {
  const { onset, onsetSign, W, H, scale } = res;
  const { labels, count } = label(onset, W, H);
  const acc = Array.from({ length: count + 1 }, () => ({ n: 0, sx: 0, sy: 0, on: [], dark: 0 }));
  for (let k = 0; k < W * H; k++) {
    const l = labels[k]; if (!l) continue;
    const a = acc[l]; a.n++; a.sx += k % W; a.sy += (k / W) | 0; a.on.push(onset[k]); if (onsetSign[k] < 0) a.dark++;
  }
  const rows = [];
  for (let l = 1; l <= count; l++) {
    const a = acc[l]; a.on.sort((x, y) => x - y);
    const r = { blob: l, x_full: a.sx / a.n / scale, y_full: a.sy / a.n / scale, area_px_full: a.n / scale / scale,
      onset_first_s: a.on[0], onset_median_s: a.on[a.on.length >> 1], contrast: a.dark / a.n > 0.5 ? "darker" : "brighter",
      darker_frac: a.dark / a.n };
    if (umPerPx) { r.x_um = r.x_full * umPerPx; r.y_um = r.y_full * umPerPx; r.area_um2 = r.area_px_full * umPerPx * umPerPx; }
    rows.push(r);
  }
  rows.sort((a, b) => a.onset_first_s - b.onset_first_s);
  return rows;
}

export function validBBox(valid, W, H) {
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (valid[y * W + x]) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return x1 < 0 ? [0, 0, W, H] : [x0, y0, x1 + 1, y1 + 1];
}

// grid over the ROI bounding box (whole field if no ROI)
export function regionCurves(res, gy, gx) {
  const { onset, valid, W, qc } = res;
  const [bx0, by0, bx1, by1] = validBBox(valid, W, res.H);
  const bw = bx1 - bx0, bh = by1 - by0;
  const out = [];
  for (let r = 0; r < gy; r++) for (let c = 0; c < gx; c++) {
    const vals = []; let nv = 0;
    for (let y = by0 + Math.floor(r * bh / gy); y < by0 + Math.floor((r + 1) * bh / gy); y++)
      for (let x = bx0 + Math.floor(c * bw / gx); x < bx0 + Math.floor((c + 1) * bw / gx); x++) {
        const k = y * W + x; if (valid[k]) nv++; if (onset[k] === onset[k]) vals.push(onset[k]);
      }
    vals.sort((a, b) => a - b);
    let j = 0;
    const y = qc.map(q => { while (j < vals.length && vals[j] <= q.t) j++; return j / Math.max(nv, 1); });
    out.push({ name: `R${r + 1}C${c + 1}`, y });
  }
  return out;
}

// plated fraction & onset vs distance from the ROI (cathode) edge
// binFull: bin width in full-res px. Returns rows per bin.
export function edgeDistanceProfile(res, binFull) {
  const { W, H, valid, onset, scale, qc } = res;
  const roi = res.params.roi;
  const inside = roi && roi.length >= 3 ? polygonMask(roi, W, H, scale) : (() => {
    const m = new Uint8Array(W * H);
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) m[y * W + x] = 1; return m; })();
  const d = distanceInside(inside, W, H);
  const bins = new Map();
  for (let k = 0; k < W * H; k++) {
    if (!valid[k]) continue;
    const b = Math.floor((d[k] / scale) / binFull);
    let e = bins.get(b); if (!e) bins.set(b, (e = { n: 0, on: [] }));
    e.n++; if (onset[k] === onset[k]) e.on.push(onset[k]);
  }
  const tEnd = qc[qc.length - 1].t;
  return [...bins.entries()].sort((a, b) => a[0] - b[0]).map(([b, e]) => {
    e.on.sort((x, y) => x - y);
    const at = (t) => { let lo = 0, hi = e.on.length; while (lo < hi) { const m = (lo + hi) >> 1; if (e.on[m] <= t) lo = m + 1; else hi = m; } return lo / e.n; };
    return { dist_full_px: (b + 0.5) * binFull, n_px: e.n, plated_frac_final: at(tEnd),
      onset_p10_s: e.on.length ? e.on[Math.floor(0.1 * (e.on.length - 1))] : NaN,
      onset_median_s: e.on.length ? e.on[e.on.length >> 1] : NaN, curve: qc.map(q => at(q.t)) };
  });
}

// dI/I map of one frame vs reference (frame viewer)
export async function changeMap(res, idx) {
  const { W, H, params: p, valid, ref, qc } = res;
  const img = await readGray(res.frames[idx].file, W, H);
  const sh = p.driftCorrect ? shiftImage(img, W, H, qc[idx].dx, qc[idx].dy) : img;
  const vi = []; for (let i = 0; i < W * H; i += 7) if (valid[i]) vi.push(i);
  const glob = percentile(sampleValid(sh, Uint32Array.from(vi)), 50);
  const filled = sh.map(v => (v === v ? v : glob));
  const sm = gaussianBlur(filled, W, H, p.blurSigma);
  const out = new Float32Array(W * H);
  for (let k = 0; k < out.length; k++) out[k] = valid[k] && sh[k] === sh[k] ? sm[k] / glob / ref[k] - 1 : NaN;
  return out;
}

// ------------------------------------------------------------------ cycler
// split one CSV line, honouring double quotes
function splitLine(l, sep) {
  const out = []; let cur = "", q = false;
  for (let i = 0; i < l.length; i++) {
    const ch = l[i];
    if (ch === '"') { if (q && l[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
    else if (ch === sep && !q) { out.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  out.push(cur.trim());
  return out;
}
const T_KEYS = ["datetime", "date", "time", "시간", "시각", "날짜"];
const V_KEYS = ["volt", "ewe", "v(", "전압", "potential"];
const I_KEYS = ["curr", "i(", "ma", "전류"];
// rows: array of arrays (strings/numbers/Dates). Finds the header row (cycler exports often have
// several metadata lines first): the first row with a time-like AND a voltage/current-like cell.
export function rowsToTable(rows) {
  const has = (r, keys) => r.some(c => typeof c === "string" && keys.some(k => c.toLowerCase().includes(k)));
  let hi = rows.findIndex((r, i) => i < 60 && has(r, T_KEYS) && (has(r, V_KEYS) || has(r, I_KEYS)));
  if (hi < 0) hi = 0;
  const header = rows[hi].map(c => String(c ?? "").trim());
  return { header, rows: rows.slice(hi + 1).filter(r => r.some(c => c !== "" && c != null)) };
}
export function parseCSV(text) {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  const probe = lines.slice(0, 60).join("\n");
  const sep = [",", "\t", ";"].map(c => [c, (probe.match(new RegExp(c === "\t" ? "\t" : c, "g")) || []).length]).sort((a, b) => b[1] - a[1])[0][0];
  return rowsToTable(lines.map(l => splitLine(l, sep)));
}

export function loadCycler(input, cols = {}) {
  const { header, rows } = typeof input === "string" ? parseCSV(input) : rowsToTable(input);
  const low = header.map(h => h.toLowerCase());
  const pick = (cands, given) => given ?? header[low.findIndex(h => cands.some(c => h.includes(c)))];
  // prefer an absolute date-time column over an elapsed "time" column
  const tc = cols.time ?? header[low.findIndex(h => h.includes("datetime") || h.includes("date") || h.includes("날짜"))] ?? pick(T_KEYS);
  const vc = pick(V_KEYS, cols.V);
  const ic = pick(I_KEYS, cols.I);
  const ti = header.indexOf(tc), vi = header.indexOf(vc), ii = header.indexOf(ic);
  const sample = rows.find(r => r[ti] !== "" && r[ti] != null)?.[ti] ?? "";
  const isDate = sample instanceof Date;
  const isNum = !isDate && sample !== "" && !isNaN(+sample);
  const parseT = s => {
    if (s instanceof Date) return s.getTime() / 1000;
    if (isNum) return +s;
    s = String(s);
    let m = /(\d{4})[-/.]\s*(\d{1,2})[-/.]\s*(\d{1,2})\.?\s*[ T]?\s*(오전|오후|AM|PM)?\s*(\d{1,2}):(\d{2}):(\d{2}(?:\.\d+)?)\s*(AM|PM)?/i.exec(s);
    if (m) {

      let hh = +m[5];
      const ap = (m[4] || m[8] || "").toUpperCase();
      if ((ap === "오후" || ap === "PM") && hh < 12) hh += 12;
      if ((ap === "오전" || ap === "AM") && hh === 12) hh = 0;
      return new Date(+m[1], +m[2] - 1, +m[3], hh, +m[6], 0).getTime() / 1000 + parseFloat(m[7]);
    }
    const h = /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(s.trim()); // elapsed hh:mm:ss
    if (h) return +h[1] * 3600 + +h[2] * 60 + parseFloat(h[3]);
    return NaN;
  };
  const absolute = isDate || (!isNum && /\d{4}[-/.]\s*\d{1,2}[-/.]\s*\d{1,2}/.test(String(sample)));
  const num = v => { if (typeof v === "number") return v; const s = String(v).trim(); return parseFloat(/^-?\d+,\d+$/.test(s) ? s.replace(",", ".") : s.replace(/,/g, "")); };
  const data = rows.map(r => ({ t: parseT(r[ti]), V: vi >= 0 ? num(r[vi]) : NaN, I: ii >= 0 ? num(r[ii]) : NaN })).filter(d => d.t === d.t);
  return { data, absolute, cols: { time: tc, V: vc, I: ic }, header };
}

export function alignCycler(cyc, imgT0, offsetS = 0) {
  const base = cyc.absolute && imgT0 ? imgT0.getTime() / 1000 : cyc.data[0].t;
  return cyc.data.map(d => ({ ...d, tImg: d.t - base + offsetS }));
}

export function onsetVsCycler(onsetTimes, cyc) {
  const d = [...cyc].sort((a, b) => a.tImg - b.tImg);
  let q = 0; const Q = d.map((p, i) => (q += i ? (p.I || 0) * (p.tImg - d[i - 1].tImg) / 3600 : 0));
  const interp = (t, key) => {
    let lo = 0, hi = d.length - 1;
    if (t <= d[0].tImg) return key === "Q" ? Q[0] : d[0][key];
    if (t >= d[hi].tImg) return key === "Q" ? Q[hi] : d[hi][key];
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (d[m].tImg <= t) lo = m; else hi = m; }
    const f = (t - d[lo].tImg) / (d[hi].tImg - d[lo].tImg);
    const a = key === "Q" ? Q[lo] : d[lo][key], b = key === "Q" ? Q[hi] : d[hi][key];
    return a + (b - a) * f;
  };
  return onsetTimes.map(t => ({ onset_s: t, V: interp(t, "V"), I: interp(t, "I"), Q_mAh: interp(t, "Q") }));
}

export function toCSV(rows) {
  if (!rows.length) return "";
  const keys = Object.keys(rows[0]);
  return keys.join(",") + "\n" + rows.map(r => keys.map(k => {
    const v = r[k]; return typeof v === "number" ? (Number.isInteger(v) ? v : +v.toPrecision(7)) : `"${String(v).replace(/"/g, '""')}"`;
  }).join(",")).join("\n");
}

// Coverage of a sub-rectangle (full-res [x0,y0,x1,y1]) from an existing result: no re-analysis.
// Returns { frac[] per qc frame, nValid, nBox, outsideFrac } where outsideFrac = share of the box not analysed.
export function zoomCoverage(res, box) {
  if (!res || !box) return null;
  const { W, H, scale, onset, valid, qc } = res;
  // grid pixels whose centres fall inside the box
  const ux0 = Math.ceil(Math.min(box[0], box[2]) * scale - 0.5), ux1 = Math.floor(Math.max(box[0], box[2]) * scale - 0.5) + 1;
  const uy0 = Math.ceil(Math.min(box[1], box[3]) * scale - 0.5), uy1 = Math.floor(Math.max(box[1], box[3]) * scale - 0.5) + 1;
  const x0 = Math.max(0, ux0), x1 = Math.min(W, ux1), y0 = Math.max(0, uy0), y1 = Math.min(H, uy1);
  const bw = Math.max(0, ux1 - ux0), bh = Math.max(0, uy1 - uy0);
  let nValid = 0; const vals = [];
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const k = y * W + x; if (!valid[k]) continue;
    nValid++; if (onset[k] === onset[k]) vals.push(onset[k]);
  }
  vals.sort((a, b) => a - b);
  let j = 0; const frac = qc.map((q) => { while (j < vals.length && vals[j] <= q.t) j++; return nValid ? j / nValid : NaN; });
  const nBox = Math.max(1, bw * bh);
  return { frac, nValid, nBox, outsideFrac: 1 - nValid / nBox };
}
