import { demoOpenAt, demoReveal, progress, stepFor } from "./scene-math";

const motion = matchMedia("(min-width: 1000px) and (pointer: fine) and (prefers-reduced-motion: no-preference)");
const root = document.documentElement;
const header = document.querySelector("header")!;
const scenes = [...document.querySelectorAll<HTMLElement>("[data-scene]")];
const workflow = document.querySelector<HTMLElement>("#workflows")!;
const captions = [...workflow.querySelectorAll<HTMLElement>(".captions li")];
const jumps = workflow.querySelectorAll<HTMLAnchorElement>("[data-jump]");
const incoming = workflow.querySelectorAll<SVGCircleElement>("[data-incoming]");
const frame = document.querySelector<HTMLIFrameElement>("#demo iframe")!;
const demoParams = new URLSearchParams({ tab: "workflows", workflow: workflow.dataset.workflow!, theme: "dark" });
const demoSearch = "?" + demoParams;
const demoURL = "/demo/" + demoSearch;
let navObserver: IntersectionObserver;
let viewport = 0;
let current = -1;
let pending = false;
let jump: { scene: string; p: number; behavior?: ScrollBehavior } | undefined;

// IntersectionObserver percentages use the root's width, even on the vertical axis.
function watchNav(height: number) {
  navObserver?.disconnect();
  navObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) header.dataset.tone = (entry.target as HTMLElement).dataset.tone;
      }
    },
    { rootMargin: `0px 0px ${64 - height}px 0px` },
  );
  document.querySelectorAll("main [data-tone]").forEach((section) => navObserver.observe(section));
}

const reveal = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    entry.target.classList.add("in");
    reveal.unobserve(entry.target);
  }
});
document.querySelectorAll("[data-reveal]").forEach((el) => reveal.observe(el));

function showStep(step: number) {
  if (step === current) return;
  current = step;
  workflow.dataset.step = String(step);
  captions.forEach((caption, i) => caption.classList.toggle("current", i === step));
  for (const link of jumps) {
    if (Number(link.dataset.jump) === step) link.setAttribute("aria-current", "step");
    else link.removeAttribute("aria-current");
  }
  for (const dot of incoming) dot.classList.toggle("current", Number(dot.dataset.incoming) === step);
}

// Batch cursor targets with the scene reads. The springs can then run between
// scroll events without querying layout, even when all three agents retarget.
const heroTargets = document.querySelectorAll("#top :is(.eyebrow, h1, .lede, .claims)");
const readTargets = document.querySelectorAll("section[data-tone=read] :is(h2, .cell h3, summary)");
const links = document.querySelectorAll(".btn, a[href]");
export type CursorView = {
  y: number;
  width: number;
  height: number;
  tone: "scene" | "read";
  targets: DOMRect[];
  links: DOMRect[];
};
let placeCursors: ((view: CursorView) => void) | undefined;
export function watchCursorTargets(place: (view: CursorView) => void) {
  placeCursors = place;
  schedule();
}

function updateCursors(hero: boolean, reading: boolean, y: number, height: number) {
  const visible =
    motion.matches && (hero || reading)
      ? [...(hero ? heroTargets : readTargets)]
          .map((el) => el.getBoundingClientRect())
          .filter((rect) => rect.top > 70 && rect.bottom < height - 42)
      : [];
  const obstacles = visible.length
    ? [...links]
        .flatMap((el) => [...el.getClientRects()])
        .filter((rect) => rect.bottom > 0 && rect.top < height)
        .sort((a, b) => b.bottom - a.bottom)
    : [];
  placeCursors?.({ y, width: innerWidth, height, tone: hero ? "scene" : "read", targets: visible, links: obstacles });
}

function render() {
  pending = false;
  const y = window.scrollY;
  const height = innerHeight;
  const bounds = scenes.map((section) => ({ section, rect: section.getBoundingClientRect() }));

  if (height !== viewport) {
    viewport = height;
    watchNav(height);
  }
  for (const { section, rect } of bounds) {
    const scene = section.dataset.scene;
    const top = y + rect.top;
    const p = progress(y, top, rect.height, scene === "hero" ? 0 : height);
    const value = String(p);
    if (section.style.getPropertyValue("--p") !== value) section.style.setProperty("--p", value);
    if (scene === "workflow") showStep(stepFor(p, captions.length));
    if (scene === "demo") {
      if (!frame.hasAttribute("src") && rect.top <= 2 * height && rect.bottom >= -height) frame.src = demoURL;
      const interactive = !motion.matches || p >= demoOpenAt;
      frame.toggleAttribute("inert", !interactive);
      section.toggleAttribute("data-interactive", interactive);
      const demo = frame.contentDocument?.documentElement;
      const mode = motion.matches ? "scaled" : "static";
      if (demo && demo.dataset.window !== mode) demo.dataset.window = mode;
      if (motion.matches) {
        const { scale, radius, barTop } = demoReveal(p, height);
        section.style.setProperty("--scale", String(scale));
        section.style.setProperty("--radius", `${radius}px`);
        section.style.setProperty("--bar-top", `${barTop}px`);
        // Keep the app controls clear of both bars without resizing the iframe.
        demo?.style.setProperty("--bar-top", `${barTop}px`);
      }
    }
    if (jump && jump.scene === scene) {
      scrollTo({ top: Math.ceil(top + jump.p * (rect.height - height)), behavior: jump.behavior ?? "smooth" });
      jump = undefined;
    }
  }
  // Measure the links after applying this frame's hero transform, including
  // when a single anchor jump takes us all the way back to the hero.
  updateCursors(bounds[0].rect.bottom > 64, bounds[bounds.length - 1].rect.bottom < height, y, height);
}

function schedule() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(render);
}

for (const link of jumps) {
  link.addEventListener("click", (event) => {
    if (!motion.matches || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    jump = { scene: "workflow", p: (Number(link.dataset.jump) + 0.5) / captions.length };
    schedule();
  });
}

// Tabbing through the graph can reach the last caption before scrolling to it.
workflow.querySelector(".workflow-actions")!.addEventListener("focusin", () => {
  if (!motion.matches || current === captions.length - 1) return;
  jump = { scene: "workflow", p: 1 - 0.5 / captions.length, behavior: "instant" };
  schedule();
});

workflow.querySelector<HTMLAnchorElement>('a[href="#demo"]')!.addEventListener("click", (event) => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (frame.contentWindow?.location.search !== demoSearch) frame.src = demoURL;
  if (!motion.matches) return;
  event.preventDefault();
  history.pushState(null, "", "#demo");
  jump = { scene: "demo", p: demoOpenAt };
  schedule();
});

const copy = workflow.querySelector<HTMLButtonElement>("[data-copy]")!;
const status = workflow.querySelector<HTMLElement>(".copy-status")!;
let clearStatus: number;
copy.addEventListener("click", async () => {
  const command = copy.querySelector("code")!;
  try {
    await navigator.clipboard.writeText(command.textContent!);
    status.textContent = "Copied";
  } catch {
    const range = document.createRange();
    range.selectNodeContents(command);
    const selection = getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    status.textContent = "Selected for copying";
  }
  clearTimeout(clearStatus);
  clearStatus = window.setTimeout(() => (status.textContent = ""), 2400);
});

addEventListener("scroll", schedule, { passive: true });
addEventListener("resize", schedule);
document.fonts.ready.then(schedule);
document.addEventListener("transitionend", (event) => {
  if (event.propertyName === "transform" && (event.target as Element).matches("[data-reveal]")) schedule();
});
frame.addEventListener("load", schedule);
function setMotion() {
  root.toggleAttribute("data-motion", motion.matches);
  schedule();
}
motion.addEventListener("change", setMotion);
new ResizeObserver(schedule).observe(document.body);
setMotion();
