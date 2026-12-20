import { readdirSync } from "node:fs";
import { sep } from "node:path";
import { expect, it } from "vitest";
import { TRACKED_PAGES } from "../convex/telemetry";
import { pageIdFromPath, SITE_PATHS } from "../public/telemetry-core.js";
import { DOC_SLUGS } from "../src/data/docs";

// This works on a clean checkout before the first build. Expand the dynamic
// route the same way as getStaticPaths, excluding unpublished markdown.
it("tracks exactly the pages Astro publishes plus the demo", () => {
  const files = readdirSync(new URL("../src/pages/", import.meta.url), { recursive: true, encoding: "utf8" });
  const pages = files
    .flatMap((file) => {
      const route = file.split(sep).join("/");
      if (route === "docs/[slug].astro") return DOC_SLUGS.map((slug) => `/docs/${slug}`);
      if (!/\.(astro|md|mdx|html)$/.test(route)) return [];
      return ["/" + route.replace(/\.\w+$/, "").replace(/(^|\/)index$/, "")];
    })
    // The demo is its own Vite build, copied into dist/demo by site:build.
    .concat("/demo")
    .sort();
  expect([...TRACKED_PAGES].sort()).toEqual(pages);
  expect([...SITE_PATHS].sort()).toEqual(pages);
  for (const page of pages) {
    expect(pageIdFromPath(page)).toBe(page);
    expect(pageIdFromPath(page + "/")).toBe(page);
  }
});
