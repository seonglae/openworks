import { describe, expect, it } from "vitest";
import {
  createActiveTimer,
  createQueue,
  deviceClass,
  cssPath,
  describeTarget,
  isBotAgent,
  isOutbound,
  labelTarget,
  nextScrollMilestones,
  pageIdFromPath,
  randomId,
  sanitizeText,
  scrollRatio,
  utmFromSearch,
} from "../public/telemetry-core.js";
describe("pageIdFromPath", () => {
  it("uses canonical paths for the homepage, demo and published docs", () => {
    expect(pageIdFromPath("/")).toBe("/");
    expect(pageIdFromPath("/index.html")).toBe("/");
    expect(pageIdFromPath("/demo")).toBe("/demo");
    expect(pageIdFromPath("/demo/")).toBe("/demo");
    expect(pageIdFromPath("/demo/index.html")).toBe("/demo");
    expect(pageIdFromPath("/docs/")).toBe("/docs");
    expect(pageIdFromPath("/docs/agents/index.html")).toBe("/docs/agents");
    expect(pageIdFromPath("/docs/agents?tag=x")).toBe("/docs/agents");
  });
  it("never tracks demo assets, login or unknown paths as page visits", () => {
    for (const path of ["/demo/missing.js", "/login", "/docs/unknown", "/whatever"]) {
      expect(pageIdFromPath(path)).toBeNull();
    }
  });
});
describe("isBotAgent", () => {
  it("catches crawlers and automation", () => {
    expect(isBotAgent("Mozilla/5.0 (compatible; Googlebot/2.1)")).toBe(true);
    expect(isBotAgent("HeadlessChrome/120")).toBe(true);
    expect(isBotAgent("Mozilla/5.0 Safari/605", true)).toBe(true);
  });
  it("leaves real browsers alone", () => {
    expect(isBotAgent("Mozilla/5.0 (Macintosh) Safari/605.1.15")).toBe(false);
  });
});
describe("labelTarget", () => {
  const element = (attrs: Record<string, string>, parent: unknown = null) => ({
    tagName: attrs.tagName ?? "DIV",
    id: attrs.id ?? "",
    getAttribute: (name: string) => attrs[name] ?? null,
    parentElement: parent,
  });
  it("prefers an explicit label over an id", () => {
    expect(labelTarget(element({ "data-openworks-label": "theme", id: "x" }))).toBe("theme");
  });
  it("walks up to the ancestor that carries the identity", () => {
    const parent = element({ id: "steering-slider" });
    expect(labelTarget(element({ tagName: "SPAN" }, parent))).toBe("steering-slider");
  });
  it("falls back to the tag name", () => {
    expect(labelTarget(element({ tagName: "BUTTON" }))).toBe("button");
  });
});
/**
 * A DOM stand-in with parents, siblings and text, which is the minimum needed to
 * reproduce what a framework-rendered page actually hands the tracker.
 */
interface FakeNode {
  tagName: string;
  id: string;
  textContent: string;
  parentElement: FakeNode | null;
  children: FakeNode[];
  getAttribute: (name: string) => string | null;
}
function node(
  tagName: string,
  options: {
    id?: string;
    text?: string;
    attrs?: Record<string, string>;
  } = {},
): FakeNode {
  const attrs = options.attrs ?? {};
  const self: FakeNode = {
    tagName,
    id: options.id ?? "",
    textContent: options.text ?? "",
    parentElement: null,
    children: [],
    getAttribute: (name: string) => {
      if (name === "id") {
        return options.id ?? null;
      }
      return attrs[name] ?? null;
    },
  };
  return self;
}
function adopt(parent: FakeNode, ...kids: FakeNode[]): FakeNode {
  for (const kid of kids) {
    kid.parentElement = parent;
    parent.children.push(kid);
    if (kid.textContent) {
      parent.textContent += kid.textContent;
    }
  }
  return parent;
}
describe("labelTarget on a framework-rendered page", () => {
  // The case that filled a whole trace with "click root": React mounts into
  // #root, the controls it renders carry no attribute of their own, and the
  // ancestor walk found the mount point for every one of them.
  it("names the button rather than the app it lives in", () => {
    const button = node("BUTTON", { text: "Run simulation" });
    adopt(node("DIV", { id: "root" }), adopt(node("DIV"), button));
    expect(labelTarget(button)).toBe("Run simulation");
  });
  it("still climbs when the element itself says nothing", () => {
    const span = node("SPAN");
    adopt(node("DIV", { id: "steering-slider" }), span);
    expect(labelTarget(span)).toBe("steering-slider");
  });
  it("refuses an id a framework minted for itself", () => {
    const button = node("BUTTON");
    adopt(node("DIV", { id: ":r7:" }), button);
    expect(labelTarget(button)).toBe("button");
  });
  it("prefers an explicit label over the text", () => {
    expect(labelTarget(node("BUTTON", { text: "Run", attrs: { "data-openworks-label": "run-sim" } }))).toBe("run-sim");
  });
  it("does not take a whole container as a name", () => {
    expect(labelTarget(node("DIV", { text: "x".repeat(400), attrs: { role: "button" } }))).toBe("div");
  });
});
describe("cssPath", () => {
  it("stops at a stable id, which is already unique", () => {
    const button = node("BUTTON");
    adopt(node("DIV", { id: "controls" }), button);
    expect(cssPath(button)).toBe("#controls > button");
  });
  it("separates siblings of the same tag", () => {
    const first = node("BUTTON");
    const second = node("BUTTON");
    adopt(node("DIV", { id: "controls" }), first, second);
    expect(cssPath(second)).toBe("#controls > button:nth-of-type(2)");
    expect(cssPath(first)).toBe("#controls > button:nth-of-type(1)");
  });
  it("walks past a generated id instead of anchoring to it", () => {
    const button = node("BUTTON");
    adopt(node("DIV", { id: "root" }), adopt(node("SECTION", { id: "css-1a2b3c" }), button));
    expect(cssPath(button)).toBe("#root > section > button");
  });
  it("has nothing to say about nothing", () => {
    expect(cssPath(null)).toBeUndefined();
  });
});
describe("describeTarget", () => {
  it("carries the name and the way back to the element", () => {
    const button = node("BUTTON", { text: "Run" });
    adopt(node("DIV", { id: "controls" }), button);
    expect(describeTarget(button)).toEqual({
      label: "Run",
      selector: "#controls > button",
      text: undefined,
      role: "button",
    });
  });
  it("keeps the text when the label came from somewhere else", () => {
    const button = node("BUTTON", { text: "Run", attrs: { "aria-label": "start" } });
    adopt(node("DIV", { id: "controls" }), button);
    expect(describeTarget(button).text).toBe("Run");
  });
});
describe("scroll tracking", () => {
  it("reports only newly crossed milestones", () => {
    expect(nextScrollMilestones(0, 0.6)).toEqual([25, 50]);
    expect(nextScrollMilestones(50, 0.6)).toEqual([]);
    expect(nextScrollMilestones(50, 1)).toEqual([75, 100]);
  });
  it("treats a page shorter than the viewport as fully read", () => {
    expect(scrollRatio(0, 900, 700)).toBe(1);
    expect(scrollRatio(0, 500, 2000)).toBeCloseTo(0.25);
  });
});
describe("createActiveTimer", () => {
  it("counts only the visible stretches", () => {
    const timer = createActiveTimer();
    timer.start(1000);
    timer.stop(3000);
    expect(timer.total(9000)).toBe(2000);
    timer.start(9000);
    expect(timer.total(10000)).toBe(3000);
  });
  it("ignores a second start while already running", () => {
    const timer = createActiveTimer();
    timer.start(0);
    timer.start(500);
    expect(timer.total(1000)).toBe(1000);
  });
  it("stops counting a visible tab that nobody is touching", () => {
    const timer = createActiveTimer({ graceMs: 60000 });
    timer.start(0);
    timer.activity(30000);
    expect(timer.total(4000000)).toBe(90000);
  });
  it("drops the idle gap instead of back-filling it when the reader returns", () => {
    const timer = createActiveTimer({ graceMs: 60000 });
    timer.start(0);
    timer.activity(10000);
    // Away for an hour, then back.
    timer.activity(3610000);
    expect(timer.total(3615000)).toBe(70000 + 5000);
  });
  it("keeps counting while the reader keeps acting", () => {
    const timer = createActiveTimer({ graceMs: 60000 });
    timer.start(0);
    for (let t = 10000; t <= 300000; t += 10000) {
      timer.activity(t);
    }
    expect(timer.total(300000)).toBe(300000);
  });
  it("caps a stretch that ends while idle at the grace deadline", () => {
    const timer = createActiveTimer({ graceMs: 60000 });
    timer.start(0);
    timer.activity(5000);
    timer.stop(900000);
    expect(timer.total(900000)).toBe(65000);
  });
  it("survives activity arriving before any start", () => {
    const timer = createActiveTimer({ graceMs: 60000 });
    timer.activity(1000);
    expect(timer.total(2000)).toBe(1000);
  });
});
describe("createQueue", () => {
  it("numbers events and flushes on demand", () => {
    const flushed: unknown[][] = [];
    const queue = createQueue({ onFlush: (batch) => flushed.push(batch) });
    queue.push({ type: "pageview" });
    queue.push({ type: "scroll" });
    expect(queue.size).toBe(2);
    queue.flush();
    expect(flushed[0]).toEqual([
      { type: "pageview", seq: 0 },
      { type: "scroll", seq: 1 },
    ]);
    expect(queue.size).toBe(0);
  });
  it("auto-flushes at the limit and never flushes empty", () => {
    const flushed: unknown[][] = [];
    const queue = createQueue({ limit: 2, onFlush: (batch) => flushed.push(batch) });
    queue.push({ type: "a" });
    queue.push({ type: "b" });
    expect(flushed).toHaveLength(1);
    queue.flush();
    expect(flushed).toHaveLength(1);
  });
});
describe("small helpers", () => {
  it("classifies devices by width", () => {
    expect(deviceClass(390)).toBe("mobile");
    expect(deviceClass(800)).toBe("tablet");
    expect(deviceClass(1440)).toBe("desktop");
    expect(deviceClass(0)).toBe("unknown");
  });
  it("detects outbound links only", () => {
    expect(isOutbound("https://external.invalid/article", "example.org")).toBe(true);
    expect(isOutbound("https://example.org/docs/", "example.org")).toBe(false);
    expect(isOutbound("#section", "example.org")).toBe(false);
  });
  it("collapses and clips text", () => {
    expect(sanitizeText("  a   b  ")).toBe("a b");
    expect(sanitizeText("x".repeat(80))).toHaveLength(64);
    expect(sanitizeText("   ")).toBeUndefined();
  });
  it("extracts utm parameters without the prefix", () => {
    expect(utmFromSearch("?utm_source=x&utm_medium=y&other=z")).toEqual({ source: "x", medium: "y" });
    expect(utmFromSearch("")).toEqual({});
  });
  it("generates ids without collisions", () => {
    const ids = new Set(Array.from({ length: 200 }, () => randomId()));
    expect(ids.size).toBe(200);
  });
});
