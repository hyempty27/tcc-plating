import * as tc from "./core.js";

const $ = (id) => document.getElementById(id);
const state = { frames: null, meta: null, res: null, blobs: [], cyc: null, cycAligned: null, mapMode: "onset",
  roi: loadRoi(), roiMode: null, roiTmp: [], full: null, pv: null };
function loadRoi() { try { const r = JSON.parse(localStorage.getItem("tcc_roi")); return Array.isArray(r) && r.length >= 3 ? r : null; } catch { return null; } }
function saveRoi() { try { state.roi ? localStorage.setItem("tcc_roi", JSON.stringify(state.roi)) : localStorage.removeItem("tcc_roi"); } catch {} }

// ------------------------------------------------------------------ theme helpers
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
function baseLayout(extra = {}) {
  return Object.assign({
    paper_bgcolor: "rgba(0,0,0,0)", plot_bgcolor: "rgba(0,0,0,0)",
    font: { color: css("--ink"), size: 12 }, margin: { l: 55, r: 20, t: 36, b: 45 },
    xaxis: { gridcolor: css("--line"), zerolinecolor: css("--line") },
    yaxis: { gridcolor: css("--line"), zerolinecolor: css("--line") },
    legend: { orientation: "h", y: -0.22 },
  }, extra);
}
const cfg = { responsive: true, displaylogo: false };

// turbo colormap (polynomial approx., Mikhailov 2019)
function turbo(t) {
  t = Math.min(1, Math.max(0, t));
  const r = 0.13572138 + t * (4.6153926 + t * (-42.66032258 + t * (132.13108234 + t * (-152.94239396 + t * 59.28637943))));
  const g = 0.09140261 + t * (2.19418839 + t * (4.84296658 + t * (-14.18503333 + t * (4.27729857 + t * 2.82956604))));
  const b = 0.1066733 + t * (12.64194608 + t * (-60.58204836 + t * (110.36276771 + t * (-89.90310912 + t * 27.34824973))));
  return [r, g, b].map((v) => Math.round(255 * Math.min(1, Math.max(0, v))));
}
function rdbu(v) { // v in [-1,1]; -1 red (darker), +1 blue (brighter)
  v = Math.max(-1, Math.min(1, v));
  const w = [247, 247, 247], red = [178, 24, 43], blue = [33, 102, 172];
  const c = v < 0 ? red : blue, a = Math.abs(v);
  return w.map((x, i) => Math.round(x + (c[i] - x) * a));
}
const turboCss = () => "linear-gradient(90deg," + [0, .2, .4, .6, .8, 1].map((t) => `rgb(${turbo(t)})`).join(",") + ")";
const fmtH = (s) => (s / 3600).toFixed(2) + " h";

// ------------------------------------------------------------------ params
const sliders = ["relThr", "zThr", "persist", "blurSigma"];
sliders.forEach((id) => $(id).addEventListener("input", () => { $(id + "V").textContent = (+$(id).value).toFixed(id === "persist" ? 0 : id === "relThr" ? 2 : 1); }));
function parseMasks(txt) {
  return txt.trim().split(/\n+/).map((l) => l.split(",").map(Number)).filter((a) => a.length === 4 && a.every((v) => v === v));
}
function readParams() {
  return {
    ...tc.DEFAULTS,
    downsample: +$("downsample").value, frameStep: +$("frameStep").value, nRef: +$("nRef").value,
    polarity: $("polarity").value, relThr: +$("relThr").value, zThr: +$("zThr").value,
    persist: +$("persist").value, blurSigma: +$("blurSigma").value, minBlobPx: +$("minBlobPx").value,
    driftCorrect: $("driftCorrect").checked, masks: parseMasks($("masks").value),
    roi: state.roi,
  };
}

// ------------------------------------------------------------------ folder
$("folder").addEventListener("change", async (e) => {
  const meta = tc.listFrames(e.target.files);
  if (!meta.frames.length) { $("folderInfo").textContent = "이미지 파일이 없어요."; return; }
  state.meta = meta; state.frames = meta.frames;
  const fr = meta.frames, dur = fr[fr.length - 1].t / 3600;
  const dts = fr.slice(1).map((f, i) => f.t - fr[i].t).sort((a, b) => a - b);
  const dtMed = dts.length ? dts[dts.length >> 1] : 0;
  const gaps = fr.slice(1).filter((f, i) => f.t - fr[i].t > 3 * dtMed).length;
  const folder = (fr[0].file.webkitRelativePath || "").split("/")[0];
  $("folderInfo").innerHTML = `<b>${folder}</b><br>${fr.length} frames · ${dur.toFixed(2)} h · 간격 ${dtMed.toFixed(1)} s · 시간: ${meta.tsSource === "filename" ? "파일명" : "고정 간격"}`
    + (gaps ? `<br><span style="color:var(--flag)">간격이 비정상적으로 긴 구간 ${gaps}곳</span>` : "");
  // Leica .metadata (JSON) next to each image: read pixel size automatically
  const metaFile = [...e.target.files].find((f) => /\.metadata$/i.test(f.name));
  if (metaFile) {
    try {
      const m = JSON.parse(await metaFile.text());
      const um = parseFloat(m.pix2mic);
      if (um > 0) { $("umPerPx").value = um.toFixed(4); }
      $("folderInfo").innerHTML += `<br>metadata: ${m.magnification ?? ""} · ${um > 0 ? um.toFixed(3) + " µm/px" : ""} · exposure ${m.exposure ?? "–"} · gain ${m.gain ?? "–"}`;
    } catch (err) { console.warn("metadata parse failed", err); }
  }
  $("run").disabled = false;
  await drawPreview();
});
$("masks").addEventListener("change", drawPreview);

$("previewWhich").addEventListener("change", () => { state.pv = null; drawPreview(); });

async function drawPreview() {
  if (!state.frames) return;
  const fr = $("previewWhich").value === "last" ? state.frames[state.frames.length - 1] : state.frames[0];
  if (!state.pv || state.pv.name !== fr.name) {
    state.full = await tc.imageSize(fr.file);
    state.pv = { name: fr.name, bmp: await createImageBitmap(fr.file, { resizeWidth: 960, resizeQuality: "medium" }) };
  }
  const bmp = state.pv.bmp, c = $("preview");
  c.width = bmp.width; c.height = bmp.height;
  const ctx = c.getContext("2d"); ctx.drawImage(bmp, 0, 0);
  const s = bmp.width / state.full.w;
  ctx.strokeStyle = "#ff3030"; ctx.lineWidth = 2;
  for (const [x0, y0, x1, y1] of parseMasks($("masks").value)) ctx.strokeRect(x0 * s, y0 * s, (x1 - x0) * s, (y1 - y0) * s);
  const poly = state.roiMode ? state.roiTmp : state.roi;
  if (poly && poly.length) {
    if (!state.roiMode && poly.length >= 3) { // dim outside ROI
      ctx.save(); ctx.fillStyle = "rgba(0,0,0,0.45)"; ctx.beginPath(); ctx.rect(0, 0, c.width, c.height);
      poly.forEach(([x, y], i) => (i ? ctx.lineTo(x * s, y * s) : ctx.moveTo(x * s, y * s))); ctx.closePath();
      ctx.fill("evenodd"); ctx.restore();
    }
    ctx.strokeStyle = "#ffd400"; ctx.lineWidth = 2; ctx.beginPath();
    poly.forEach(([x, y], i) => (i ? ctx.lineTo(x * s, y * s) : ctx.moveTo(x * s, y * s)));
    if (!state.roiMode) ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = "#ffd400";
    if (state.roiMode) poly.forEach(([x, y]) => { ctx.beginPath(); ctx.arc(x * s, y * s, 4, 0, 7); ctx.fill(); });
  }
  updateRoiStatus();
}

function polyArea(p) { let A = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) A += (p[j][0] + p[i][0]) * (p[j][1] - p[i][1]); return Math.abs(A / 2); }
function updateRoiStatus() {
  const um = +$("umPerPx").value || 0;
  if (state.roiMode === "poly") $("roiStatus").textContent = `그리는 중: 점 ${state.roiTmp.length}개 (첫 점 근처 클릭 또는 더블클릭으로 닫기, Esc 취소)`;
  else if (state.roiMode === "rect") $("roiStatus").textContent = "그리는 중: 드래그해서 사각형 지정 (Esc 취소)";
  else if (state.roi) {
    const A = polyArea(state.roi);
    $("roiStatus").textContent = `ROI 설정됨 (점 ${state.roi.length}개 · ${um ? (A * um * um / 1e6).toFixed(2) + " mm²" : Math.round(A) + " px²"}) · 이 영역만 분석`;
  } else $("roiStatus").textContent = "ROI 없음: 시야 전체 분석";
  $("roiDraw").classList.toggle("on", state.roiMode === "poly");
  $("roiRect").classList.toggle("on", state.roiMode === "rect");
  $("preview").classList.toggle("drawing", !!state.roiMode);
}
function toFull(ev) {
  const c = $("preview"), r = c.getBoundingClientRect(), s = c.width / state.full.w;
  return [((ev.clientX - r.left) * c.width / r.width) / s, ((ev.clientY - r.top) * c.height / r.height) / s];
}
function startRoi(mode) {
  if (!state.frames) return;
  $("setup").open = true; state.roiMode = mode; state.roiTmp = [];
  $("roiHelp").textContent = mode === "poly"
    ? "양극 경계를 따라 꼭짓점을 클릭하세요. 둥근 모서리는 점을 몇 개 더 찍으면 돼요. 첫 점 근처를 클릭하거나 더블클릭하면 닫혀요."
    : "양극 영역을 드래그해서 감싸세요.";
  drawPreview();
}
function finishRoi(poly) {
  state.roiMode = null; state.roiTmp = [];
  if (poly && poly.length >= 3) { state.roi = poly.map(([x, y]) => [Math.round(x), Math.round(y)]); saveRoi(); }
  $("roiHelp").textContent = "ROI 밖은 어둡게 표시돼요. 바꾸려면 다시 그리세요. Run analysis를 다시 누르면 이 영역만 분석해요.";
  drawPreview();
}
$("roiDraw").addEventListener("click", () => startRoi("poly"));
$("roiRect").addEventListener("click", () => startRoi("rect"));
$("roiUndo").addEventListener("click", () => { if (state.roiMode === "poly") { state.roiTmp.pop(); drawPreview(); } });
$("roiClear").addEventListener("click", () => { state.roi = null; state.roiMode = null; saveRoi(); drawPreview(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && state.roiMode) { state.roiMode = null; drawPreview(); } });
let rectStart = null;
$("preview").addEventListener("mousedown", (e) => { if (state.roiMode === "rect") rectStart = toFull(e); });
$("preview").addEventListener("mousemove", (e) => {
  if (state.roiMode === "rect" && rectStart) {
    const [x, y] = toFull(e), [x0, y0] = rectStart;
    state.roiTmp = [[x0, y0], [x, y0], [x, y], [x0, y]]; drawPreview();
  }
});
$("preview").addEventListener("mouseup", () => {
  if (state.roiMode === "rect" && rectStart) { rectStart = null; finishRoi(state.roiTmp); }
});
$("preview").addEventListener("click", (e) => {
  if (state.roiMode !== "poly") return;
  const p = toFull(e), t = state.roiTmp;
  const near = t.length >= 3 && Math.hypot(p[0] - t[0][0], p[1] - t[0][1]) < 40;
  if (near) return finishRoi(t);
  t.push(p); drawPreview();
});
$("preview").addEventListener("dblclick", () => { if (state.roiMode === "poly") finishRoi(state.roiTmp); });

function strokeRoi(ctx, scale) {
  const poly = state.res?.params.roi; if (!poly) return;
  ctx.save(); ctx.strokeStyle = "#ffd400"; ctx.lineWidth = 1.5; ctx.beginPath();
  poly.forEach(([x, y], i) => (i ? ctx.lineTo(x * scale, y * scale) : ctx.moveTo(x * scale, y * scale)));
  ctx.closePath(); ctx.stroke(); ctx.restore();
}

// ------------------------------------------------------------------ run
$("run").addEventListener("click", () => {
  const p = readParams();
  const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  const bar = $("progress").querySelector(".bar div"), txt = $("progress").querySelector("span");
  $("progress").hidden = false; $("run").disabled = true;
  const t0 = performance.now();
  worker.onmessage = async (e) => {
    const m = e.data;
    if (m.type === "progress") {
      bar.style.width = (m.f * 100).toFixed(1) + "%";
      const el = (performance.now() - t0) / 1000, eta = m.f > 0.02 ? el / m.f - el : NaN;
      txt.textContent = `${(m.f * 100).toFixed(0)}% · ${el.toFixed(0)} s 경과` + (eta === eta ? ` · 약 ${Math.ceil(eta / 60)}분 남음` : "");
    } else if (m.type === "done") {
      worker.terminate();
      bar.style.width = "100%";
      txt.textContent = `완료 (${((performance.now() - t0) / 1000).toFixed(0)} s)`;
      $("run").disabled = false;
      const res = m.res;
      res.frames = res.frameIdx.map((i) => state.frames[i]);
      state.res = res;
      window.__tccRes = res; // for debugging / automated checks
      await renderAll();
    } else {
      worker.terminate(); $("run").disabled = false;
      txt.textContent = "오류: " + m.message; console.error(m.message);
    }
  };
  worker.postMessage({ frames: state.frames, params: p });
});

// ------------------------------------------------------------------ tabs
document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("active", x === b));
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === "tab-" + b.dataset.tab));
  window.dispatchEvent(new Event("resize"));
  if (b.dataset.tab === "viewer") renderFrame();
}));
document.querySelectorAll(".seg button").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll(".seg button").forEach((x) => x.classList.toggle("active", x === b));
  state.mapMode = b.dataset.map; drawMap();
}));

// ------------------------------------------------------------------ render
function onsetRange() {
  let lo = Infinity, hi = -Infinity;
  for (const v of state.res.onset) if (v === v) { if (v < lo) lo = v; if (v > hi) hi = v; }
  return lo <= hi ? [lo, hi] : [0, 1];
}
function flaggedTimes() { return state.res.qc.filter((q) => q.flagAny).map((q) => q.t); }
function flagShapes(xs) {
  return xs.map((t) => ({ type: "line", x0: t / 3600, x1: t / 3600, yref: "paper", y0: 0, y1: 1, line: { color: "rgba(220,40,40,0.22)", width: 1 } }));
}

async function renderAll() {
  const r = state.res;
  $("setup").open = false; $("results").hidden = false;
  const um = +$("umPerPx").value || 0;
  state.blobs = tc.blobTable(r, um);
  const ft = flaggedTimes(), tol = r.params.persist * 15 * r.params.frameStep;
  state.blobs.forEach((b) => { b.onset_near_QC_flag = ft.some((t) => Math.abs(t - b.onset_first_s) <= tol); });

  const [lo] = onsetRange(), last = r.qc[r.qc.length - 1];
  const nDark = state.blobs.filter((b) => b.contrast === "darker").length;
  $("metrics").innerHTML = [
    ["Plated area (final)", (last.platedFrac * 100).toFixed(2) + " %"],
    ["Blobs (nuclei)", `${state.blobs.length}`],
    ["darker / brighter", `${nDark} / ${state.blobs.length - nDark}`],
    ["First onset", state.blobs.length ? fmtH(lo) : "–"],
    ["QC-flagged frames", r.qc.filter((q) => q.flagAny).length],
  ].map(([k, v]) => `<div class="metric"><span>${k}</span><b>${v}</b></div>`).join("");

  await drawOverview();
  drawMap();
  renderAreaPlot(); renderRegions(); renderEdge(); renderProfiles(); renderBlobs(); renderQC(); renderCycler();
  $("frameSlider").max = r.frames.length - 1; $("frameSlider").value = r.frames.length - 1;
}

function paintOnset(ctx, W, H, alpha, mode) {
  const r = state.res, [lo, hi] = onsetRange();
  const img = ctx.getImageData(0, 0, W, H), d = img.data;
  for (let k = 0; k < W * H; k++) {
    const v = r.onset[k];
    if (v !== v) { if (alpha === 1) { d[4 * k] = d[4 * k + 1] = d[4 * k + 2] = 235; d[4 * k + 3] = 255; } continue; }
    const c = mode === "sign" ? (r.onsetSign[k] < 0 ? [178, 24, 43] : [33, 102, 172]) : turbo((v - lo) / (hi - lo || 1));
    for (let j = 0; j < 3; j++) d[4 * k + j] = Math.round(d[4 * k + j] * (1 - alpha) + c[j] * alpha);
    d[4 * k + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}
function legendOnset(el) {
  const [lo, hi] = onsetRange();
  el.innerHTML = `onset ${fmtH(lo)} <div class="ramp" style="background:${turboCss()}"></div> ${fmtH(hi)}`;
}
async function drawOverview() {
  const r = state.res, c = $("ovCanvas");
  c.width = r.W; c.height = r.H;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  const bmp = await createImageBitmap(r.frames[r.frames.length - 1].file, { resizeWidth: r.W, resizeHeight: r.H });
  ctx.drawImage(bmp, 0, 0);
  paintOnset(ctx, r.W, r.H, 0.65, "onset");
  strokeRoi(ctx, r.scale);
  legendOnset($("ovLegend"));
}
function drawMap() {
  if (!state.res) return;
  const r = state.res, c = $("mapCanvas");
  c.width = r.W; c.height = r.H;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#ebebeb"; ctx.fillRect(0, 0, r.W, r.H);
  if (state.mapMode === "relmax") {
    const vals = []; for (let k = 0; k < r.relMax.length; k += 11) if (r.valid[k]) vals.push(r.relMax[k]);
    const hi = Math.max(0.01, tc.percentile(vals, 99.9));
    const img = ctx.getImageData(0, 0, r.W, r.H), d = img.data;
    for (let k = 0; k < r.W * r.H; k++) {
      if (!r.valid[k]) continue;
      const c = turbo(r.relMax[k] / hi);
      d[4 * k] = c[0]; d[4 * k + 1] = c[1]; d[4 * k + 2] = c[2]; d[4 * k + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    strokeRoi(ctx, r.scale);
    $("mapLegend").innerHTML = `max |ΔI/I| 0 <div class="ramp" style="background:${turboCss()}"></div> ${(hi * 100).toFixed(1)} % · 현재 threshold ${(r.params.relThr * 100).toFixed(0)} %`;
    return;
  }
  paintOnset(ctx, r.W, r.H, 1, state.mapMode);
  strokeRoi(ctx, r.scale);
  if (state.mapMode === "onset") legendOnset($("mapLegend"));
  else $("mapLegend").innerHTML = `<span style="color:#b2182b">■ darker</span> <span style="color:#2166ac">■ brighter</span> (onset 시점의 ΔI/I 부호)`;
}

function renderAreaPlot() {
  const q = state.res.qc, t = q.map((x) => x.t / 3600);
  Plotly.react("ovArea", [
    { x: t, y: q.map((x) => x.platedFrac * 100), name: "plated area %", line: { width: 2 } },
    { x: t, y: q.map((x) => x.hitFrac * 100), name: "instantaneous changed %", line: { dash: "dot", width: 1 } },
  ], baseLayout({ title: { text: "Plated area vs time", font: { size: 13 } }, xaxis: { title: "time (h)", gridcolor: css("--line") },
    yaxis: { title: "% of field", gridcolor: css("--line") }, shapes: flagShapes(flaggedTimes()) }), cfg);
}

function renderRegions() {
  const r = state.res, gy = +$("gy").value, gx = +$("gx").value;
  state.regions = tc.regionCurves(r, gy, gx);
  const z = []; for (let i = 0; i < gy; i++) z.push(state.regions.slice(i * gx, (i + 1) * gx).map((c) => +(c.y[c.y.length - 1] * 100).toFixed(2)));
  Plotly.react("regionGrid", [{ z, type: "heatmap", colorscale: "Blues", reversescale: true, text: z, texttemplate: "%{text}", showscale: false }],
    baseLayout({ title: { text: r.params.roi ? "Final plated % per region (ROI 범위)" : "Final plated % per region", font: { size: 13 } }, yaxis: { autorange: "reversed", showgrid: false }, xaxis: { showgrid: false } }), cfg);
  const t = r.qc.map((x) => x.t / 3600);
  Plotly.react("regionCurves", state.regions.map((c) => ({ x: t, y: c.y.map((v) => v * 100), name: c.name })),
    baseLayout({ title: { text: "Plated area vs time per region", font: { size: 13 } }, xaxis: { title: "time (h)", gridcolor: css("--line") }, yaxis: { title: "plated %", gridcolor: css("--line") } }), cfg);
}
["gy", "gx"].forEach((id) => $(id).addEventListener("change", () => state.res && renderRegions()));

function renderEdge() {
  const r = state.res, um = +$("umPerPx").value || 0, unit = um ? "µm" : "px";
  const binFull = Math.max(1, +$("edgeBin").value) / (um || 1);
  const rows = tc.edgeDistanceProfile(r, binFull).filter((b) => b.n_px >= 20);
  state.edge = rows.map(({ curve, ...x }) => ({ ...x, dist: x.dist_full_px * (um || 1) }));
  const dist = rows.map((b) => b.dist_full_px * (um || 1));
  Plotly.react("edgeFinal", [
    { x: dist, y: rows.map((b) => b.plated_frac_final * 100), name: "final plated %", mode: "lines+markers" },
    { x: dist, y: rows.map((b) => b.onset_median_s / 3600), name: "median onset (h)", yaxis: "y2", mode: "markers" },
  ], baseLayout({ title: { text: "가장자리로부터 거리별 plated %", font: { size: 13 } }, xaxis: { title: `양극 가장자리에서 거리 (${unit})`, gridcolor: css("--line") },
    yaxis: { title: "plated %", gridcolor: css("--line") }, yaxis2: { title: "onset (h)", overlaying: "y", side: "right", showgrid: false } }), cfg);
  const t = r.qc.map((q) => q.t / 3600), n = rows.length;
  const pick = n <= 6 ? rows : [0, 1, 2, Math.floor(n / 3), Math.floor(2 * n / 3), n - 1].map((i) => rows[i]);
  Plotly.react("edgeCurves", pick.map((b) => ({ x: t, y: b.curve.map((v) => v * 100), name: `${(b.dist_full_px * (um || 1)).toFixed(0)} ${unit}` })),
    baseLayout({ title: { text: "거리 구간별 plated area vs time", font: { size: 13 } }, xaxis: { title: "time (h)", gridcolor: css("--line") }, yaxis: { title: "plated %", gridcolor: css("--line") } }), cfg);
}
$("edgeBin").addEventListener("change", () => state.res && renderEdge());

function renderProfiles() {
  const r = state.res, w = +$("smooth").value, um = +$("umPerPx").value || 0;
  const sm = (a) => a.map((_, i) => { let s = 0, n = 0; for (let j = i - (w >> 1); j <= i + (w >> 1); j++) if (j >= 0 && j < a.length && a[j] === a[j]) { s += a[j]; n++; } return n ? s / n : NaN; });
  const prof = (axis) => {
    const L = axis === "x" ? r.W : r.H, frac = [], med = [];
    for (let i = 0; i < L; i++) {
      let nv = 0, np = 0; const on = [];
      const M = axis === "x" ? r.H : r.W;
      for (let j = 0; j < M; j++) {
        const k = axis === "x" ? j * r.W + i : i * r.W + j;
        if (r.valid[k]) nv++;
        if (r.onset[k] === r.onset[k]) { np++; on.push(r.onset[k]); }
      }
      on.sort((a, b) => a - b);
      frac.push(nv ? np / nv * 100 : NaN); med.push(on.length ? on[on.length >> 1] / 3600 : NaN);
    }
    const pos = frac.map((_, i) => i / r.scale * (um || 1));
    return { pos, frac: sm(frac), med };
  };
  const unit = um ? "µm" : "px (full-res)";
  for (const [axis, id] of [["x", "profX"], ["y", "profY"]]) {
    const p = prof(axis);
    Plotly.react(id, [
      { x: p.pos, y: p.frac, name: "plated %" },
      { x: p.pos, y: p.med, name: "median onset (h)", yaxis: "y2", mode: "markers", marker: { size: 3 } },
    ], baseLayout({ title: { text: `Profile along ${axis}`, font: { size: 13 } }, xaxis: { title: `${axis} (${unit})`, gridcolor: css("--line") },
      yaxis: { title: "plated %", gridcolor: css("--line") }, yaxis2: { title: "onset (h)", overlaying: "y", side: "right", showgrid: false } }), cfg);
  }
}
$("smooth").addEventListener("change", () => state.res && renderProfiles());
$("umPerPx").addEventListener("change", () => state.res && renderAll());

function table(el, rows, cols) {
  if (!rows.length) { $(el).innerHTML = `<p class="muted" style="padding:8px">없음</p>`; return; }
  cols = cols || Object.keys(rows[0]);
  const f = (v) => typeof v === "number" ? (Number.isInteger(v) ? v : v.toFixed(Math.abs(v) < 1 ? 4 : 1)) : typeof v === "boolean" ? (v ? "✔" : "") : v;
  $(el).innerHTML = `<table><thead><tr>${cols.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>` +
    rows.map((r) => `<tr>${cols.map((c) => `<td>${f(r[c])}</td>`).join("")}</tr>`).join("") + "</tbody></table>";
}
function renderBlobs() {
  const b = state.blobs;
  table("blobTable", b);
  Plotly.react("blobScatter", [{
    x: b.map((r) => r.x_full), y: b.map((r) => r.y_full), mode: "markers", text: b.map((r) => `blob ${r.blob} · ${r.contrast}`),
    marker: { size: b.map((r) => Math.max(6, Math.sqrt(r.area_px_full) / 4)), color: b.map((r) => r.onset_first_s / 3600), colorscale: "Turbo",
      colorbar: { title: "onset (h)" }, symbol: b.map((r) => (r.contrast === "darker" ? "circle" : "diamond")), line: { width: 0 } },
  }], baseLayout({ title: { text: "Nucleation sites (● darker, ◆ brighter)", font: { size: 13 } }, xaxis: { title: "x (full-res px)", range: [0, state.res.fullW], gridcolor: css("--line") },
    yaxis: { title: "y (full-res px)", range: [state.res.fullH, 0], gridcolor: css("--line"), scaleanchor: "x" } }), cfg);
}

function renderQC() {
  const q = state.res.qc, t = q.map((x) => x.t / 3600);
  const tr = (y, name, ax) => ({ x: t, y, name, xaxis: "x", yaxis: ax });
  const sh = flagShapes(flaggedTimes());
  Plotly.react("qcPlot", [
    tr(q.map((x) => x.dx), "dx", "y"), tr(q.map((x) => x.dy), "dy", "y"),
    tr(q.map((x) => x.focus), "focus", "y2"), tr(q.map((x) => x.globalI), "global I", "y3"),
    tr(q.map((x) => x.medianAbsRel), "median |ΔI/I|", "y4"), tr(q.map((x) => x.p95AbsRel), "p95 |ΔI/I|", "y4"),
  ], baseLayout({
    grid: { rows: 4, columns: 1, pattern: "coupled", roworder: "top to bottom" }, shapes: sh,
    xaxis: { title: "time (h)", gridcolor: css("--line") },
    yaxis: { title: "drift (px)", gridcolor: css("--line") }, yaxis2: { title: "focus", gridcolor: css("--line") },
    yaxis3: { title: "global I", gridcolor: css("--line") }, yaxis4: { title: "|ΔI/I|", gridcolor: css("--line") },
    legend: { orientation: "h", y: -0.06 },
  }), cfg);
  table("flagTable", q.filter((x) => x.flagAny).map((x) => ({ t_s: x.t, name: x.name, focus: x.flagFocus, illum: x.flagIllum, drift_jump: x.flagDriftJump, global_change: x.flagGlobalChange })));
  table("flagBlobTable", state.blobs.filter((b) => b.onset_near_QC_flag));
}

// ------------------------------------------------------------------ frame viewer
let frameTimer = null;
$("frameSlider").addEventListener("input", () => { clearTimeout(frameTimer); frameTimer = setTimeout(renderFrame, 120); });
async function renderFrame() {
  const r = state.res; if (!r) return;
  const i = +$("frameSlider").value, fr = r.frames[i];
  $("frameV").textContent = `${fr.name} · ${(r.qc[i].t / 3600).toFixed(3)} h`;
  const bmp = await createImageBitmap(fr.file, { resizeWidth: r.W, resizeHeight: r.H });
  const rc = $("rawCanvas"); rc.width = r.W; rc.height = r.H; rc.getContext("2d").drawImage(bmp, 0, 0);
  const rel = await tc.changeMap(r, i);
  const absv = []; for (let k = 0; k < rel.length; k += 13) if (rel[k] === rel[k]) absv.push(Math.abs(rel[k]));
  const lim = Math.max(0.05, tc.percentile(absv, 99.5));
  const c = $("relCanvas"); c.width = r.W; c.height = r.H;
  const ctx = c.getContext("2d"), img = ctx.createImageData(r.W, r.H), d = img.data, t = r.qc[i].t;
  const on = (k) => r.onset[k] === r.onset[k] && r.onset[k] <= t;
  for (let k = 0; k < rel.length; k++) {
    let col = rel[k] === rel[k] ? rdbu(rel[k] / lim) : [200, 200, 200];
    if (on(k)) { const x = k % r.W; if (!on(k - 1) || !on(k + 1) || !on(k - r.W) || !on(k + r.W) || x === 0) col = [0, 0, 0]; }
    d[4 * k] = col[0]; d[4 * k + 1] = col[1]; d[4 * k + 2] = col[2]; d[4 * k + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

// ------------------------------------------------------------------ cycler
$("cycFile").addEventListener("change", async (e) => {
  const f = e.target.files[0]; if (!f) return;
  state.cyc = tc.loadCycler(await f.text());
  const c = state.cyc.cols;
  $("cycInfo").innerHTML = `<b>${f.name}</b><br>${state.cyc.data.length} rows · time: ${c.time} · V: ${c.V ?? "–"} · I: ${c.I ?? "–"}` +
    (state.cyc.absolute ? "" : "<br>경과시간 기준이라 offset으로 시작 시점을 맞춰야 해요");
  renderCycler();
});
$("offset").addEventListener("change", renderCycler);
function renderCycler() {
  if (!state.res || !state.cyc) return;
  $("cycEmpty").hidden = true;
  const d = tc.alignCycler(state.cyc, state.meta.t0, +$("offset").value);
  const q = state.res.qc;
  Plotly.react("cycPlot", [
    { x: d.map((p) => p.tImg / 3600), y: d.map((p) => p.V), name: "V" },
    { x: q.map((p) => p.t / 3600), y: q.map((p) => p.platedFrac * 100), name: "plated %", yaxis: "y2" },
  ], baseLayout({ title: { text: "Voltage vs plated area (회색선 = nucleus onset)", font: { size: 13 } },
    xaxis: { title: "time from first image (h)", gridcolor: css("--line") }, yaxis: { title: "V", gridcolor: css("--line") },
    yaxis2: { title: "plated %", overlaying: "y", side: "right", showgrid: false },
    shapes: state.blobs.slice(0, 80).map((b) => ({ type: "line", x0: b.onset_first_s / 3600, x1: b.onset_first_s / 3600, yref: "paper", y0: 0, y1: 1, line: { color: "rgba(128,128,128,0.25)", width: 1 } })) }), cfg);
  const ov = tc.onsetVsCycler(state.blobs.map((b) => b.onset_first_s), d).map((o, i) => ({ blob: state.blobs[i].blob, contrast: state.blobs[i].contrast, ...o }));
  state.onsetCyc = ov;
  table("cycTable", ov);
}

// ------------------------------------------------------------------ export
function download(name, text, type = "text/csv") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
document.querySelectorAll("[data-dl]").forEach((b) => b.addEventListener("click", () => {
  const r = state.res; if (!r) return;
  const k = b.dataset.dl;
  if (k === "perframe") download("tcc_per_frame.csv", tc.toCSV(r.qc));
  if (k === "blobs") download("tcc_blobs.csv", tc.toCSV(state.onsetCyc ? state.blobs.map((x, i) => ({ ...x, ...state.onsetCyc[i] })) : state.blobs));
  if (k === "regions") download("tcc_regions.csv", tc.toCSV(r.qc.map((q, i) => Object.fromEntries([["t_s", q.t], ...state.regions.map((c) => [c.name, c.y[i]])]))));
  if (k === "edge") download("tcc_edge_distance.csv", tc.toCSV(state.edge || []));
  if (k === "params") download("tcc_params.json", JSON.stringify({ ...r.params, frames: r.frames.length, first: r.frames[0].name }, null, 2), "application/json");
  if (k === "onsetpng") { const a = document.createElement("a"); a.href = $("mapCanvas").toDataURL("image/png"); a.download = "tcc_onset_map.png"; a.click(); }
  if (k === "onsetcsv") {
    const rows = [];
    for (let y = 0; y < r.H; y++) rows.push(Array.from(r.onset.subarray(y * r.W, (y + 1) * r.W), (v) => (v === v ? v : "")).join(","));
    download("tcc_onset_map_s.csv", rows.join("\n"));
  }
}));
