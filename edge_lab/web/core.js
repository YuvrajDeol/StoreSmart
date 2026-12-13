// Shared building blocks: elements, saved settings, the model link, the picture.
import { inDirection, clamp01 } from "./logic.js";

/** h("button.btn", {onclick}, "Text") */
export function h(spec, props = {}, ...kids) {
  const [tag, ...cls] = spec.split(".");
  const el = document.createElement(tag || "div");
  if (cls.length) el.className = cls.join(" ");
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== "list") el[k] = v;
    else if (v !== false && v != null) el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat().filter((k) => k != null));
  return el;
}

export const saved = {
  get(key, fallback) {
    try { return JSON.parse(localStorage.getItem("evl." + key)) ?? fallback; } catch { return fallback; }
  },
  set(key, value) { try { localStorage.setItem("evl." + key, JSON.stringify(value)); } catch { /* private window */ } },
};

/** Talks to the model. Sends one frame at a time and waits for its answer, so
    the boxes drawn always belong to the picture underneath them. */
export class Model {
  constructor(kind, onLost) { this.kind = kind; this.onLost = onLost; this.waiting = null; }

  connect() {
    this.closed = false;
    return new Promise((resolve, reject) => {
      const ws = this.ws = new WebSocket(`ws://${location.host}/ws/${this.kind}`);
      ws.onopen = () => resolve(this);
      ws.onmessage = (e) => { const w = this.waiting; this.waiting = null; w?.(JSON.parse(e.data)); };
      ws.onclose = (e) => {
        const w = this.waiting; this.waiting = null; w?.(null);
        if (this.closed) return;
        const why = e.code === 4001
          ? "This section was opened in another tab, so it stopped here."
          : "Lost the connection to the model. Check that edge_lab is still running in your terminal.";
        reject(new Error(why));
        this.onLost?.(why);
      };
    });
  }

  config(msg) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(msg)); }

  async infer(canvas, t) {
    if (this.ws?.readyState !== 1 || this.waiting) return null;
    // Raw pixels, not a JPEG: browsers encode images as idle work, which can stall
    // for a second. Loopback has bandwidth to spare, and nothing is lost to compression.
    const { width, height } = canvas;
    const pixels = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, width, height).data;
    const packet = new Uint8Array(16 + pixels.length), head = new DataView(packet.buffer);
    head.setFloat64(0, t, true); head.setUint32(8, width, true); head.setUint32(12, height, true);
    packet.set(pixels, 16);
    const reply = new Promise((r) => { this.waiting = r; });
    this.ws.send(packet);
    const msg = await reply;
    if (msg?.type === "error") throw new Error(msg.message);
    return msg;
  }

  close() { this.closed = true; this.ws?.close(); }
}

/** Copy the current picture into `canvas`, at most 960px wide, turned upright. */
export function grab(source, canvas, turn = 0) {
  const sw = source.videoWidth || source.naturalWidth, sh = source.videoHeight || source.naturalHeight;
  if (!sw || !sh) return false;
  const side = turn % 180 !== 0;
  const w0 = side ? sh : sw, h0 = side ? sw : sh;
  const k = Math.min(1, 960 / Math.max(w0, h0));
  canvas.width = Math.round(w0 * k);
  canvas.height = Math.round(h0 * k);
  const c = canvas.getContext("2d", { willReadFrequently: true });
  c.translate(canvas.width / 2, canvas.height / 2);
  c.rotate((turn * Math.PI) / 180);
  c.drawImage(source, (-sw * k) / 2, (-sh * k) / 2, sw * k, sh * k);
  c.setTransform(1, 0, 0, 1, 0, 0);
  return true;
}

export const INK = { in: "#6ea8ff", out: "#ff9d5c", dark: "#1b2430" };

/** The picture plus everything drawn on it. Coordinates are frame pixels. */
export class Stage {
  constructor() {
    this.canvas = h("canvas", { role: "img", "aria-label": "Camera picture with detections" });
    this.frame = h(".frame", { hidden: true }, this.canvas);
    this.note = h("p.note", { hidden: true });
    this.frame.append(this.note);
    this.el = h(".stage", {}, this.frame);
    this.shown = document.createElement("canvas");
    this.tiny = document.createElement("canvas");
    this.paint = () => {};
    this.watch = new ResizeObserver(() => this.draw());
    this.watch.observe(this.frame);
  }

  say(text, upper = false) { this.note.hidden = !text; this.note.textContent = text || ""; this.note.classList.toggle("upper", upper); }

  /** Swap in a finished picture; the old one becomes the next capture buffer. */
  show(canvas) {
    const old = this.shown;
    this.shown = canvas;
    this.frame.hidden = false;
    this.frame.style.setProperty("--ar", canvas.width / canvas.height);
    this.draw();
    return old;
  }

  clear() { this.frame.hidden = true; }

  draw() {
    const { width: w, height: hgt } = this.shown;
    const box = this.frame.getBoundingClientRect();
    if (this.frame.hidden || !box.width || !w) return;
    const dpr = window.devicePixelRatio || 1;
    const W = Math.round(box.width * dpr), H = Math.round(box.height * dpr);
    if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; }
    const c = this.c = this.canvas.getContext("2d");
    c.setTransform(W / w, 0, 0, H / hgt, 0, 0);
    this.px = w / box.width; // frame pixels per screen pixel: keeps strokes and text one size
    c.drawImage(this.shown, 0, 0);
    this.paint(this);
  }

  blank() { const c = this.c; c.fillStyle = "#10141a"; c.fillRect(0, 0, this.shown.width, this.shown.height); }

  /** Shrink then stretch: works in every browser, unlike canvas blur filters. */
  blur([x1, y1, x2, y2]) {
    x1 = Math.max(0, x1); y1 = Math.max(0, y1);
    x2 = Math.min(this.shown.width, x2); y2 = Math.min(this.shown.height, y2);
    const w = x2 - x1, hgt = y2 - y1;
    if (w < 2 || hgt < 2) return;
    const tw = this.tiny.width = Math.max(2, Math.min(9, Math.round(w / 14)));
    const th = this.tiny.height = Math.max(2, Math.min(16, Math.round(hgt / 14)));
    const t = this.tiny.getContext("2d");
    t.imageSmoothingQuality = "high";
    t.drawImage(this.shown, x1, y1, w, hgt, 0, 0, tw, th);
    this.c.imageSmoothingQuality = "high";
    this.c.drawImage(this.tiny, 0, 0, tw, th, x1, y1, w, hgt);
  }

  box([x1, y1, x2, y2], colour, { dash = false, width = 2, alpha = 1 } = {}) {
    const c = this.c;
    c.save();
    c.globalAlpha = alpha;
    c.strokeStyle = colour; c.lineWidth = width * this.px;
    if (dash) c.setLineDash([7 * this.px, 5 * this.px]);
    c.strokeRect(x1, y1, x2 - x1, y2 - y1);
    c.restore();
  }

  label(text, x, y, colour) {
    const c = this.c, s = this.px, size = 14 * s;
    c.font = `600 ${size}px system-ui, sans-serif`;
    const w = c.measureText(text).width + 12 * s, hgt = 22 * s;
    x = Math.min(Math.max(0, x), this.shown.width - w);
    y = Math.min(Math.max(0, y), this.shown.height - hgt);
    c.fillStyle = colour; c.beginPath(); c.roundRect(x, y, w, hgt, 4 * s); c.fill();
    c.fillStyle = INK.dark; c.textBaseline = "middle"; c.fillText(text, x + 6 * s, y + hgt / 2 + s * .5);
  }

  dot(x, y, colour) {
    const c = this.c;
    c.beginPath(); c.arc(x, y, 7 * this.px, 0, 7); c.fillStyle = colour; c.fill();
    c.lineWidth = 2 * this.px; c.strokeStyle = INK.dark; c.stroke();
  }

  /** Counting line, the margin either side, and an arrow showing which way is in. */
  countLine(line, inFrom, margin) {
    const c = this.c, w = this.shown.width, hgt = this.shown.height, s = this.px;
    const [a, b] = line.map(([x, y]) => [x * w, y * hgt]);
    const [ix, iy] = inDirection([a, b], inFrom);
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len, far = 4000, m = margin * w;
    const path = (p, q) => { c.beginPath(); c.moveTo(...p); c.lineTo(...q); c.stroke(); };
    c.save();
    c.fillStyle = "#ffffff30";
    c.beginPath();
    c.moveTo(a[0] + ix * m, a[1] + iy * m); c.lineTo(b[0] + ix * m, b[1] + iy * m);
    c.lineTo(b[0] - ix * m, b[1] - iy * m); c.lineTo(a[0] - ix * m, a[1] - iy * m);
    c.fill();
    // The count treats the line as endless, so show where it carries on.
    c.setLineDash([4 * s, 7 * s]); c.lineWidth = 1.5 * s; c.strokeStyle = "#ffffffb0";
    path([a[0] - ux * far, a[1] - uy * far], a); path(b, [b[0] + ux * far, b[1] + uy * far]);
    c.setLineDash([]); c.lineCap = "round";
    c.lineWidth = 7 * s; c.strokeStyle = INK.dark; path(a, b);
    c.lineWidth = 3.5 * s; c.strokeStyle = "#fff"; path(a, b);
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, L = 46 * s;
    const tip = [mx + ix * L, my + iy * L];
    for (const [lw, col] of [[8, INK.dark], [4, INK.in]]) {
      c.lineWidth = lw * s; c.strokeStyle = col; c.lineJoin = "round";
      path([mx, my], tip);
      c.beginPath();
      c.moveTo(tip[0] - ix * 13 * s - iy * 10 * s, tip[1] - iy * 13 * s + ix * 10 * s);
      c.lineTo(...tip);
      c.lineTo(tip[0] - ix * 13 * s + iy * 10 * s, tip[1] - iy * 13 * s - ix * 10 * s);
      c.stroke();
    }
    c.restore();
    this.label("In", tip[0] + ix * 22 * s - 14 * s, tip[1] + iy * 22 * s - 11 * s, INK.in);
  }

  destroy() { this.watch.disconnect(); }
}

/** Drag the ends of the line, nudge them with arrow keys, or drag a new line. */
export class LineEditor {
  constructor(stage, state, { onMove, onCommit }) {
    Object.assign(this, { stage, state, onMove, onCommit, on: false });
    this.grips = [0, 1].map((i) => h("button.grip", {
      type: "button", hidden: true, "aria-label": `Line end ${i + 1}. Drag, or use the arrow keys.`,
      onpointerdown: (e) => this.drag(e, i),
      onkeydown: (e) => {
        const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!d) return;
        e.preventDefault();
        const p = state.line[i], k = e.shiftKey ? 0.05 : 0.01;
        state.line[i] = [clamp01(p[0] + d[0] * k), clamp01(p[1] + d[1] * k)];
        this.place(); onMove(); onCommit();
      },
    }));
    stage.frame.append(...this.grips);
    stage.frame.addEventListener("pointerdown", (e) => {
      if (!this.on || e.target !== stage.canvas) return;
      const before = structuredClone(state.line), p = this.at(e);
      state.line = [p, [...p]];
      this.drag(e, 1, before);
    });
  }

  at(e) {
    const r = this.stage.frame.getBoundingClientRect();
    return [clamp01((e.clientX - r.left) / r.width), clamp01((e.clientY - r.top) / r.height)];
  }

  drag(e, i, before = structuredClone(this.state.line)) {
    e.preventDefault();
    e.stopPropagation();
    const move = (ev) => { this.state.line[i] = this.at(ev); this.place(); this.onMove(); };
    const end = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", end);
      removeEventListener("pointercancel", end);
      const [a, b] = this.state.line;
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.05) this.state.line = before; // a stray click, not a line
      this.place(); this.onMove();
      if (JSON.stringify(before) !== JSON.stringify(this.state.line)) this.onCommit();
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", end);
    addEventListener("pointercancel", end);
  }

  place() {
    this.grips.forEach((g, i) => {
      g.style.left = this.state.line[i][0] * 100 + "%";
      g.style.top = this.state.line[i][1] * 100 + "%";
    });
  }

  set(on) {
    this.on = on;
    this.grips.forEach((g) => { g.hidden = !on; });
    this.stage.frame.classList.toggle("editing", on);
    this.place();
  }
}

/* ---- Panel pieces ---- */

export function slider({ label, help, min, max, step, value, format, oninput, onchange }) {
  const out = h("output", {}, format(value));
  const input = h("input", { type: "range", min, max, step, value, "aria-label": label,
    oninput: () => { out.textContent = format(+input.value); oninput?.(+input.value); },
    onchange: () => onchange?.(+input.value) });
  return h(".field", {}, h(".lab", {}, label, out), input, help ? h("small", {}, help) : null);
}

export function segmented({ label, options, value, onchange }) {
  const name = "s" + Math.random().toString(36).slice(2);
  return h("fieldset.field", {}, h("legend.sr", {}, label), h(".lab", { "aria-hidden": "true" }, label),
    h(".seg", {}, options.map(([v, text]) => h("label", {},
      h("input", { type: "radio", name, checked: v === value, onchange: () => onchange(v) }), h("span", {}, text)))));
}

export class Performance {
  constructor() {
    this.vals = ["last", "p95", "fps"].map(() => h("dd", {}, "–"));
    this.spark = h("canvas.spark", { role: "img", "aria-label": "Recent inference times" });
    this.times = [];
    this.el = h("section", {}, h("h2", {}, "On-device performance"),
      h("dl.perf", {}, ["Inference", "95th pct.", "Frames/s"].map((t, i) => h("div", {}, h("dt", {}, t), this.vals[i]))),
      this.spark, h("p.hint", {}, "Time for the model alone, measured on this computer for each frame."));
  }

  update(p) {
    this.times.push(p.last);
    if (this.times.length > 120) this.times.shift();
    const now = performance.now();
    if (now - (this.at || 0) > 250) { // readable, not flickering
      this.at = now;
      this.vals[0].textContent = `${p.mean.toFixed(1)} ms`;
      this.vals[1].textContent = `${p.p95.toFixed(1)} ms`;
      this.vals[2].textContent = Math.round(p.fps);
      this.plot();
    }
  }

  plot() {
    const cv = this.spark, dpr = devicePixelRatio || 1, w = cv.clientWidth, hgt = cv.clientHeight;
    if (!w) return;
    cv.width = w * dpr; cv.height = hgt * dpr;
    const c = cv.getContext("2d");
    c.scale(dpr, dpr);
    const top = Math.max(20, ...this.times) * 1.1;
    c.strokeStyle = getComputedStyle(cv).color; c.lineWidth = 1.5; c.lineJoin = "round";
    c.beginPath();
    this.times.forEach((v, i) => c.lineTo((i / 119) * w, hgt - 1 - (v / top) * (hgt - 2)));
    c.stroke();
  }
}

/* ---- Camera ---- */

const CAMERA_PROBLEMS = {
  NotAllowedError: "The browser is blocking the camera. Allow it from the icon in the address bar, and in System Settings > Privacy & Security > Camera, then try again.",
  NotFoundError: "No camera found. Connect one, or unlock your iPhone and bring it near this Mac.",
  NotReadableError: "Another app is using that camera. Close it and try again.",
  OverconstrainedError: "That camera is no longer available. Pick another one.",
};

export class Camera {
  constructor() {
    this.video = h("video", { muted: true, playsInline: true });
    this.select = h("select", { "aria-label": "Camera", onchange: () => { saved.set("camera", this.select.value); this.onswitch?.(); } });
    this.refresh = () => this.list();
    navigator.mediaDevices?.addEventListener("devicechange", this.refresh);
  }

  async list() {
    const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
    const current = this.stream?.getVideoTracks()[0]?.getSettings().deviceId ?? this.select.value;
    this.select.replaceChildren(...cams.map((d, i) => h("option", { value: d.deviceId, selected: d.deviceId === current }, d.label || `Camera ${i + 1}`)));
  }

  async start() {
    this.stop();
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser cannot open a camera here. Use http://localhost in Chrome or Safari.");
    const want = saved.get("camera", "");
    const open = (video) => navigator.mediaDevices.getUserMedia({ video, audio: false });
    const size = { width: { ideal: 1280 }, height: { ideal: 720 } };
    try {
      this.stream = await open(want ? { ...size, deviceId: { exact: want } } : size)
        .catch((e) => { if (want && e.name !== "NotAllowedError") return open(size); throw e; });
    } catch (e) {
      throw new Error(CAMERA_PROBLEMS[e.name] || `The camera did not start (${e.name}).`);
    }
    this.video.srcObject = this.stream;
    await this.video.play();
    await this.list();
  }

  stop() { this.stream?.getTracks().forEach((t) => t.stop()); this.stream = null; this.video.srcObject = null; }
  destroy() { this.stop(); navigator.mediaDevices?.removeEventListener("devicechange", this.refresh); }
}

/** Waits for the next camera frame, but never longer than 40 ms: browsers stop
    announcing frames for covered windows, and the count must carry on regardless. */
export function nextFrame(video) {
  return new Promise((resolve) => {
    const id = setTimeout(resolve, 40);
    video.requestVideoFrameCallback?.(() => { clearTimeout(id); resolve(); });
  });
}
