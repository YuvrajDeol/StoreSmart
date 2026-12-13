// People counting: one page for a camera, one for an uploaded video.
// Both use the same stage, line, settings and results.
import { h, saved, Model, Stage, LineEditor, Camera, Performance, slider, segmented, grab, nextFrame, INK } from "./core.js";
import { clock } from "./logic.js";

const PCT = (v) => `${Math.round(v * 100)}%`;
const STEP = 1 / 25; // seconds of footage between analysed frames
const DEFAULT_LINE = [[0.5, 0.1], [0.5, 0.9]];

class PeoplePage {
  constructor(key) {
    const s = saved.get(key, {});
    this.key = key;
    this.s = { line: s.line ?? structuredClone(DEFAULT_LINE), inFrom: s.inFrom ?? 1, margin: s.margin ?? 0.025,
      conf: s.conf ?? 0.35, turn: s.turn ?? 0, view: s.view === "dots" ? "dots" : "blur", already: 0 };
    this.buffer = document.createElement("canvas");
    this.stage = new Stage();
    this.stage.paint = (st) => this.paint(st);
    this.editor = new LineEditor(this.stage, this.s, {
      onMove: () => this.stage.draw(),
      onCommit: () => { this.save(); this.sendLine(); this.onLineChanged?.(); },
    });
    this.alert = h(".alert", { hidden: true, role: "alert" });
    this.perf = new Performance();
    this.build();
  }

  save() { const { already, ...keep } = this.s; saved.set(this.key, keep); }

  build() {
    this.inEl = h("dd.is-in", {}, "0"); this.outEl = h("dd.is-out", {}, "0"); this.nowEl = h("dd", {}, "0");
    this.log = h("ol.log", { tabIndex: 0, "aria-label": "Crossings" });
    this.logEmpty = h("p.hint", {}, "Each crossing is listed here.");
    this.settings = h("section", {}, h("h2", {}, "Settings"),
      segmented({ label: "Show people as", value: this.s.view, options: [["blur", "Blurred"], ["dots", "Dots only"], ["raw", "Original"]],
        onchange: (v) => { this.s.view = v; this.save(); this.stage.draw(); this.notes(); } }),
      slider({ label: "Detection confidence", min: 0.1, max: 0.8, step: 0.05, value: this.s.conf, format: PCT,
        help: "Lower it if people are missed. Raise it if other things are counted.",
        onchange: (v) => { this.s.conf = v; this.save(); this.model?.config({ conf: v }); } }),
      slider({ label: "Crossing margin", min: 0.005, max: 0.08, step: 0.005, value: this.s.margin, format: (v) => `${(v * 100).toFixed(1)}%`,
        help: "How far past the line someone must step to count. Lower is more sensitive.",
        oninput: (v) => { this.s.margin = v; this.stage.draw(); },
        onchange: (v) => { this.save(); this.model?.config({ margin: v }); this.onLineChanged?.(); } }),
      h("label.field.inline", {}, h("span.lab", {}, "Already inside"),
        h("input", { type: "number", min: 0, max: 999, value: 0, oninput: (e) => { this.s.already = Math.max(0, Math.floor(+e.target.value) || 0); this.figures(); } })));
    this.panel = h("aside.panel", { "aria-label": "Results and settings" },
      h("section", {}, h("h2", {}, "People"), h("dl.figures", {},
        h("div", {}, h("dt", {}, "In"), this.inEl), h("div", {}, h("dt", {}, "Out"), this.outEl), h("div", {}, h("dt", {}, "Inside"), this.nowEl))),
      this.settings,
      h("section", {}, h("h2", {}, "Crossings"), this.logEmpty, this.log), this.perf.el);
    this.editBtn = h("button.btn", { type: "button", "aria-pressed": "false", onclick: () => this.edit(!this.editor.on) }, "Move line");
    this.swapBtn = h("button.btn", { type: "button", onclick: () => {
      this.s.inFrom *= -1; this.save(); this.sendLine(); this.stage.draw(); this.onLineChanged?.(); } }, "Swap in and out");
    this.turnBtn = h("button.btn", { type: "button", onclick: () => { this.s.turn = (this.s.turn + 90) % 360; this.save(); this.onTurned?.(); } }, "Rotate picture");
    this.zero();
  }

  sendLine() { this.model?.config({ line: this.s.line, in_from: this.s.inFrom }); this.zero(); }
  sendAll(extra = {}) { this.model.config({ line: this.s.line, in_from: this.s.inFrom, margin: this.s.margin, conf: this.s.conf, ...extra }); this.zero(); }
  zero() { this.count = { entries: 0, exits: 0 }; this.crossings = []; this.log.replaceChildren(); this.log.hidden = true; this.logEmpty.hidden = false; this.figures(); }

  figures() {
    const { entries, exits } = this.count;
    this.inEl.textContent = entries; this.outEl.textContent = exits;
    this.nowEl.textContent = Math.max(0, this.s.already + entries - exits);
  }

  edit(on) {
    this.editor.set(on);
    this.editBtn.setAttribute("aria-pressed", on);
    this.editBtn.textContent = on ? "Done" : "Move line";
    this.notes();
  }

  notes() {
    if (this.editor.on) this.stage.say("Drag either end, or drag anywhere to draw a new line. Moving it restarts the count.");
    else if (this.s.view === "raw") this.stage.say("Original picture. Nothing is saved.");
    else this.stage.say("");
  }

  take(r, stamp) {
    this.result = r;
    this.count = { entries: r.entries, exits: r.exits };
    this.figures();
    for (const type of r.events) {
      const way = type === "entry" ? "in" : "out";
      this.crossings.push({ t: r.t, way });
      this.log.prepend(h("li", {}, h("time", {}, stamp(r.t)), h(`span.is-${way}`, {}, way === "in" ? "Came in" : "Went out")));
      this.log.hidden = false; this.logEmpty.hidden = true;
      this.onCrossing?.(r.t, way);
    }
    this.perf.update(r.perf);
  }

  paint(st) {
    const tracks = this.result?.tracks ?? [];
    if (this.s.view === "dots") st.blank();
    if (this.s.view === "blur") (this.result?.people ?? []).forEach((box) => st.blur(box));
    st.countLine(this.s.line, this.s.inFrom, this.s.margin);
    for (const { id, box } of tracks) {
      if (this.s.view !== "dots") st.box(box, "#fff", { width: 1.5 });
      const x = (box[0] + box[2]) / 2;
      st.dot(x, box[3], "#fff");
      st.label(`${id}`, x + 10 * st.px, box[3] - 24 * st.px, "#fff");
    }
  }

  fail(message, retry) {
    this.alert.replaceChildren(h("span", {}, message), retry ? h("button.btn", { type: "button", onclick: () => { this.alert.hidden = true; retry(); } }, "Try again") : "");
    this.alert.hidden = false;
  }

  destroy() { this.dead = true; this.running = false; this.model?.close(); this.stage.destroy(); }
}

export class LivePage extends PeoplePage {
  constructor() {
    super("live");
    this.camera = new Camera();
    this.camera.onswitch = () => this.start();
    this.onTurned = () => { this.sendAll({ reset: true }); };
    this.empty = h(".empty", {}, h("h2", {}, "Count people as they cross a line"),
      h("p", {}, "Use this computer's camera, or your iPhone if it is unlocked and nearby. The picture stays on this machine."),
      h("button.btn.main", { type: "button", onclick: () => this.start() }, "Start camera"));
    this.stage.el.prepend(this.empty);
    this.bar = h(".bar", { hidden: true }, this.editBtn, this.swapBtn, this.turnBtn,
      h("button.btn", { type: "button", onclick: () => this.sendAll({ reset: true }) }, "Restart count"),
      h(".row.push", {}, this.camera.select, h("button.btn", { type: "button", onclick: () => this.stop() }, "Stop")));
    this.el = layout("Live count", "Point a camera at a doorway, put the line across the path, and walk through.",
      [this.alert, this.stage.el, this.bar], this.panel);
  }

  async start() {
    const run = this.runId = Symbol();
    this.alert.hidden = true;
    const btn = this.empty.querySelector("button");
    btn.disabled = true; btn.textContent = "Starting camera";
    try {
      await this.camera.start();
      if (this.dead) return this.camera.stop();
      this.model?.close();
      this.model = new Model("people", (why) => { this.stop(); this.fail(why, () => this.start()); });
      await this.model.connect();
    } catch (e) {
      if (this.runId === run) { this.stop(); this.fail(e.message, () => this.start()); }
      return;
    } finally { btn.disabled = false; btn.textContent = "Start camera"; }
    if (this.dead || this.runId !== run) return;
    this.sendAll({ reset: true });
    this.empty.hidden = true; this.bar.hidden = false;
    this.edit(!saved.get("live.placed", false)); // first time: start by placing the line
    saved.set("live.placed", true);
    const t0 = performance.now();
    const wall = () => new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    while (this.runId === run && !this.dead) {
      await nextFrame(this.camera.video);
      if (!grab(this.camera.video, this.buffer, this.s.turn)) continue;
      let r;
      try { r = await this.model.infer(this.buffer, (performance.now() - t0) / 1000); } catch (e) { this.stop(); this.fail(e.message, () => this.start()); return; }
      if (!r || this.runId !== run || this.dead) continue;
      this.take(r, wall);
      this.buffer = this.stage.show(this.buffer);
    }
  }

  stop() {
    this.runId = null;
    this.camera.stop(); this.model?.close();
    this.edit(false); this.stage.clear();
    this.empty.hidden = false; this.bar.hidden = true;
  }

  destroy() { this.runId = null; super.destroy(); this.camera.destroy(); }
}

export class VideoPage extends PeoplePage {
  constructor() {
    super("video");
    this.video = h("video", { muted: true, playsInline: true, preload: "auto" });
    this.file = h("input.sr", { type: "file", accept: "video/*,.mov,.mp4,.m4v,.webm", id: "pick", onchange: () => { this.load(this.file.files[0]); this.file.value = ""; } });
    this.empty = h(".empty", {}, h("h2", {}, "Run the people tracker on a video"),
      h("p", {}, "Drop a file here or choose one. MP4, MOV and WebM work. The video is read in the browser and never copied or saved."),
      h(".row", {}, this.file, h("label.btn.main", { htmlFor: "pick" }, "Choose a video")));
    this.stage.el.prepend(this.empty);
    this.stage.el.classList.add("drop");
    this.go = h("button.btn.main", { type: "button", onclick: () => this.toggle() }, "Run tracker");
    this.seek = h("input", { type: "range", min: 0, max: 1, step: 0.01, value: 0, "aria-label": "Position in video", oninput: () => this.preview(+this.seek.value) });
    this.at = h("span", {}, "0:00"); this.len = h("span", {}, "0:00");
    this.track = h(".track", {}, this.seek);
    this.status = h("p.hint.push", { role: "status" });
    this.controls = h(".picture", { hidden: true },
      h(".line", {}, this.at, this.track, this.len),
      h(".bar", {}, this.go, this.editBtn, this.swapBtn, this.turnBtn,
        h("button.btn", { type: "button", onclick: () => this.file.click() }, "Change video"), this.status));
    this.el = layout("Analyse a video", "Choose a recording, place the line across the path people take, then run the tracker over it.",
      [this.alert, this.stage.el, this.controls], this.panel);
    this.onLineChanged = () => { this.clearTicks(); if (this.state === "done") this.setState("ready"); };
    this.onTurned = () => { this.onLineChanged(); this.zero(); this.preview(this.video.currentTime); };
    this.onCrossing = (t, way) => this.track.append(h(`button.tick.${way}`, { type: "button", disabled: true, title: `${way === "in" ? "Came in" : "Went out"} at ${clock(t)}`,
      "aria-label": `Show the crossing ${way} at ${clock(t)}`, style: `left:calc(8px + (100% - 16px) * ${t / this.video.duration})`, onclick: () => { this.seek.value = t; this.preview(t); } }));
    for (const type of ["dragenter", "dragover", "dragleave", "drop"]) {
      this.el.addEventListener(type, (e) => {
        e.preventDefault();
        this.stage.el.classList.toggle("over", type === "dragenter" || type === "dragover");
        if (type === "drop") this.load(e.dataTransfer.files[0]);
      });
    }
    this.state = "empty";
  }

  setState(state) {
    this.state = state;
    const running = state === "running", busy = running || state === "paused";
    this.go.textContent = { ready: "Run tracker", running: "Pause", paused: "Continue", done: "Run again" }[state];
    this.seek.disabled = busy;
    for (const b of [this.editBtn, this.swapBtn, this.turnBtn]) b.disabled = busy;
    this.settings.querySelectorAll('input[type="range"]').forEach((i) => { i.disabled = busy; });
    this.track.querySelectorAll(".tick").forEach((t) => { t.disabled = busy; });
    this.status.textContent = { ready: "Place the line, then run.", running: "Tracking…", paused: "Paused.", done: this.summary }[state] ?? "";
  }

  clearTicks() { this.track.querySelectorAll(".tick").forEach((t) => t.remove()); }

  async load(file) {
    if (!file) return;
    this.alert.hidden = true;
    this.runId = null;
    this.resume?.();
    if (!/^video\//.test(file.type) && !/\.(mov|mp4|m4v|webm)$/i.test(file.name)) return this.fail(`${file.name} is not a video. Choose an MP4, MOV or WebM file.`);
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = URL.createObjectURL(file);
    try {
      await new Promise((ok, no) => {
        this.video.onloadeddata = ok;
        this.video.onerror = () => no(new Error(`This browser cannot play ${file.name}. Try Safari, or convert it to an H.264 MP4.`));
        this.video.src = this.url;
      });
      if (this.dead) return;
      if (this.model?.ws?.readyState !== 1) {
        this.model = new Model("people", (why) => { this.runId = null; this.setState("ready"); this.fail(why, () => this.load(file)); });
        await this.model.connect();
      }
    } catch (e) { this.reset(); return this.fail(e.message); }
    this.sendAll({ reset: true });
    this.clearTicks();
    this.seek.max = this.video.duration; this.seek.value = 0;
    this.len.textContent = clock(this.video.duration);
    this.empty.hidden = true; this.stage.el.classList.remove("drop"); this.controls.hidden = false;
    this.summary = "";
    await this.preview(0.05);
    this.setState("ready");
    this.edit(true);
  }

  reset() { this.stage.clear(); this.empty.hidden = false; this.stage.el.classList.add("drop"); this.controls.hidden = true; this.state = "empty"; }

  /** Show one frame with its detections. Never touches the counts. */
  async preview(t) {
    this.at.textContent = clock(t);
    this.wanted = t;
    if (this.previewing) return; // the loop below picks up the newest position
    this.previewing = true;
    try {
      while (this.wanted != null && !this.dead) {
        const to = this.wanted; this.wanted = null;
        await this.seekTo(to);
        if (!grab(this.video, this.buffer, this.s.turn)) continue;
        const r = await this.model.infer(this.buffer, to);
        if (!r || this.dead) continue;
        this.result = r;
        this.buffer = this.stage.show(this.buffer);
      }
    } catch (e) { this.fail(e.message); } finally { this.previewing = false; }
  }

  toggle() {
    if (this.state === "running") this.setState("paused");
    else if (this.state === "paused") { this.setState("running"); this.resume?.(); }
    else this.run();
  }

  seekTo(t) {
    return new Promise((ok) => {
      const id = setTimeout(ok, 1500); // a seek to the current position may never report back
      this.video.onseeked = () => { clearTimeout(id); ok(); };
      this.video.currentTime = t;
    });
  }

  /** Steps through the footage at a fixed interval instead of playing it. Every
      step is analysed however fast this computer is, so the count is repeatable. */
  async run() {
    const run = this.runId = Symbol();
    this.edit(false);
    this.clearTicks();
    this.setState("running");
    while (this.previewing) await new Promise((r) => setTimeout(r, 20));
    this.sendAll({ reset: true });
    const started = performance.now(), end = this.video.duration;
    let frames = 0;
    for (let t = 0; t < end; t = ++frames * STEP) {
      if (this.state === "paused") await new Promise((ok) => { this.resume = ok; });
      if (this.runId !== run || this.dead) return;
      await this.seekTo(t);
      if (!grab(this.video, this.buffer, this.s.turn)) continue;
      let r;
      try { r = await this.model.infer(this.buffer, t); } catch (e) { this.runId = null; this.setState("ready"); return this.fail(e.message); }
      if (!r || this.runId !== run || this.dead) return;
      this.take(r, clock);
      this.buffer = this.stage.show(this.buffer);
      this.seek.value = t; this.at.textContent = clock(t);
    }
    if (this.runId !== run || this.dead) return;
    this.summary = `Finished: ${frames.toLocaleString()} frames in ${clock((performance.now() - started) / 1000)}.`
      + (this.crossings.length ? " Select a mark on the timeline to see that crossing." : " Nobody crossed the line.");
    this.setState("done");
  }

  destroy() {
    this.runId = null;
    super.destroy();
    this.resume?.();
    this.video.onerror = null; this.video.removeAttribute("src"); this.video.load();
    if (this.url) URL.revokeObjectURL(this.url);
  }
}

export function layout(title, intro, picture, panel) {
  return h("div", {}, h(".head", {}, h("h1", {}, title), h("p", {}, intro)), h(".work", {}, h(".picture", {}, picture), panel));
}
export { INK };
