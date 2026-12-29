#!/usr/bin/env node
// Search arXiv via Semantic Scholar for research project keywords, store top papers
// Usage: npx tsx scripts/research-arxiv.mjs <slug>
//        npx tsx scripts/research-arxiv.mjs --all

import { convex } from "./convex.mjs";

const S2_BASE = "https://api.semanticscholar.org/graph/v1/paper/search";
const FIELDS = "title,authors,abstract,externalIds,url,year,citationCount";
const LIMIT_PER_QUERY = 10;

async function searchSemantic(query, retries = 3) {
  const url = `${S2_BASE}?query=${encodeURIComponent(query)}&limit=${LIMIT_PER_QUERY}&fields=${FIELDS}`;
  for (let attempt = 0; attempt < retries; attempt++) {
    const r = await fetch(url, { headers: { "User-Agent": "openworks/1.0" } });
    if (r.ok) {
      const data = await r.json();
      return data.data ?? [];
    }
    if (r.status === 429) {
      const wait = 5000 * (attempt + 1);
      console.error(`  rate limit, wait ${wait}ms`);
      await new Promise((rs) => setTimeout(rs, wait));
      continue;
    }
    console.error(`  S2 API error ${r.status} for query: ${query}`);
    return [];
  }
  console.error(`  giving up: ${query}`);
  return [];
}

function paperToRecord(p) {
  const arxivId = p.externalIds?.ArXiv;
  const url = arxivId ? `https://arxiv.org/abs/${arxivId}` : (p.url ?? "");
  return {
    arxivId,
    title: p.title ?? "",
    authors: (p.authors ?? []).map((a) => a.name).filter(Boolean),
    abstract: p.abstract ?? undefined,
    url,
    source: "arxiv",
  };
}

async function importForProject(slug) {
  // Get project info
  const projects = await convex("research:listByKind", { kind: "own" });
  const project = projects.find((p) => p.slug === slug);
  if (!project) {
    console.error(`Project not found: ${slug}`);
    return;
  }

  console.log(`\n=== ${slug}: ${project.title} ===`);
  const keywords = project.keywords ?? [];
  if (keywords.length === 0) {
    console.log("  no keywords — skip (set keywords in UI first)");
    return;
  }

  // Build queries: keyword pairs (project name often too specific)
  const queries = [];
  for (let i = 0; i < Math.min(keywords.length, 4); i++) {
    for (let j = i + 1; j < Math.min(keywords.length, 4); j++) {
      queries.push(`${keywords[i]} ${keywords[j]}`);
    }
  }
  if (queries.length === 0) queries.push(keywords[0]);

  const seen = new Map(); // arxivId -> record (for dedup)
  for (const q of queries) {
    console.log(`  search: ${q}`);
    const results = await searchSemantic(q);
    for (const p of results) {
      const rec = paperToRecord(p);
      if (!rec.arxivId) continue;
      if (!seen.has(rec.arxivId)) seen.set(rec.arxivId, rec);
    }
    await new Promise((r) => setTimeout(r, 2500));
  }

  const papers = Array.from(seen.values()).slice(0, 30);
  console.log(`  ${papers.length} unique arXiv papers`);

  // Replace
  await convex("researchPapers:replaceForResearch", { researchSlug: slug, papers });
  console.log(`  ✓ ${slug}`);
}

async function main() {
  const [, , slug] = process.argv;
  if (!slug) {
    console.error("Usage: npx tsx scripts/research-arxiv.mjs <slug>");
    console.error("Or: npx tsx scripts/research-arxiv.mjs --all");
    process.exit(1);
  }

  if (slug === "--all") {
    const projects = await convex("research:listByKind", { kind: "own" });
    for (const p of projects) {
      await importForProject(p.slug);
    }
    return;
  }

  await importForProject(slug);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
