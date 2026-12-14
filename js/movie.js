// Timelapse movie: play the image folder as a video and export MP4 (WebCodecs + mp4-muxer).
// Runs entirely in the browser; frames are decoded from the local files on demand.
import { Muxer, ArrayBufferTarget } from "../vendor/mp4-muxer-5.1.5.mjs";

const $ = (id) => document.getElementById(id);
const app = () => window.tccApp;
const mv = { playing: false, list: [], bmpCache: new Map(), timer: null };

// ------------------------------------------------------------------ frame list & geometry
function rel(f) { // minutes relative to charge start (or first image)
  const c = app().chargeT();
  return (f.t - (c === c ? c : 0)) / 60;
}
function buildList() {
  const fr = app().state.frames || [];
  const every = +$("mvEvery").value;
  const s = $("mvStart").value === "" ? -Infinity : +$("mvStart").value;
  const e = $("mvEnd").value === "" ? Infinity : +$("mvEnd").value;
  const sel = fr.filter((f) => { const m = rel(f); return m >= s && m <= e; });
  mv.list = sel.filter((_, i) => i % every === 0);
  const fps = +$("mvFps").value, n = mv.list.length;
  const span = n > 1 ? (mv.list[n - 1].t - mv.list[0].t) / 60 : 0;
  $("mvPos").max = Math.max(0, n - 1);
  if (+$("mvPos").value > n - 1) $("mvPos").value = 0;
  const realPerSec = (every * medianDt() * fps) / 60;
  $("mvInfo").textContent = n
    ? `${n}장 · 영상 ${(n / fps).toFixed(1)} s · 실제 ${span.toFixed(0)} min (영상 1초 = 실제 ${realPerSec.toFixed(1)} min)`
    : "선택한 구간에 사진이 없어요";
  $("mvPlay").disabled = $("mvSave").disabled = !n;
  const hasC = app().chargeT() === app().chargeT();
  $("mvUnit1").textContent = hasC ? "(charge 후 min, 비우면 처음)" : "(첫 장부터 min, 비우면 처음)";
}
function medianDt() {
  const fr = app().state.frames; if (!fr || fr.length < 2) return 15;
  const d = fr.slice(1, 200).map((f, i) => f.t - fr[i].t).sort((a, b) => a - b);
  return d[d.length >> 1] || 15;
}
function geometry() { // source rect (full-res) and output size (even numbers)
  const full = app().state.full || { w: 3840, h: 2160 };
  let [sx, sy, sx1, sy1] = [0, 0, full.w, full.h];
  const bb = app().cropBox($("mvCrop").value);
  if (bb) { [sx, sy, sx1, sy1] = [bb[0], bb[1], Math.min(full.w, bb[2]), Math.min(full.h, bb[3])]; }
  const sw = sx1 - sx, sh = sy1 - sy;
  const W = Math.min(+$("mvSize").value, Math.round(sw / 2) * 2);
  const H = Math.round((W * sh / sw) / 2) * 2;
  return { sx, sy, sw, sh, W, H, k: W / sw }; // k: output px per full-res px
}

// ------------------------------------------------------------------ drawing
async function decode(f, g) {
  const key = `${f.name}|${g.sx},${g.sy},${g.sw},${g.sh}|${g.W}`;
  if (mv.bmpCache.has(key)) return mv.bmpCache.get(key);
  const bmp = await createImageBitmap(f.file, g.sx, g.sy, g.sw, g.sh, { resizeWidth: g.W, resizeHeight: g.H, resizeQuality: "medium" });
  mv.bmpCache.set(key, bmp);
  if (mv.bmpCache.size > 6) { const [k0, b0] = mv.bmpCache.entries().next().value; b0.close(); mv.bmpCache.delete(k0); }
  return bmp;
}
let onsetCanvas = null;
function onsetLayer(t) { // canvas in the analysis grid, onset <= t painted
  const r = app().state.res; if (!r) return null;
  if (!onsetCanvas || onsetCanvas.width !== r.W) { onsetCanvas = new OffscreenCanvas(r.W, r.H); }
  const ctx = onsetCanvas.getContext("2d"), img = ctx.createImageData(r.W, r.H), d = img.data;
  for (let k = 0; k < r.W * r.H; k++) {
    const v = r.onset[k];
    if (v === v && v <= t) {
      const dark = r.onsetSign[k] < 0;
      d[4 * k] = dark ? 255 : 40; d[4 * k + 1] = dark ? 60 : 140; d[4 * k + 2] = dark ? 40 : 255; d[4 * k + 3] = 140;
    }
  }
  ctx.putImageData(img, 0, 0);
  return onsetCanvas;
}
function niceBar(umAvail) {
  const c = [10, 20, 50, 100, 200, 250, 500, 1000, 2000];
  return c.filter((v) => v <= umAvail).pop() || c[0];
}
async function drawFrame(ctx, f, g) {
  const A = app(), st = A.state;
  ctx.drawImage(await decode(f, g), 0, 0);
  const mapX = (x) => (x - g.sx) * g.k, mapY = (y) => (y - g.sy) * g.k;
  if ($("mvLayer").value === "onset" && st.res) {
    const L = onsetLayer(f.t), r = st.res;
    // analysis grid px -> full-res: / r.scale
    ctx.drawImage(L, g.sx * r.scale, g.sy * r.scale, g.sw * r.scale, g.sh * r.scale, 0, 0, g.W, g.H);
  }
  if ($("mvRoi").checked && st.roi && st.roi.length >= 3) {
    ctx.save(); ctx.strokeStyle = "#ffd400"; ctx.lineWidth = Math.max(1.5, g.W / 640); ctx.beginPath();
    st.roi.forEach(([x, y], i) => (i ? ctx.lineTo(mapX(x), mapY(y)) : ctx.moveTo(mapX(x), mapY(y))));
    ctx.closePath(); ctx.stroke(); ctx.restore();
  }
  if ($("mvRoi").checked && st.zoom && $("mvCrop").value !== "zoom") {
    const z = st.zoom; ctx.save(); ctx.strokeStyle = "#18b4d8"; ctx.lineWidth = Math.max(1.5, g.W / 640); ctx.setLineDash([8, 4]);
    ctx.strokeRect(mapX(z[0]), mapY(z[1]), (z[2] - z[0]) * g.k, (z[3] - z[1]) * g.k); ctx.restore();
  }
  const fs = Math.round(g.W / 48), lines = [];
  if ($("mvText").checked) {
    if (st.meta?.t0) lines.push(A.fmtClock(new Date(st.meta.t0.getTime() + f.t * 1000)));
    const c = A.chargeT(), tc = c === c ? f.t - c : f.t, sgn = tc < 0 ? "−" : "";
    const a = Math.abs(tc);
    lines.push(`${c === c ? "charge 후" : "t ="} ${sgn}${Math.floor(a / 3600)}:${A.pad(Math.floor(a % 3600 / 60))}:${A.pad(Math.floor(a % 60))}`);
    if (A.jCur() && c === c) lines.push(`${(A.jCur() * Math.max(0, tc) / 3600).toFixed(2)} mAh/cm²`);
  }
  if ($("mvCov").checked) { const zk = $("mvCrop").value === "zoom" && st.zcov, cv = A.coverageAtT(f.t, zk ? "zoom" : "all"); if (cv != null) lines.push(`${zk ? "확대 영역 " : ""}coverage ${cv.toFixed(1)} %`); }
  if (lines.length) {
    ctx.save(); ctx.font = `600 ${fs}px system-ui, "Malgun Gothic", sans-serif`; ctx.textBaseline = "top";
    const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + fs;
    ctx.fillStyle = "rgba(0,0,0,0.55)"; ctx.fillRect(fs * 0.4, fs * 0.4, w, lines.length * fs * 1.3 + fs * 0.4);
    ctx.fillStyle = "#fff"; lines.forEach((l, i) => ctx.fillText(l, fs * 0.9, fs * 0.6 + i * fs * 1.3));
    ctx.restore();
  }
  const um = A.getUm();
  if ($("mvBar").checked && um) {
    const umPerOut = um / g.k, barUm = niceBar(umPerOut * g.W * 0.2), px = barUm / umPerOut;
    const x0 = fs, y0 = g.H - fs * 1.2; // bottom-left: Leica overlay sits bottom-right
    ctx.save(); ctx.fillStyle = "rgba(0,0,0,0.55)"; ctx.fillRect(x0 - fs * 0.5, y0 - fs * 1.5, px + fs, fs * 2.2);
    ctx.fillStyle = "#fff"; ctx.fillRect(x0, y0, px, Math.max(3, fs / 4));
    ctx.font = `600 ${Math.round(fs * 0.8)}px system-ui, sans-serif`; ctx.textAlign = "center"; ctx.textBaseline = "bottom";
    ctx.fillText(barUm >= 1000 ? `${barUm / 1000} mm` : `${barUm} µm`, x0 + px / 2, y0 - 2); ctx.restore();
  }
}

// ------------------------------------------------------------------ playback
async function showAt(i) {
  const f = mv.list[i]; if (!f) return;
  const g = geometry(), c = $("mvCanvas");
  if (c.width !== g.W || c.height !== g.H) { c.width = g.W; c.height = g.H; }
  await drawFrame(c.getContext("2d"), f, g);
  $("movieStatus").textContent = `${i + 1} / ${mv.list.length} · ${f.name.replace(/\.jpe?g$/i, "")}`;
}
async function play() {
  mv.playing = true; $("mvPlay").textContent = "⏸ 멈춤";
  const fps = +$("mvFps").value;
  let i = +$("mvPos").value; if (i >= mv.list.length - 1) i = 0;
  while (mv.playing && i < mv.list.length) {
    const t0 = performance.now();
    $("mvPos").value = i; await showAt(i);
    const wait = 1000 / fps - (performance.now() - t0);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    i++;
  }
  stop();
}
function stop() { mv.playing = false; $("mvPlay").textContent = "▶ 재생"; }
$("mvPlay").addEventListener("click", () => (mv.playing ? stop() : play()));
$("mvPos").addEventListener("input", () => { if (!mv.playing) showAt(+$("mvPos").value); });

// ------------------------------------------------------------------ MP4 export
async function pickCodec(W, H, fps) {
  if (typeof VideoEncoder === "undefined") return null;
  const cands = [["avc", "avc1.640033"], ["avc", "avc1.640028"], ["avc", "avc1.4d0028"], ["avc", "avc1.42001f"], ["vp9", "vp09.00.40.08"]];
  for (const [mux, codec] of cands) {
    const cfg = { codec, width: W, height: H, bitrate: W >= 1920 ? 12e6 : 5e6, framerate: fps };
    if (mux === "avc") cfg.avc = { format: "avc" };
    try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return { mux, cfg }; } catch {}
  }
  return null;
}
async function saveMp4() {
  stop();
  const g = geometry(), fps = +$("mvFps").value, n = mv.list.length;
  const pc = await pickCodec(g.W, g.H, fps);
  if (!pc) return saveWebm(g, fps);
  const btn = $("mvSave"); btn.disabled = true; $("mvPlay").disabled = true;
  const muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: pc.mux, width: g.W, height: g.H, frameRate: fps }, fastStart: "in-memory" });
  let err = null;
  const enc = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (e) => { err = e; } });
  enc.configure(pc.cfg);
  const cv = new OffscreenCanvas(g.W, g.H), ctx = cv.getContext("2d");
  const t0 = performance.now();
  try {
    for (let i = 0; i < n && !err; i++) {
      await drawFrame(ctx, mv.list[i], g);
      const vf = new VideoFrame(cv, { timestamp: Math.round(i * 1e6 / fps), duration: Math.round(1e6 / fps) });
      enc.encode(vf, { keyFrame: i % (fps * 2) === 0 }); vf.close();
      while (enc.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 5));
      if (i % 5 === 0) {
        const el = (performance.now() - t0) / 1000, eta = el / (i + 1) * (n - i - 1);
        btn.textContent = `저장 중 ${Math.round((i + 1) / n * 100)}% · 약 ${Math.ceil(eta)} s 남음`;
      }
    }
    await enc.flush();
    if (err) throw err;
    muxer.finalize();
    const blob = new Blob([muxer.target.buffer], { type: "video/mp4" });
    const a = document.createElement("a");
    const first = mv.list[0].name.replace(/\.jpe?g$/i, "").replace(/\s+/g, "_");
    a.href = URL.createObjectURL(blob); a.download = `TCC_${first}_${n}f_${fps}fps.mp4`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    $("mvInfo").textContent = `저장 완료: ${(blob.size / 1e6).toFixed(1)} MB · ${pc.mux === "avc" ? "H.264 (PowerPoint 재생 가능)" : "VP9 (Chrome에서 재생)"} · ${((performance.now() - t0) / 1000).toFixed(0)} s`;
    window.__tccMovie = { bytes: blob.size, codec: pc.cfg.codec, frames: n, W: g.W, H: g.H };
  } catch (e) {
    $("mvInfo").textContent = "저장 실패: " + (e?.message || e); console.error(e);
    window.__tccMovie = { error: String(e?.message || e) };
  } finally {
    try { enc.close(); } catch {}
    btn.textContent = "MP4로 저장"; btn.disabled = false; $("mvPlay").disabled = false;
  }
}
// fallback without WebCodecs: real-time MediaRecorder capture (WebM)
async function saveWebm(g, fps) {
  if (typeof MediaRecorder === "undefined") { $("mvInfo").textContent = "이 브라우저는 영상 저장을 지원하지 않아요. Chrome이나 Edge를 써주세요."; return; }
  const n = mv.list.length, btn = $("mvSave"); btn.disabled = true; $("mvPlay").disabled = true;
  const c = document.createElement("canvas"); c.width = g.W; c.height = g.H;
  const ctx = c.getContext("2d"), stream = c.captureStream(0), track = stream.getVideoTracks()[0];
  const type = ["video/mp4;codecs=avc1", "video/webm;codecs=vp9", "video/webm"].find((t) => MediaRecorder.isTypeSupported(t));
  const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: g.W >= 1920 ? 12e6 : 5e6 });
  const parts = []; rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
  const done = new Promise((r) => (rec.onstop = r));
  rec.start();
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    await drawFrame(ctx, mv.list[i], g); track.requestFrame();
    btn.textContent = `녹화 중 ${Math.round((i + 1) / n * 100)}%`;
    const wait = 1000 / fps - (performance.now() - t0); if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }
  rec.stop(); await done;
  const ext = type.startsWith("video/mp4") ? "mp4" : "webm";
  const blob = new Blob(parts, { type: type.split(";")[0] });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
  a.download = `TCC_${mv.list[0].name.replace(/\.jpe?g$/i, "").replace(/\s+/g, "_")}_${n}f_${fps}fps.${ext}`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  $("mvInfo").textContent = `저장 완료 (${ext.toUpperCase()}, 실시간 녹화 방식): ${(blob.size / 1e6).toFixed(1)} MB`;
  window.__tccMovie = { bytes: blob.size, codec: type, frames: n };
  btn.textContent = "MP4로 저장"; btn.disabled = false; $("mvPlay").disabled = false;
}
$("mvSave").addEventListener("click", saveMp4);

// ------------------------------------------------------------------ wiring
const refresh = () => { if (!app()?.state.frames) return; stop(); mv.bmpCache.forEach((b) => b.close()); mv.bmpCache.clear(); buildList(); showAt(+$("mvPos").value); };
["mvStart", "mvEnd", "mvEvery", "mvFps", "mvSize", "mvCrop"].forEach((id) => $(id).addEventListener("change", refresh));
["mvLayer", "mvText", "mvCov", "mvBar", "mvRoi"].forEach((id) => $(id).addEventListener("change", () => !mv.playing && showAt(+$("mvPos").value)));
["chargeStart", "jCurrent", "umPerPx"].forEach((id) => $(id).addEventListener("change", refresh));
window.addEventListener("tcc:frames", () => { $("movie").open = false; refresh(); });
window.addEventListener("tcc:zoom", () => { if (app().state.zoom && $("mvCrop").value === "none") $("mvCrop").value = "zoom"; if (!app().state.zoom && $("mvCrop").value === "zoom") $("mvCrop").value = "none"; if ($("movie").open) refresh(); });
window.addEventListener("tcc:result", () => { if ($("mvLayer").value === "raw") $("mvLayer").value = "onset"; refresh(); });
$("movie").addEventListener("toggle", () => { if ($("movie").open) refresh(); });
