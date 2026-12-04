import { analyse } from "./core.js";

self.onmessage = async (e) => {
  const { frames, params } = e.data;
  try {
    let last = 0;
    const res = await analyse(frames, params, (f) => {
      const now = performance.now();
      if (now - last > 250) { last = now; self.postMessage({ type: "progress", f }); }
    });
    const { frames: _f, ...rest } = res;
    rest.frameIdx = _f.map((fr) => frames.indexOf(fr));
    self.postMessage({ type: "done", res: rest },
      [rest.onset.buffer, rest.onsetSign.buffer, rest.relMax.buffer, rest.ref.buffer, rest.valid.buffer, rest.noise.buffer]);
  } catch (err) {
    self.postMessage({ type: "error", message: String(err && err.stack || err) });
  }
};
