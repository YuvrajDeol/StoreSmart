// How it works: one picture, taken through the detection pipeline step by step.
import { h, Model, Stage, Camera, slider, grab, INK } from "./core.js";
import { nms, above, choices } from "./logic.js";
import { layout } from "./people.js";

const pct = (v) => `${Math.round(v * 100)}%`;
const START = { conf: 0.35, iou: 0.45 };

const STEPS = [
  { name: "Picture", title: "Start with a picture",
    text: (d) => `This frame is ${d.w} × ${d.h} pixels. To the model it is only numbers: ${(d.w * d.h * 3 / 1e6).toFixed(1)} million of them, one each for red, green and blue.` },
  { name: "Resize", title: "Fit it to the model",
    text: ({ letterbox: l, w, h: hgt }) => `The model wants a ${l.size} × ${l.size} square. The picture is scaled by ${l.scale.toFixed(2)}, from ${w} × ${hgt} to ${l.new_w} × ${l.new_h}, and grey fills the rest. Stretching it instead would squash people and hurt accuracy.`,
    note: "On this computer the spare grey is trimmed to save time. A fixed-size chip gets the full square." },
  { name: "Guess", title: "Make far too many guesses", ask: "How many boxes does the model suggest here?", truth: (d) => d.candidates.length,
    text: () => "In a single pass the model proposes boxes all over the picture, each with a confidence score. Most are wrong, and many are the same object more than once.",
    note: "These are lightly filtered: confidence above 1%, near-identical boxes already merged. The raw output has 8,400 boxes for a full square." },
  { name: "Confidence", title: "Drop the weak guesses", ask: "How many boxes are left above 50% confidence?", truth: (d) => above(d.candidates, 0.5).length,
    text: () => "Move the slider. Set it low and you keep false alarms. Set it high and you lose real objects. Every detector has to pick a point in between." },
  { name: "Overlap", title: "Merge the duplicates", ask: "With overlap set to 45%, how many boxes remain?", truth: (d, s) => nms(above(d.candidates, s.conf), 0.45).length,
    text: () => "When two boxes of the same kind overlap too much, the more confident one wins. This is non-maximum suppression. Boxes it removes are dashed." },
  { name: "Result", title: "What the app uses",
    text: (d, s) => { const n = nms(above(d.candidates, s.conf), s.iou).length;
      return `${d.candidates.length} guesses became ${n} ${n === 1 ? "object" : "objects"} in ${d.ms.toFixed(0)} ms on this computer. The people counter follows the people from frame to frame. Shelf watch follows the items.`; } },
];

export class LearnPage {
  constructor() {
    this.s = { ...START };
    this.stage = new Stage();
    this.stage.paint = (st) => this.paint(st);
    this.camera = new Camera();
    this.alert = h(".alert", { hidden: true, role: "alert" });
    this.file = h("input.sr", { type: "file", accept: "image/*", id: "pic", onchange: () => { this.fromFile(this.file.files[0]); this.file.value = ""; } });
    this.camBtn = h("button.btn.main", { type: "button", onclick: () => this.fromCamera() }, "Take a picture");
    this.empty = h(".empty", {}, h("h2", {}, "See how a detector thinks"),
      h("p", {}, "Take a picture with a few everyday things in it. You will follow it through six steps and guess the outcome of three."),
      h(".row", {}, this.camBtn, this.file, h("label.btn", { htmlFor: "pic" }, "Choose a picture")));
    this.stage.el.prepend(this.empty);
    this.nav = h("nav.steps", { hidden: true, "aria-label": "Steps" }, STEPS.map((s, i) => h("button", { type: "button", onclick: () => this.go(i) }, `${i + 1}. ${s.name}`)));
    this.card = h("section", { "aria-live": "polite" });
    this.scoreEl = h("section");
    this.panel = h("aside.panel", { "aria-label": "Explanation" }, this.card, this.scoreEl);
    this.intro();
    this.el = layout("How it works", "Both tools in this lab rest on one object detector, YOLOv8 nano. This is what it does to every frame.",
      [this.alert, this.nav, this.stage.el], this.panel);
  }

  intro() {
    this.card.replaceChildren(h("h2", {}, "Six steps, one picture"), h("ol.items", {}, STEPS.map((s, i) => h("li", {}, `${i + 1}. ${s.title}`))));
    this.scoreEl.hidden = true;
  }

  async fromCamera() {
    this.camBtn.disabled = true; this.camBtn.textContent = "Opening camera";
    try {
      await this.camera.start();
      for (let n = 3; n > 0 && !this.dead; n--) { // time to settle exposure, and to hold something up
        this.camBtn.textContent = `Taking it in ${n}`;
        await new Promise((r) => setTimeout(r, 800));
      }
      if (!this.dead) await this.analyse(this.camera.video);
    } catch (e) { this.fail(e.message); } finally { this.camera.stop(); this.camBtn.disabled = false; this.camBtn.textContent = "Take a picture"; }
  }

  async fromFile(file) {
    if (!file) return;
    const url = URL.createObjectURL(file), img = new Image();
    try {
      img.src = url;
      await img.decode().catch(() => { throw new Error(`${file.name} could not be opened. Choose a JPEG or PNG.`); });
      await this.analyse(img);
    } catch (e) { this.fail(e.message); } finally { URL.revokeObjectURL(url); }
  }

  async analyse(source) {
    this.alert.hidden = true;
    const shot = document.createElement("canvas");
    if (!grab(source, shot)) throw new Error("The picture was empty. Try again.");
    const model = new Model("explain");
    await model.connect();
    let d;
    try { d = await model.infer(shot, 0); } finally { model.close(); }
    if (!d) throw new Error("The model did not answer. Try again.");
    if (this.dead) return;
    this.data = d;
    this.s = { ...START };
    this.answers = {};
    this.options = {}; this.picked = {}; this.truths = {};
    this.shot = shot;
    this.square = this.letterbox(shot, d.letterbox);
    this.empty.hidden = true; this.nav.hidden = false;
    this.go(0);
  }

  letterbox(shot, l) {
    const cv = document.createElement("canvas");
    cv.width = cv.height = l.size;
    const c = cv.getContext("2d");
    c.fillStyle = "rgb(114,114,114)"; c.fillRect(0, 0, l.size, l.size);
    c.drawImage(shot, l.pad_x, l.pad_y, l.new_w, l.new_h);
    return cv;
  }

  go(i) {
    this.step = i;
    const s = STEPS[i], d = this.data;
    [...this.nav.children].forEach((b, n) => { n === i ? b.setAttribute("aria-current", "step") : b.removeAttribute("aria-current"); b.classList.toggle("done", n < i); });
    const asked = s.ask && this.answers[i] == null;
    this.card.replaceChildren(h("h2", {}, s.title), h("p", {}, s.text(d, this.s)), s.note ? h("p.hint", {}, s.note) : "", s.ask ? this.quiz(i) : "", asked ? "" : this.dial(i),
      h(".row", {}, i ? h("button.btn", { type: "button", onclick: () => this.go(i - 1) }, "Back") : "",
        i < STEPS.length - 1 ? h(`button.btn${asked ? "" : ".main"}`, { type: "button", onclick: () => this.go(i + 1) }, asked ? "Skip" : "Next")
          : h("button.btn.main", { type: "button", onclick: () => this.again() }, "Use another picture")));
    const done = Object.values(this.answers), right = done.filter(Boolean).length;
    this.scoreEl.hidden = !done.length;
    this.scoreEl.replaceChildren(h("h2", {}, "Your guesses"), h("p", {}, `${right} right out of ${done.length} answered.`));
    this.stage.say(asked ? "Make your guess to see the boxes." : "");
    this.stage.show(i === 1 ? this.square : this.shot);
  }

  quiz(i) {
    const answered = this.answers[i] != null;
    const truth = answered ? this.truths[i] : STEPS[i].truth(this.data, this.s);
    // Step 5 depends on the confidence chosen in step 4, so refresh unanswered options.
    if (!answered) this.options[i] = choices(truth);
    return h("fieldset.field", {}, h("legend.lab", {}, STEPS[i].ask), h(".answers", {}, this.options[i].map((n) =>
      h(`button.btn${answered && n === truth ? ".right" : answered && n === this.picked[i] ? ".wrong" : ""}`, { type: "button", disabled: answered, onclick: () => {
        this.picked[i] = n; this.truths[i] = truth;
        this.answers[i] = n === truth;
        this.go(i);
      } }, n))),
      answered ? h("p", {}, this.answers[i] ? "Right." : `It was ${truth}.`) : "");
  }

  dial(i) {
    const out = h("p", { role: "status" });
    const count = () => {
      const a = above(this.data.candidates, this.s.conf);
      out.textContent = i === 3 ? `${a.length} of ${this.data.candidates.length} boxes kept.` : `${a.length} boxes become ${nms(a, this.s.iou).length}.`;
    };
    if (i !== 3 && i !== 4) return "";
    count();
    const key = i === 3 ? "conf" : "iou";
    return h(".field", {}, slider({ label: i === 3 ? "Minimum confidence" : "Overlap allowed", min: 0.05, max: 0.95, step: 0.05, value: this.s[key], format: pct,
      oninput: (v) => { this.s[key] = v; count(); this.stage.draw(); } }), out);
  }

  paint(st) {
    const d = this.data, i = this.step;
    if (!d) return;
    const people = above(d.candidates, 0.25).filter((b) => b.cls === "person");
    if (i === 1) {
      const l = d.letterbox, k = l.new_w / d.w;
      for (const p of people) st.blur([p.box[0] * k + l.pad_x, p.box[1] * k + l.pad_y, p.box[2] * k + l.pad_x, p.box[3] * k + l.pad_y]);
      return;
    }
    people.forEach((p) => st.blur(p.box));
    if (i < 2 || (STEPS[i].ask && this.answers[i] == null)) return;
    const named = (b, colour) => { st.box(b.box, colour, { width: 2.5 }); st.label(`${b.cls} ${pct(b.conf)}`, b.box[0], b.box[1] - 24 * st.px, colour); };
    if (i === 2) return d.candidates.forEach((b) => st.box(b.box, "#fff", { width: 1.5, alpha: 0.35 + b.conf * 0.65 }));
    const strong = above(d.candidates, this.s.conf);
    if (i === 3) return strong.forEach((b) => named(b, INK.in));
    const kept = nms(strong, this.s.iou);
    if (i === 4) strong.filter((b) => !kept.includes(b)).forEach((b) => st.box(b.box, INK.out, { dash: true, width: 2 }));
    kept.forEach((b) => named(b, INK.in));
  }

  again() { this.data = null; this.stage.clear(); this.stage.say(""); this.empty.hidden = false; this.nav.hidden = true; this.intro(); }

  fail(message) { this.alert.replaceChildren(h("span", {}, message)); this.alert.hidden = false; }
  destroy() { this.dead = true; this.camera.destroy(); this.stage.destroy(); }
}
