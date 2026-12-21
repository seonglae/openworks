import { describe, expect, it } from "vitest";
import { demoReveal, noteTop, progress, stepFor } from "../src/scripts/scene-math";

describe("scene progress", () => {
  it("traverses only the distance the stage is pinned", () => {
    expect(progress(0, 800, 4800, 800)).toBe(0);
    expect(progress(800, 800, 4800, 800)).toBe(0);
    expect(progress(2800, 800, 4800, 800)).toBe(0.5);
    expect(progress(4800, 800, 4800, 800)).toBe(1);
    expect(progress(5200, 800, 4800, 800)).toBe(1);
  });

  it("uses the entire hero height and stays finite for unpinned sections", () => {
    expect(progress(400, 0, 800, 0)).toBe(0.5);
    expect(progress(800, 800, 800, 800)).toBe(0);
    expect(progress(801, 800, 300, 800)).toBe(1);
  });

  it("changes steps at each sixth and keeps the last step at the end", () => {
    expect(stepFor(-0.1, 6)).toBe(0);
    for (let i = 0; i < 6; i++) {
      expect(stepFor(i / 6, 6)).toBe(i);
      expect(stepFor((i + 0.999) / 6, 6)).toBe(i);
    }
    expect(stepFor(1, 6)).toBe(5);
    expect(stepFor(1.1, 3)).toBe(2);
  });
});

describe("demo reveal", () => {
  it("eases the window and its visible corners together, then holds at full size", () => {
    const start = demoReveal(0, 900);
    expect(start.scale).toBeCloseTo(0.72);
    expect(start.radius * start.scale).toBeCloseTo(22);
    expect(start.barTop).toBe(0);

    const midway = demoReveal(0.275, 900);
    expect(midway.scale).toBeCloseTo(0.965);
    expect(midway.radius * midway.scale).toBeCloseTo(2.75);
    expect(450 * (1 - midway.scale) + midway.barTop * midway.scale).toBeCloseTo(64);
    expect(demoReveal(0.55, 900)).toEqual({ scale: 1, radius: 0, barTop: 64 });
    expect(demoReveal(1, 900)).toEqual(demoReveal(0.55, 900));
  });
});

describe("cursor notes", () => {
  const button = { left: 100, right: 250, top: 200, bottom: 246 };
  const note = { left: 60, top: 210, width: 100, height: 26 };

  it("leaves a clear note alone and moves an overlapping one above the pointer and button", () => {
    expect(noteTop({ ...note, left: 250 }, 190, [button])).toBe(210);
    expect(noteTop({ ...note, top: 174 }, 190, [button])).toBe(174);
    expect(noteTop(note, 190, [button])).toBe(158);
    expect(noteTop(note, 229, [button])).toBe(168);
  });

  it("clears a link directly above the button as well", () => {
    const link = { left: 115, right: 180, top: 165, bottom: 185 };
    expect(noteTop(note, 229, [button, link])).toBe(133);
  });
});
