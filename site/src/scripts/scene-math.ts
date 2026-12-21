export function progress(scrollY: number, top: number, height: number, viewport: number) {
  return Math.max(0, Math.min(1, (scrollY - top) / Math.max(1, height - viewport)));
}

export function stepFor(p: number, count: number) {
  return Math.max(0, Math.min(count - 1, Math.floor(p * count)));
}

export const demoOpenAt = 0.55;

export function demoReveal(p: number, height: number) {
  const closed = (1 - Math.min(1, p / demoOpenAt)) ** 3;
  const scale = 1 - 0.28 * closed;
  // Once the window reaches the fixed nav, pin its title bar just below it.
  const top = (height * (1 - scale)) / 2;
  const barTop = Math.max(0, (64 - top) / scale);
  return { scale, radius: (22 * closed) / scale, barTop };
}

// Walk from the bottom up so lifting a note over one link also clears the next.
export function noteTop(
  box: Pick<DOMRect, "left" | "top" | "width" | "height">,
  pointerY: number,
  links: Pick<DOMRect, "left" | "right" | "top" | "bottom">[],
) {
  let top = box.top;
  for (const link of links) {
    if (box.left >= link.right || box.left + box.width <= link.left) continue;
    if (top < link.bottom && top + box.height > link.top) top = Math.min(pointerY, link.top) - box.height - 6;
  }
  return top;
}
