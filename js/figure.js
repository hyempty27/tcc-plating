// Figure composer: voltage curve with the operando image at chosen areal capacities (or times)
// attached above, connected by arrows. Drawn on a canvas, exported as a high-res PNG.
import { alignCycler } from "./core.js";

const $ = (id) => document.getElementById(id);
const app = () => window.tccApp;
const COLORS = ["#1f4fd1", "#d1361f", "#1c8a4a", "#9a3fc4", "#c47a00", "#0d8b9e", "#b0306a", "#555"];

// ------------------------------------------------------------------ data
function cyclerAligned() {
  const st = app().state; if (!st.cyc) return null;
  return alignCycler(st.cyc, st.meta?.t0, app().getOffset()).sort((a, b) => a.tImg - b.tImg);
}
// returns capFn(tImg) -> mAh/cm² since charge start, and a description of how it was computed
function capacityModel(cyc) {
  const A = app(), c = A.chargeT(), t0 = c === c ? c : 0;
  const area = +$("figArea").value || 0;
  if (area > 0 && cyc && cyc.some((d) => d.I === d.I && d.I !== 0)) {
    const cum = new Float64Array(cyc.length); // ∫|I| dt from t0, mAh
    for (let i = 1; i < cyc.length; i++) {
      const a = cyc[i - 1], b = cyc[i];
      const lo = Math.max(a.tImg, t0), hi = b.tImg;
      const add = hi > lo ? Math.abs(a.I || 0) * (hi - lo) / 3600 : 0;
      cum[i] = cum[i - 1] + add;
    }
    const fn = (t) => {
      if (t <= cyc[0].tImg) return 0;
      let lo = 0, hi = cyc.length - 1;
      if (t >= cyc[hi].tImg) return cum[hi] / area;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cyc[m].tImg <= t) lo = m; else hi = m; }
      return (cum[lo] + Math.abs(cyc[lo].I || 0) * Math.max(0, t - Math.max(cyc[lo].tImg, t0)) / 3600) / area;
    };
    return { fn, how: `cycler 전류 적분 ÷ ${area} cm²` };
  }
  const j = A.jCur();
  if (j > 0) return { fn: (t) => j * Math.max(0, t - t0) / 3600, how: `j × 시간 (${j} mA/cm²)` };
  return null;
}
function vAt(cyc, t) {
  if (!cyc || !cyc.length) return NaN;
  let lo = 0, hi = cyc.length - 1;
  if (t <= cyc[0].tImg) return cyc[0].V;
  if (t >= cyc[hi].tImg) return cyc[hi].V;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cyc[m].tImg <= t) lo = m; else hi = m; }
  const f = (t - cyc[lo].tImg) / (cyc[hi].tImg - cyc[lo].tImg || 1);
  return cyc[lo].V + (cyc[hi].V - cyc[lo].V) * f;
}
function pickFrames(cap) {
  const A = app(), st = A.state, fr = st.frames, c = A.chargeT(), t0 = c === c ? c : 0;
  const unit = $("figUnit").value;
  const vals = $("figTargets").value.split(/[,;\s]+/).filter(Boolean);
  const out = [];
  for (const v of vals) {
    let target, keyOf, label;
    if (unit === "cap") {
      if (!cap) return { error: "면용량을 계산하려면 전극 면적(cycler 전류 적분) 또는 왼쪽의 전류밀도 j가 필요해요." };
      target = +v; keyOf = (f) => cap.fn(f.t); label = `${(+v).toString()} mAh/cm²`;
    } else if (unit === "h") {
      target = +v * 3600; keyOf = (f) => f.t - t0; label = `${v} h`;
    } else {
      const m = /^(\d{1,2}):?(\d{2}):?(\d{2})?$/.exec(v); if (!m || !st.meta?.t0) continue;
      const base = st.meta.t0; let d = new Date(base.getFullYear(), base.getMonth(), base.getDate(), +m[1], +m[2], +(m[3] || 0));
      if (d < base - 60000) d = new Date(d.getTime() + 86400000);
      target = (d - base) / 1000; keyOf = (f) => f.t; label = v;
    }
    if (!(target === target)) continue;
    let best = null, bd = Infinity;
    for (const f of fr) {
      if (unit !== "clock" && f.t < t0 - 1) continue;
      const d = Math.abs(keyOf(f) - target); if (d < bd) { bd = d; best = f; }
    }
    if (best) out.push({ f: best, label, target, actual: keyOf(best) });
  }
  return { list: out };
}

// ------------------------------------------------------------------ drawing
function niceTicks(lo, hi, n = 6) {
  const span = hi - lo || 1, step0 = span / n, mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => span / s <= n) || 10 * mag;
  const out = []; for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}
function cropRect() {
  const st = app().state, full = st.full || { w: 3840, h: 2160 };
  const b = app().cropBox($("figCrop").value);
  if (b) return { sx: b[0], sy: b[1], sw: b[2] - b[0], sh: b[3] - b[1] };
  return { sx: 0, sy: 0, sw: full.w, sh: full.h };
}
async function thumb(f, cr, w, h) {
  const bmp = await createImageBitmap(f.file, cr.sx, cr.sy, cr.sw, cr.sh, { resizeWidth: Math.round(w), resizeHeight: Math.round(h), resizeQuality: "high" });
  const c = new OffscreenCanvas(Math.round(w), Math.round(h)), ctx = c.getContext("2d");
  ctx.drawImage(bmp, 0, 0); bmp.close();
  const r = app().state.res;
  if ($("figLayer").value === "onset" && r) {
    const L = new OffscreenCanvas(r.W, r.H), lc = L.getContext("2d"), img = lc.createImageData(r.W, r.H), d = img.data;
    for (let k = 0; k < r.W * r.H; k++) {
      const v = r.onset[k]; if (!(v === v && v <= f.t)) continue;
      const dark = r.onsetSign[k] < 0;
      d[4 * k] = dark ? 255 : 40; d[4 * k + 1] = dark ? 60 : 140; d[4 * k + 2] = dark ? 40 : 255; d[4 * k + 3] = 140;
    }
    lc.putImageData(img, 0, 0);
    ctx.drawImage(L, cr.sx * r.scale, cr.sy * r.scale, cr.sw * r.scale, cr.sh * r.scale, 0, 0, c.width, c.height);
  }
  const um = app().getUm();
  if ($("figBar").checked && um) {
    const umPerPx = um * cr.sw / c.width, avail = umPerPx * c.width * 0.3;
    const bar = [10, 20, 50, 100, 200, 250, 500, 1000, 2000].filter((v) => v <= avail).pop() || 10, px = bar / umPerPx;
    const fs = Math.max(10, Math.round(c.width / 18));
    ctx.fillStyle = "rgba(0,0,0,.55)"; ctx.fillRect(c.width - px - fs * 1.4, c.height - fs * 2.2, px + fs, fs * 1.9);
    ctx.fillStyle = "#fff"; ctx.fillRect(c.width - px - fs * 0.9, c.height - fs * 0.75, px, Math.max(2, fs / 5));
    ctx.font = `600 ${Math.round(fs * 0.75)}px system-ui, sans-serif`; ctx.textAlign = "center"; ctx.textBaseline = "bottom";
    ctx.fillText(bar >= 1000 ? `${bar / 1000} mm` : `${bar} µm`, c.width - px / 2 - fs * 0.9, c.height - fs * 0.9);
  }
  return c;
}

async function render(scale = 1) {
  const st = app().state, A = app();
  const cyc = cyclerAligned(), cap = capacityModel(cyc);
  const pick = pickFrames(cap);
  if (pick.error) { $("figInfo").textContent = pick.error; return null; }
  const items = pick.list; if (!items.length) { $("figInfo").textContent = "값에 해당하는 사진을 못 찾았어요."; return null; }
  const c = A.chargeT(), t0 = c === c ? c : 0, xMode = $("figX").value;
  const xOf = (t) => (xMode === "cap" ? (cap ? cap.fn(t) : NaN) : xMode === "first" ? t / 3600 : (t - t0) / 3600);
  const xLabel = xMode === "cap" ? "Areal capacity (mAh cm⁻²)" : xMode === "first" ? "Time (h)" : "Time (h)";

  // layout (CSS px; multiplied by scale for export)
  const W = 1200, n = items.length, cr = cropRect(), ar = cr.sh / cr.sw;
  const pad = 70, gap = 14, tw = Math.min(260, (W - pad - 30 - gap * (n - 1)) / n), th = tw * ar;
  const thumbTop = 20, thumbBot = thumbTop + th, labelH = 40, plotTop = thumbBot + labelH + 40, plotH = 360, H = plotTop + plotH + 70;
  const cv = $("figCanvas"); cv.width = W * scale; cv.height = H * scale;
  const ctx = cv.getContext("2d"); ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H);

  // voltage data range
  let pts = (cyc || []).filter((d) => d.V === d.V);
  if (!$("figWholeV").checked && c === c) pts = pts.filter((d) => d.tImg >= t0 - 60);
  const px0 = pad, px1 = W - 30, py0 = plotTop, py1 = plotTop + plotH;
  let xmin = 0, xmax = -Infinity, vmin = Infinity, vmax = -Infinity;
  for (const d of pts) { const x = xOf(d.tImg); if (x === x) { if (x < xmin) xmin = x; if (x > xmax) xmax = x; } if (d.V < vmin) vmin = d.V; if (d.V > vmax) vmax = d.V; }
  for (const it of items) { const x = xOf(it.f.t); if (x === x && x > xmax) xmax = x; }
  if (!(xmax > xmin)) xmax = xmin + 1;
  const vs = pts, vpad = (vmax - vmin) * 0.08 || 0.1;
  const ylo = vs.length ? vmin - vpad : 0, yhi = vs.length ? vmax + vpad : 1;
  const X = (x) => px0 + (x - xmin) / (xmax - xmin || 1) * (px1 - px0), Y = (v) => py1 - (v - ylo) / (yhi - ylo || 1) * (py1 - py0);

  // axes
  ctx.strokeStyle = "#222"; ctx.lineWidth = 1.2; ctx.strokeRect(px0, py0, px1 - px0, py1 - py0);
  ctx.font = "15px Arial, sans-serif"; ctx.fillStyle = "#222";
  ctx.textAlign = "center"; ctx.textBaseline = "top";
  for (const t of niceTicks(xmin, xmax)) { ctx.beginPath(); ctx.moveTo(X(t), py1); ctx.lineTo(X(t), py1 + 6); ctx.stroke(); ctx.fillText(String(t), X(t), py1 + 9); }
  ctx.textAlign = "right"; ctx.textBaseline = "middle";
  for (const v of niceTicks(ylo, yhi, 5)) { ctx.beginPath(); ctx.moveTo(px0 - 6, Y(v)); ctx.lineTo(px0, Y(v)); ctx.stroke(); ctx.fillText(String(v), px0 - 9, Y(v)); }
  ctx.font = "17px Arial, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "alphabetic";
  ctx.fillText(xLabel, (px0 + px1) / 2, H - 16);
  ctx.save(); ctx.translate(20, (py0 + py1) / 2); ctx.rotate(-Math.PI / 2); ctx.fillText("Voltage (V)", 0, 0); ctx.restore();

  // curve
  if (pts.length) {
    ctx.save(); ctx.beginPath(); ctx.rect(px0, py0, px1 - px0, py1 - py0); ctx.clip();
    ctx.strokeStyle = "#1f2a8a"; ctx.lineWidth = 2; ctx.beginPath();
    let started = false;
    for (const d of pts) { const x = xOf(d.tImg); if (!(x === x)) continue; if (!started) { ctx.moveTo(X(x), Y(d.V)); started = true; } else ctx.lineTo(X(x), Y(d.V)); }
    ctx.stroke(); ctx.restore();
  } else {
    ctx.fillStyle = "#999"; ctx.textAlign = "center"; ctx.fillText("cycler 파일을 올리면 전압 곡선이 그려져요", (px0 + px1) / 2, (py0 + py1) / 2);
  }

  // thumbnails + arrows
  const totalW = n * tw + (n - 1) * gap, startX = px0 + ((px1 - px0) - totalW) / 2;
  const rows = [];
  for (let i = 0; i < n; i++) {
    const it = items[i], col = COLORS[i % COLORS.length];
    const x = startX + i * (tw + gap);
    ctx.drawImage(await thumb(it.f, cr, tw * scale, th * scale), x, thumbTop, tw, th);
    ctx.strokeStyle = col; ctx.lineWidth = 2.5; ctx.strokeRect(x, thumbTop, tw, th);
    const tc = it.f.t - t0, capv = cap ? cap.fn(it.f.t) : NaN;
    ctx.fillStyle = col; ctx.font = "bold 15px Arial, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "top";
    ctx.fillText(it.label, x + tw / 2, thumbBot + 6);
    ctx.fillStyle = "#555"; ctx.font = "13px Arial, sans-serif";
    ctx.fillText(`${(tc / 3600).toFixed(2)} h${capv === capv && $("figUnit").value !== "cap" ? ` · ${capv.toFixed(2)} mAh/cm²` : ""}`, x + tw / 2, thumbBot + 24);
    // arrow from curve point to thumbnail
    const xv = xOf(it.f.t), vv = vAt(cyc, it.f.t);
    if (xv === xv && vv === vv) {
      const ax = X(xv), ay = Y(vv), bx = x + tw / 2, by = thumbBot + labelH + 2;
      ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(ax, ay - 6); ctx.lineTo(ax, by + 18); ctx.lineTo(bx, by + 8); ctx.lineTo(bx, by); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(bx, by - 2); ctx.lineTo(bx - 5, by + 8); ctx.lineTo(bx + 5, by + 8); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.arc(ax, ay, 4.5, 0, 7); ctx.fill();
    }
    rows.push({ value: it.label, photo: it.f.name, t_charge_h: +(tc / 3600).toFixed(3), cap: capv === capv ? +capv.toFixed(3) : null, V: +vv.toFixed?.(4) });
  }
  $("figInfo").textContent = `${n}장 · 면용량: ${cap ? cap.how : "계산 안 됨"}` + (st.cyc ? "" : " · cycler 파일 없음");
  window.__tccFig = rows;
  return cv;
}

// ------------------------------------------------------------------ wiring
function ready() {
  const st = app()?.state;
  const ok = !!st?.frames;
  $("figDraw").disabled = $("figPng").disabled = !ok;
  $("figStatus").textContent = !ok ? "사진 폴더와 cycler 파일이 필요해요" : st.cyc ? "준비됨" : "cycler 파일을 올리면 전압 곡선이 같이 그려져요";
}
let busy = false;
async function draw() { if (busy) return; busy = true; try { await render(1); } finally { busy = false; } }
$("figDraw").addEventListener("click", draw);
$("figPng").addEventListener("click", async () => {
  const cv = await render(3); if (!cv) return;
  cv.toBlob((b) => {
    const a = document.createElement("a"); a.href = URL.createObjectURL(b);
    a.download = `TCC_figure_${(app().state.frames[0].name || "").replace(/\.jpe?g$/i, "").replace(/\s+/g, "_")}.png`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    render(1);
  }, "image/png");
});
["figTargets", "figUnit", "figArea", "figX", "figLayer", "figCrop", "figBar", "figWholeV"].forEach((id) =>
  $(id).addEventListener("change", () => { if ($("figure").open && app()?.state.frames) draw(); }));
window.addEventListener("tcc:zoom", () => { const z = app().state.zoom; if (z && $("figCrop").value === "none") $("figCrop").value = "zoom"; if (!z && $("figCrop").value === "zoom") $("figCrop").value = "none"; });
for (const ev of ["tcc:frames", "tcc:cycler", "tcc:result", "tcc:zoom"]) window.addEventListener(ev, () => { ready(); if ($("figure").open && app()?.state.frames) draw(); });
$("figure").addEventListener("toggle", () => { ready(); if ($("figure").open && app()?.state.frames) draw(); });
try { const s = JSON.parse(localStorage.getItem("tcc_fig") || "{}"); if (s.t) $("figTargets").value = s.t; if (s.a) $("figArea").value = s.a; } catch {}
["figTargets", "figArea"].forEach((id) => $(id).addEventListener("change", () => {
  try { localStorage.setItem("tcc_fig", JSON.stringify({ t: $("figTargets").value, a: $("figArea").value })); } catch {}
}));
