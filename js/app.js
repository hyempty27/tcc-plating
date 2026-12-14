import * as tc from "./core.js";

const $ = (id) => document.getElementById(id);
const state = { frames: null, meta: null, res: null, blobs: [], cyc: null, cycAligned: null, mapMode: "onset",
  roi: loadRoi(), roiMode: null, roiTmp: [], full: null, pv: null, zoom: loadZoom(), zcov: null };
function loadRoi() { try { const r = JSON.parse(localStorage.getItem("tcc_roi")); return Array.isArray(r) && r.length >= 3 ? r : null; } catch { return null; } }
function loadZoom() { try { const z = JSON.parse(localStorage.getItem("tcc_zoom")); return Array.isArray(z) && z.length === 4 ? z : null; } catch { return null; } }
function saveZoom() { try { state.zoom ? localStorage.setItem("tcc_zoom", JSON.stringify(state.zoom)) : localStorage.removeItem("tcc_zoom"); } catch {} }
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
    refEndT: $("refAtCharge").checked && chargeT() === chargeT() ? chargeT() : null,
  };
}

// ------------------------------------------------------------------ charge reference
const pad = (n) => String(n).padStart(2, "0");
const fmtClock = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
function parseClock(txt) { // -> seconds from first image, NaN if not possible
  const t0 = state.meta?.t0; if (!t0 || !txt) return NaN;
  txt = txt.trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})[ T_]+(\d{1,2}):?(\d{2}):?(\d{2})?$/.exec(txt);
  if (m) return (new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) - t0) / 1000;
  m = /^(\d{1,2}):?(\d{2}):?(\d{2})?$/.exec(txt);
  if (m) {
    let d = new Date(t0.getFullYear(), t0.getMonth(), t0.getDate(), +m[1], +m[2], +(m[3] || 0));
    if (d < t0 - 60000) d = new Date(d.getTime() + 86400000); // next day
    return (d - t0) / 1000;
  }
  return NaN;
}
function chargeT() { return parseClock($("chargeStart").value); }
const jCur = () => Math.max(0, +$("jCurrent").value || 0);
function frameDerived(i) { // for analysed frame i
  const r = state.res, t = r.qc[i].t, c = chargeT();
  const tc = c === c ? t - c : t;
  return { t, tc, cap: jCur() * Math.max(0, tc) / 3600, clock: state.meta.t0 ? new Date(state.meta.t0.getTime() + t * 1000) : null };
}
function updateChargeInfo() {
  const c = chargeT(), el = $("chargeInfo");
  try { localStorage.setItem("tcc_charge", JSON.stringify({ s: $("chargeStart").value, j: $("jCurrent").value, rest: $("restH").value })); } catch {}
  if (!state.frames) { el.textContent = ""; return; }
  if (!state.meta.t0) { el.textContent = "파일명에 시각이 없어서 charge 시각을 쓸 수 없어요."; return; }
  if ($("chargeStart").value && c !== c) { el.innerHTML = `<span style="color:var(--flag)">시각 형식을 못 읽었어요</span>`; return; }
  if (c !== c) { el.textContent = "비워두면 첫 장부터 reference로 써요."; return; }
  const before = state.frames.filter((f) => f.t < c).length, n = +$("nRef").value, step = +$("frameStep").value;
  const nb = Math.floor(before / step);
  const refTxt = $("refAtCharge").checked
    ? (nb >= n ? `reference: charge 직전 ${n}장 (${(n * 15 * step / 60).toFixed(0)} min)` : `<span style="color:var(--flag)">charge 전 frame이 ${nb}장뿐이라 첫 장부터 reference로 써요</span>`)
    : "reference: 첫 장부터";
  el.innerHTML = `charge 시작 = ${before + 1}번째 사진 (${(c / 3600).toFixed(2)} h)<br>rest 구간 ${before}장 · ${refTxt}`;
}
["chargeStart", "jCurrent", "refAtCharge", "nRef", "frameStep"].forEach((id) => $(id).addEventListener("change", () => { updateChargeInfo(); if (state.res) { renderFrame(); renderCov(); } }));
$("chargeStart").addEventListener("input", updateChargeInfo);
$("fillCharge").addEventListener("click", () => {
  if (!state.meta?.t0) return;
  $("chargeStart").value = fmtClock(new Date(state.meta.t0.getTime() + (+$("restH").value || 0) * 3600000));
  updateChargeInfo(); if (state.res) { renderFrame(); renderCov(); }
});
try { const c = JSON.parse(localStorage.getItem("tcc_charge")); if (c) { $("jCurrent").value = c.j ?? 0; $("restH").value = c.rest ?? 6; } } catch {}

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
  updateChargeInfo();
  window.dispatchEvent(new Event("tcc:frames"));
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
  const drawingRoi = state.roiMode === "poly" || state.roiMode === "rect";
  const poly = drawingRoi ? state.roiTmp : state.roi;
  if (poly && poly.length) {
    if (!drawingRoi && poly.length >= 3) { // dim outside ROI
      ctx.save(); ctx.fillStyle = "rgba(0,0,0,0.45)"; ctx.beginPath(); ctx.rect(0, 0, c.width, c.height);
      poly.forEach(([x, y], i) => (i ? ctx.lineTo(x * s, y * s) : ctx.moveTo(x * s, y * s))); ctx.closePath();
      ctx.fill("evenodd"); ctx.restore();
    }
    ctx.strokeStyle = "#ffd400"; ctx.lineWidth = 2; ctx.beginPath();
    poly.forEach(([x, y], i) => (i ? ctx.lineTo(x * s, y * s) : ctx.moveTo(x * s, y * s)));
    if (!drawingRoi) ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = "#ffd400";
    if (drawingRoi) poly.forEach(([x, y]) => { ctx.beginPath(); ctx.arc(x * s, y * s, 4, 0, 7); ctx.fill(); });
  }
  const zb = state.roiMode === "zoom" ? (state.roiTmp.length === 4 ? [...state.roiTmp[0], ...state.roiTmp[2]] : null) : state.zoom;
  if (zb) strokeZoomBox(ctx, zb, s, 2.5);
  updateRoiStatus();
}

function polyArea(p) { let A = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) A += (p[j][0] + p[i][0]) * (p[j][1] - p[i][1]); return Math.abs(A / 2); }
function updateRoiStatus() {
  const um = +$("umPerPx").value || 0;
  if (state.roiMode === "poly") $("roiStatus").textContent = `그리는 중: 점 ${state.roiTmp.length}개 (첫 점 근처 클릭 또는 더블클릭으로 닫기, Esc 취소)`;
  else if (state.roiMode === "rect") $("roiStatus").textContent = "그리는 중: 드래그해서 사각형 지정 (Esc 취소)";
  else if (state.roiMode === "zoom") $("roiStatus").textContent = "확대 영역 그리는 중: 드래그해서 사각형 지정 (Esc 취소)";
  else if (state.roi) {
    const A = polyArea(state.roi);
    $("roiStatus").textContent = `ROI 설정됨 (점 ${state.roi.length}개 · ${um ? (A * um * um / 1e6).toFixed(2) + " mm²" : Math.round(A) + " px²"}) · 이 영역만 분석`;
  } else $("roiStatus").textContent = "ROI 없음: 시야 전체 분석";
  $("roiDraw").classList.toggle("on", state.roiMode === "poly");
  $("roiRect").classList.toggle("on", state.roiMode === "rect");
  $("zoomRect").classList.toggle("on", state.roiMode === "zoom");
  updateZoomStatus();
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
    : mode === "zoom" ? "확대해서 볼 부분을 드래그하세요. 분석 결과는 그대로 두고 이 영역의 coverage만 다시 계산해요."
    : "양극 영역을 드래그해서 감싸세요.";
  drawPreview();
}
function finishRoi(poly) {
  const mode = state.roiMode;
  state.roiMode = null; state.roiTmp = [];
  if (mode === "zoom") {
    if (poly && poly.length === 4) {
      const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
      const z = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(Math.round);
      if (z[2] - z[0] >= 8 && z[3] - z[1] >= 8) { state.zoom = z; saveZoom(); }
    }
    $("roiHelp").textContent = "확대 영역(하늘색)은 보기·영상·figure 자르기와 coverage 계산에만 쓰여요. Run analysis를 다시 할 필요 없어요.";
    drawPreview(); updateZoom(); return;
  }
  if (poly && poly.length >= 3) { state.roi = poly.map(([x, y]) => [Math.round(x), Math.round(y)]); saveRoi(); }
  $("roiHelp").textContent = "ROI 밖은 어둡게 표시돼요. 바꾸려면 다시 그리세요. Run analysis를 다시 누르면 이 영역만 분석해요.";
  drawPreview();
}
$("roiDraw").addEventListener("click", () => startRoi("poly"));
$("roiRect").addEventListener("click", () => startRoi("rect"));
$("roiUndo").addEventListener("click", () => { if (state.roiMode === "poly") { state.roiTmp.pop(); drawPreview(); } });
$("zoomRect").addEventListener("click", () => startRoi("zoom"));
$("zoomClear").addEventListener("click", () => { state.zoom = null; if (state.roiMode === "zoom") state.roiMode = null; saveZoom(); drawPreview(); updateZoom(); });
$("roiClear").addEventListener("click", () => { state.roi = null; state.roiMode = null; saveRoi(); drawPreview(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && state.roiMode) { state.roiMode = null; drawPreview(); } });
let rectStart = null;
$("preview").addEventListener("mousedown", (e) => { if (state.roiMode === "rect" || state.roiMode === "zoom") rectStart = toFull(e); });
$("preview").addEventListener("mousemove", (e) => {
  if ((state.roiMode === "rect" || state.roiMode === "zoom") && rectStart) {
    const [x, y] = toFull(e), [x0, y0] = rectStart;
    state.roiTmp = [[x0, y0], [x, y0], [x, y], [x0, y]]; drawPreview();
  }
});
$("preview").addEventListener("mouseup", () => {
  if ((state.roiMode === "rect" || state.roiMode === "zoom") && rectStart) { rectStart = null; finishRoi(state.roiTmp); }
});
$("preview").addEventListener("click", (e) => {
  if (state.roiMode !== "poly") return;
  const p = toFull(e), t = state.roiTmp;
  const near = t.length >= 3 && Math.hypot(p[0] - t[0][0], p[1] - t[0][1]) < 40;
  if (near) return finishRoi(t);
  t.push(p); drawPreview();
});
$("preview").addEventListener("dblclick", () => { if (state.roiMode === "poly") finishRoi(state.roiTmp); });

function strokeZoomBox(ctx, z, s, lw = 1.5) {
  ctx.save(); ctx.strokeStyle = "#18b4d8"; ctx.lineWidth = lw; ctx.setLineDash([8, 4]);
  ctx.strokeRect(Math.min(z[0], z[2]) * s, Math.min(z[1], z[3]) * s, Math.abs(z[2] - z[0]) * s, Math.abs(z[3] - z[1]) * s); ctx.restore();
}
function updateZoomStatus() {
  const z = state.zoom, um = +$("umPerPx").value || 0, el = $("zoomStatus");
  if (!z) { el.textContent = "확대 영역 없음 · 노란 선 = 분석 ROI(바꾸면 다시 Run), 하늘색 점선 = 확대 영역(바꿔도 다시 Run 필요 없음)"; el.style.color = ""; return; }
  const w = z[2] - z[0], h = z[3] - z[1];
  let t = `확대 영역 ${w}×${h} px` + (um ? ` (${(w * um / 1000).toFixed(2)}×${(h * um / 1000).toFixed(2)} mm)` : "");
  const zc = state.zcov; let warn = false;
  if (zc) {
    const f = zc.frac[zc.frac.length - 1];
    t += ` · 최종 coverage ${f === f ? (f * 100).toFixed(2) + " %" : "–"}`;
    if (zc.outsideFrac > 0.02) { warn = true; t += ` · 주의: 영역의 ${(zc.outsideFrac * 100).toFixed(0)}%가 분석 ROI/마스크 밖이라 coverage 계산에서 빠져요`; }
  } else if (state.res) t += " · coverage 계산 불가";
  else t += " · 분석 후 coverage가 계산돼요";
  el.textContent = t; el.style.color = warn ? "var(--flag)" : "";
}
function updateZoom() {
  state.zcov = state.res && state.zoom ? tc.zoomCoverage(state.res, state.zoom) : null;
  if (state.zcov && !state.zcov.nValid) state.zcov = null;
  updateZoomStatus();
  if (state.res) { renderMetrics(); renderFrame(); renderCov(); drawMap(); }
  window.dispatchEvent(new Event("tcc:zoom"));
}
function strokeRoi(ctx, scale) {
  if (state.zoom) strokeZoomBox(ctx, state.zoom, scale);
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
      window.dispatchEvent(new Event("tcc:result"));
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

  state.zcov = state.zoom ? tc.zoomCoverage(r, state.zoom) : null;
  if (state.zcov && !state.zcov.nValid) state.zcov = null;
  updateZoomStatus();
  renderMetrics();

  await drawOverview();
  drawMap();
  renderAreaPlot(); renderRegions(); renderEdge(); renderProfiles(); renderBlobs(); renderQC(); renderCycler();
  $("frameSlider").max = r.frames.length - 1; $("frameSlider").value = r.frames.length - 1;
  renderCov();
}

function renderMetrics() {
  const r = state.res; if (!r) return;
  const [lo] = onsetRange(), last = r.qc[r.qc.length - 1], zc = state.zcov;
  const nDark = state.blobs.filter((b) => b.contrast === "darker").length;
  $("metrics").innerHTML = [
    ["Plated area (final)", (last.platedFrac * 100).toFixed(2) + " %"],
    ...(zc ? [["확대 영역 coverage (final)", (zc.frac[zc.frac.length - 1] * 100).toFixed(2) + " %"]] : []),
    ["Blobs (nuclei)", `${state.blobs.length}`],
    ["darker / brighter", `${nDark} / ${state.blobs.length - nDark}`],
    ["First onset", state.blobs.length ? fmtH(lo) : "–"],
    ["QC-flagged frames", r.qc.filter((q) => q.flagAny).length],
  ].map(([k, v]) => `<div class="metric"><span>${k}</span><b>${v}</b></div>`).join("");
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
function goFrame(i) {
  const r = state.res; if (!r) return;
  $("frameSlider").value = Math.max(0, Math.min(r.frames.length - 1, Math.round(i)));
  clearTimeout(frameTimer); frameTimer = setTimeout(renderFrame, 60);
}
document.querySelectorAll("[data-step]").forEach((b) => b.addEventListener("click", () => {
  const s = +b.dataset.step, fs = state.res?.params.frameStep || 1;
  goFrame(+$("frameSlider").value + (Math.round(s / fs) || Math.sign(s)));
}));
document.addEventListener("keydown", (e) => {
  if (!$("tab-viewer").classList.contains("active") || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName) && document.activeElement.id !== "frameSlider") return;
  if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); goFrame(+$("frameSlider").value + (e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? 4 : 1)); }
});
function nearestIdx(fn, target) {
  const r = state.res; let best = 0, bd = Infinity;
  for (let i = 0; i < r.qc.length; i++) { const d = Math.abs(fn(i) - target); if (d < bd) { bd = d; best = i; } }
  return best;
}
$("gotoBtn").addEventListener("click", () => {
  const r = state.res; if (!r) return;
  const kind = $("gotoKind").value, v = $("gotoVal").value.trim();
  if (kind === "charge_min") goFrame(nearestIdx((i) => frameDerived(i).tc / 60, +v));
  if (kind === "cap") { if (!jCur()) { $("gotoVal").value = "전류밀도를 먼저 입력하세요"; return; } goFrame(nearestIdx((i) => frameDerived(i).cap, +v)); }
  if (kind === "clock") { const t = parseClock(v); if (t === t) goFrame(nearestIdx((i) => r.qc[i].t, t)); }
  if (kind === "cov") { const i = r.qc.findIndex((q) => q.platedFrac * 100 >= +v); goFrame(i < 0 ? r.qc.length - 1 : i); }
});
$("gotoVal").addEventListener("keydown", (e) => { if (e.key === "Enter") $("gotoBtn").click(); });
$("gotoCharge").addEventListener("click", () => { const c = chargeT(); if (state.res && c === c) goFrame(nearestIdx((i) => state.res.qc[i].t, c)); });

async function renderFrame() {
  const r = state.res; if (!r) return;
  const i = +$("frameSlider").value, fr = r.frames[i], q = r.qc[i], d = frameDerived(i);
  const prev = i > 0 ? r.qc[i - 1].platedFrac : q.platedFrac;
  const hasC = chargeT() === chargeT();
  $("frameInfo").innerHTML = [
    ["사진", fr.name.replace(/\.jpe?g$/i, "")],
    [hasC ? "charge 후" : "첫 장부터", `${d.tc < 0 ? "−" : ""}${Math.floor(Math.abs(d.tc) / 3600)}h ${pad(Math.floor(Math.abs(d.tc) % 3600 / 60))}m ${pad(Math.round(Math.abs(d.tc) % 60))}s`],
    ["면용량", jCur() ? `${d.cap.toFixed(3)} mAh/cm²` : "j 입력 필요"],
    ["coverage (누적)", `${(q.platedFrac * 100).toFixed(2)} %`],
    ["이 frame 변화 영역", q.hitFrac === q.hitFrac ? `${(q.hitFrac * 100).toFixed(2)} %` : "reference"],
    ["Δcoverage (직전 대비)", `${((q.platedFrac - prev) * 100).toFixed(3)} %p`],
    ...(state.zcov ? [["확대 영역 coverage", `${(state.zcov.frac[i] * 100).toFixed(2)} %`]] : []),
  ].map(([k, v]) => `<div class="metric"><span>${k}</span><b>${v}</b></div>`).join("") + (q.flagAny ? `<div class="metric" style="border-color:var(--flag)"><span>QC flag</span><b style="color:var(--flag)">${["flagFocus", "flagIllum", "flagDriftJump", "flagGlobalChange"].filter((k) => q[k]).map((k) => k.slice(4)).join(", ")}</b></div>` : "");
  markCov(i);
  const bmp = await createImageBitmap(fr.file, { resizeWidth: r.W, resizeHeight: r.H });
  const rc = $("rawCanvas"); rc.width = r.W; rc.height = r.H; rc.getContext("2d").drawImage(bmp, 0, 0); strokeRoi(rc.getContext("2d"), r.scale);
  const rel = await tc.changeMap(r, i);
  const absv = []; for (let k = 0; k < rel.length; k += 13) if (rel[k] === rel[k]) absv.push(Math.abs(rel[k]));
  const lim = Math.max(0.05, tc.percentile(absv, 99.5));
  const c = $("relCanvas"); c.width = r.W; c.height = r.H;
  const ctx = c.getContext("2d"), img = ctx.createImageData(r.W, r.H), dd = img.data, t = q.t;
  const on = (k) => r.onset[k] === r.onset[k] && r.onset[k] <= t;
  for (let k = 0; k < rel.length; k++) {
    let col = rel[k] === rel[k] ? rdbu(rel[k] / lim) : [200, 200, 200];
    if (on(k)) { const x = k % r.W; if (!on(k - 1) || !on(k + 1) || !on(k - r.W) || !on(k + r.W) || x === 0) col = [0, 0, 0]; }
    dd[4 * k] = col[0]; dd[4 * k + 1] = col[1]; dd[4 * k + 2] = col[2]; dd[4 * k + 3] = 255;
  }
  ctx.putImageData(img, 0, 0); strokeRoi(ctx, r.scale);
}

function covX(i) {
  const k = $("covX").value, d = frameDerived(i);
  return k === "cap" ? d.cap : k === "charge" ? d.tc / 3600 : d.t / 3600;
}
function renderCov() {
  const r = state.res; if (!r) return;
  const idx = r.qc.map((_, i) => i), x = idx.map(covX), k = $("covX").value;
  const xt = k === "cap" ? "면용량 (mAh/cm²)" + (jCur() ? "" : " · j 입력 필요") : k === "charge" ? (chargeT() === chargeT() ? "charge 후 시간 (h)" : "첫 장부터 시간 (h)") : "첫 장부터 시간 (h)";
  const c = chargeT();
  const shapes = c === c && k !== "cap" ? [{ type: "line", x0: k === "charge" ? 0 : c / 3600, x1: k === "charge" ? 0 : c / 3600, yref: "paper", y0: 0, y1: 1, line: { color: "rgba(40,160,80,.7)", width: 1.5, dash: "dash" } }] : [];
  Plotly.react("covPlot", [
    { x, y: r.qc.map((q) => q.platedFrac * 100), name: "coverage 누적 (%)", line: { width: 2 } },
    { x, y: r.qc.map((q) => q.hitFrac * 100), name: "이 frame 변화 영역 (%)", line: { dash: "dot", width: 1 } },
    ...(state.zcov ? [{ x, y: state.zcov.frac.map((f) => f * 100), name: "확대 영역 coverage (%)", line: { width: 2, color: "#18b4d8" } }] : []),
    { x, y: r.qc.map((q, i) => i ? (q.platedFrac - r.qc[i - 1].platedFrac) * 100 : 0), name: "Δcoverage / frame (%p)", yaxis: "y2", type: "bar", marker: { color: "rgba(120,120,120,.45)" } },
  ], baseLayout({ title: { text: "frame별 coverage", font: { size: 13 } }, xaxis: { title: xt, gridcolor: css("--line") },
    yaxis: { title: "coverage (%)", gridcolor: css("--line") }, yaxis2: { title: "Δ / frame (%p)", overlaying: "y", side: "right", showgrid: false },
    shapes, hovermode: "x unified", bargap: 0, margin: { l: 55, r: 65, t: 36, b: 45 } }), cfg).then(() => {
    const el = $("covPlot");
    if (!el.__click) { el.__click = true; el.on("plotly_click", (ev) => goFrame(ev.points[0].pointIndex)); }
    markCov(+$("frameSlider").value);
  });
}
$("covX").addEventListener("change", renderCov);
function markCov(i) {
  const el = $("covPlot"); if (!el.layout || !state.res) return;
  const x = covX(i), base = (el.layout.shapes || []).filter((s) => s.name !== "cur");
  Plotly.relayout(el, { shapes: [...base, { name: "cur", type: "line", x0: x, x1: x, yref: "paper", y0: 0, y1: 1, line: { color: css("--accent"), width: 2 } }] });
}

// ------------------------------------------------------------------ cycler
$("cycFile").addEventListener("change", async (e) => {
  const f = e.target.files[0]; if (!f) return;
  let sheetNote = "";
  try {
    if (/\.xls[xm]?$/i.test(f.name)) {
      if (!window.XLSX) throw new Error("엑셀 읽기 모듈을 아직 못 불러왔어요. 잠시 후 다시 선택해주세요.");
      // read raw serials and convert date cells ourselves as wall-clock time (avoids SheetJS
      // timezone/LMT offsets, e.g. seconds-level errors in Asia/Seoul)
      const wb = XLSX.read(await f.arrayBuffer(), { type: "array", cellDates: false, cellNF: true });
      for (const name of wb.SheetNames) {
        const ws = wb.Sheets[name];
        for (const addr in ws) {
          const c = ws[addr];
          if (addr[0] === "!" || !c || c.t !== "n") continue;
          const fmt = c.z || "";
          if (!XLSX.SSF.is_date(fmt) || c.v < 1) continue; // < 1 day: elapsed time, keep as number of days
          const ms = Math.round((c.v - 25569) * 86400000);
          const u = new Date(ms);
          c.t = "d"; c.v = new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate(), u.getUTCHours(), u.getUTCMinutes(), u.getUTCSeconds(), u.getUTCMilliseconds());
        }
      }
      // pick the sheet that looks like a data table (has voltage/current headers), else the largest
      let best = null;
      for (const name of wb.SheetNames) {
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: "" });
        const cyc = tc.loadCycler(rows);
        const score = cyc.data.length * (cyc.cols.V ? 2 : 1);
        if (!best || score > best.score) best = { name, cyc, score };
      }
      state.cyc = best.cyc; sheetNote = ` · sheet "${best.name}"` + (wb.SheetNames.length > 1 ? ` (${wb.SheetNames.length}개 중)` : "");
    } else {
      const buf = await f.arrayBuffer();
      let text = new TextDecoder("utf-8").decode(buf);
      if (text.includes("\uFFFD")) text = new TextDecoder("euc-kr").decode(buf); // Korean Excel CSV (CP949)
      state.cyc = tc.loadCycler(text);
    }
    if (!state.cyc.data.length) throw new Error("시간 열을 못 읽었어요. 열 이름: " + state.cyc.header.slice(0, 8).join(", "));
  } catch (err) {
    $("cycInfo").innerHTML = `<span style="color:var(--flag)"><b>${f.name}</b>: ${err.message}</span>`; console.error(err); return;
  }
  const c = state.cyc.cols;
  $("cycInfo").innerHTML = `<b>${f.name}</b>${sheetNote}<br>${state.cyc.data.length} rows · time: ${c.time} · V: ${c.V ?? "–"} · I: ${c.I ?? "–"}` +
    (state.cyc.absolute ? "" : "<br>경과시간 기준이라 offset으로 시작 시점을 맞춰야 해요");
  renderCycler();
  window.dispatchEvent(new Event("tcc:cycler"));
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
  if (k === "perframe") download("tcc_per_frame.csv", tc.toCSV(r.qc.map((q, i) => { const d = frameDerived(i);
    return { ...q, clock: d.clock ? fmtClock(d.clock) : "", t_charge_s: d.tc, areal_cap_mAh_cm2: d.cap, coverage_pct: q.platedFrac * 100,
      dcoverage_pctp: i ? (q.platedFrac - r.qc[i - 1].platedFrac) * 100 : 0,
      ...(state.zcov ? { zoom_coverage_pct: state.zcov.frac[i] * 100, zoom_box_fullres: state.zoom.join(" ") } : {}) }; })));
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

// ------------------------------------------------------------------ shared with movie.js
function cropBox(kind) { // full-res [x0,y0,x1,y1] or null
  const full = state.full || { w: 3840, h: 2160 };
  let b = null;
  if (kind === "zoom" && state.zoom) b = state.zoom;
  else if (kind === "roi" && state.roi && state.roi.length >= 3) {
    const xs = state.roi.map((p) => p[0]), ys = state.roi.map((p) => p[1]);
    b = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  if (!b) return null;
  const x0 = Math.max(0, Math.round(b[0])), y0 = Math.max(0, Math.round(b[1]));
  const x1 = Math.min(full.w, Math.round(b[2])), y1 = Math.min(full.h, Math.round(b[3]));
  return x1 - x0 >= 8 && y1 - y0 >= 8 ? [x0, y0, x1, y1] : null;
}
function coverageAtT(t, kind) { // % at time t; kind "zoom" uses the zoom box when available
  const q = state.res?.qc; if (!q || !q.length || t < q[0].t) return null;
  let lo = 0, hi = q.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (q[m].t <= t) lo = m; else hi = m - 1; }
  return kind === "zoom" && state.zcov ? state.zcov.frac[lo] * 100 : q[lo].platedFrac * 100;
}
window.tccApp = { state, cropBox, coverageAtT, chargeT, jCur, fmtClock, pad, getUm: () => +$("umPerPx").value || 0, getOffset: () => +$("offset").value || 0 };
