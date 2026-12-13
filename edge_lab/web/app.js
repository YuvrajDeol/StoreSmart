import { LivePage, VideoPage } from "./people.js";
import { ShelfPage } from "./shelf.js";
import { LearnPage } from "./learn.js";

const PAGES = { live: LivePage, video: VideoPage, shelf: ShelfPage, learn: LearnPage };
const main = document.getElementById("main");
const info = await (await fetch("api/info")).json();
const device = { mps: "Apple GPU", cpu: "CPU" }[info.device] ?? `GPU ${info.device}`;
document.getElementById("engine").textContent = `${info.model.replace("yolov8n", "YOLOv8n")} on ${device}, ${info.imgsz} px`;

let page, first = true;
function route() {
  const key = location.hash.slice(1) in PAGES ? location.hash.slice(1) : "live";
  page?.destroy();
  page = new PAGES[key](info);
  main.replaceChildren(page.el);
  document.title = `${page.el.querySelector("h1").textContent} | Edge Vision Lab`;
  for (const a of document.querySelectorAll(".top nav a")) {
    a.hash === "#" + key ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current");
  }
  if (!first) { main.focus({ preventScroll: true }); scrollTo(0, 0); }
  first = false;
}
addEventListener("hashchange", () => { if (location.hash !== "#main") route(); });
route();
