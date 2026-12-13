// Shelf watch: remember what is there, notice what goes.
import { h, saved, Model, Stage, Camera, Performance, slider, grab, nextFrame, INK } from "./core.js";
import { layout } from "./people.js";

export class ShelfPage {
  constructor(info) {
    this.conf = saved.get("shelf.conf", 0.35);
    this.buffer = document.createElement("canvas");
    this.stage = new Stage();
    this.stage.paint = (st) => this.paint(st);
    this.camera = new Camera();
    this.camera.onswitch = () => this.start();
    this.alert = h(".alert", { hidden: true, role: "alert" });
    this.empty = h(".empty", {}, h("h2", {}, "Notice when something is taken"),
      h("p", {}, "Put a few things in view, such as a bottle, a cup and a book. The app remembers them, then tells you when one goes."),
      h("button.btn.main", { type: "button", onclick: () => this.start() }, "Start camera"));
    this.stage.el.prepend(this.empty);
    this.bar = h(".bar", { hidden: true },
      h("button.btn.main", { type: "button", onclick: () => this.model.config({ baseline: true }) }, "Remember these items"),
      h(".row.push", {}, this.camera.select, h("button.btn", { type: "button", onclick: () => this.stop() }, "Stop")));
    this.onEl = h("dd.is-in", {}, "–"); this.goneEl = h("dd.is-out", {}, "–"); this.newEl = h("dd", {}, "–");
    this.items = h("ul.items"); this.itemsEmpty = h("p.hint", {}, "Remembered items are listed here.");
    this.log = h("ol.log", { hidden: true, tabIndex: 0, "aria-label": "Shelf activity" }); this.logEmpty = h("p.hint", {}, "Nothing has been taken yet.");
    this.perf = new Performance();
    const panel = h("aside.panel", { "aria-label": "Results and settings" },
      h("section", {}, h("h2", {}, "Shelf"), h("dl.figures", {},
        h("div", {}, h("dt", {}, "Present"), this.onEl), h("div", {}, h("dt", {}, "Taken"), this.goneEl), h("div", {}, h("dt", {}, "Extra"), this.newEl)),
        this.itemsEmpty, this.items),
      h("section", {}, h("h2", {}, "Settings"), slider({ label: "Detection confidence", min: 0.1, max: 0.8, step: 0.05, value: this.conf,
        format: (v) => `${Math.round(v * 100)}%`, help: "Lower it if an item is not picked up.",
        onchange: (v) => { this.conf = v; saved.set("shelf.conf", v); this.model?.config({ conf: v }); } }),
        h("details", {}, h("summary.hint", {}, `The ${info.shelf_classes.length} things it can recognise`), h("p.hint", {}, info.shelf_classes.join(", ")))),
      h("section", {}, h("h2", {}, "Activity"), this.logEmpty, this.log), this.perf.el);
    this.el = layout("Shelf watch", "Detects the items in view, remembers them, and flags any that disappear.", [this.alert, this.stage.el, this.bar], panel);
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
      this.model = new Model("shelf", (why) => { this.stop(); this.fail(why); });
      await this.model.connect();
    } catch (e) {
      if (this.runId === run) { this.stop(); this.fail(e.message); }
      return;
    } finally { btn.disabled = false; btn.textContent = "Start camera"; }
    if (this.dead || this.runId !== run) return;
    this.model.config({ conf: this.conf });
    this.empty.hidden = true; this.bar.hidden = false;
    const t0 = performance.now();
    while (this.runId === run && !this.dead) {
      await nextFrame(this.camera.video);
      if (!grab(this.camera.video, this.buffer)) continue;
      let r;
      try { r = await this.model.infer(this.buffer, (performance.now() - t0) / 1000); } catch (e) { this.stop(); this.fail(e.message); return; }
      if (!r || this.runId !== run || this.dead) continue;
      this.take(r);
      this.buffer = this.stage.show(this.buffer);
    }
  }

  take(r) {
    this.result = r;
    this.perf.update(r.perf);
    const ready = r.baseline != null;
    this.stage.say(ready ? "" : r.present.length ? "Hold still for two seconds to remember these items." : "Nothing recognised yet. Move an item into view.");
    this.onEl.textContent = ready ? r.present.length : "–";
    this.goneEl.textContent = ready ? r.missing.length : "–";
    this.newEl.textContent = ready ? r.added.length : "–";
    const rows = ready ? [...r.missing.map((d) => [d.cls, "Taken", "out"]), ...r.present.map((d) => [d.cls, "Present", "in"])] : [];
    const key = JSON.stringify(rows) + r.log.length;
    if (key === this.shownKey) return;
    this.shownKey = key;
    this.itemsEmpty.hidden = rows.length > 0;
    this.items.replaceChildren(...rows.map(([name, text, way]) => h("li", {}, name[0].toUpperCase() + name.slice(1), h(`span.is-${way}`, {}, text))));
    const log = [...r.log].reverse();
    this.log.hidden = !log.length; this.logEmpty.hidden = !!log.length;
    this.log.replaceChildren(...log.map((line) => {
      const [time, ...rest] = line.split(" ");
      const text = rest.join(" ").replace("baseline set:", "remembered").replace("TAKEN", "taken");
      return h("li", {}, h("time", {}, time), h(`span${/taken$/.test(text) ? ".is-out" : ""}`, {}, text[0].toUpperCase() + text.slice(1)));
    }));
  }

  paint(st) {
    const r = this.result;
    if (!r) return;
    r.people.forEach((box) => st.blur(box));
    for (const d of r.added) { st.box(d.box, "#fff", { width: 1.5 }); st.label(d.cls, d.box[0], d.box[1] - 24 * st.px, "#fff"); }
    for (const d of r.present) { st.box(d.box, INK.in, { width: 2.5 }); st.label(`${d.cls} ${Math.round(d.conf * 100)}%`, d.box[0], d.box[1] - 24 * st.px, INK.in); }
    for (const d of r.missing) { st.box(d.box, INK.out, { width: 3, dash: true }); st.label(`${d.cls} taken`, d.box[0], d.box[1] - 24 * st.px, INK.out); }
  }

  fail(message) {
    this.alert.replaceChildren(h("span", {}, message), h("button.btn", { type: "button", onclick: () => this.start() }, "Try again"));
    this.alert.hidden = false;
  }

  stop() { this.runId = null; this.camera.stop(); this.model?.close(); this.stage.clear(); this.empty.hidden = false; this.bar.hidden = true; }
  destroy() { this.dead = true; this.runId = null; this.model?.close(); this.camera.destroy(); this.stage.destroy(); }
}
