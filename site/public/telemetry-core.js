/**
 * Pure helpers for the site tracker. Kept free of DOM globals and side
 * effects so they can be unit tested in node; telemetry.js does the wiring.
 */
export const LIMITS = {
  maxBatch: 40,
  maxTargetLength: 64,
  maxTextScan: 200,
  maxSelectorDepth: 12,
  maxSelectorLength: 240,
  flushIntervalMs: 15000,
  maxAncestorWalk: 4,
};
export const SCROLL_MILESTONES = [25, 50, 75, 100];
const BOT_PATTERN =
  /bot|crawler|spider|crawling|slurp|bingpreview|headlesschrome|phantomjs|lighthouse|pingdom|gtmetrix|facebookexternalhit|embedly|preview/i;

export function randomId(random = Math.random) {
  let out = "";
  for (let i = 0; i < 4; i++) {
    out += Math.floor(random() * 0x100000000).toString(36);
  }
  return out.slice(0, 22);
}

/** Kept in step with the published docs and Convex allowlist by a test. */
export const SITE_PATHS = [
  "/",
  "/demo",
  "/docs",
  "/docs/getting-started",
  "/docs/deploy",
  "/docs/concepts",
  "/docs/feed",
  "/docs/intake",
  "/docs/workflows",
  "/docs/content-management",
  "/docs/content-integrity",
  "/docs/research",
  "/docs/agents",
  "/docs/pull-requests",
  "/docs/digest",
  "/docs/everyday",
  "/docs/agent-clis",
  "/docs/mcp",
  "/docs/iphone",
  "/docs/workers",
  "/docs/auth",
  "/docs/configuration",
  "/404",
];

export function pageIdFromPath(pathname) {
  let clean = String(pathname || "")
    .split(/[?#]/)[0]
    .replace(/\/index\.html$/, "")
    .replace(/^\/+|\/+$/g, "");
  clean = "/" + clean;
  if (SITE_PATHS.includes(clean)) {
    return clean;
  }
  return null;
}

export function isBotAgent(userAgent, webdriver = false) {
  if (webdriver) {
    return true;
  }
  return BOT_PATTERN.test(String(userAgent || ""));
}

export function deviceClass(width) {
  if (!Number.isFinite(width) || width <= 0) {
    return "unknown";
  }
  if (width < 640) {
    return "mobile";
  }
  if (width < 1024) {
    return "tablet";
  }
  return "desktop";
}

export function sanitizeText(value, max = LIMITS.maxTargetLength) {
  if (value === null || value === undefined) {
    return undefined;
  }
  const text = String(value).replace(/\s+/g, " ").trim();
  if (!text) {
    return undefined;
  }
  if (text.length > max) {
    return text.slice(0, max);
  }
  return text;
}

/**
 * Ids a framework minted for itself. They change between builds, so one in a
 * selector makes the selector single-use, and one as a label says nothing.
 */
const GENERATED_ID = /^:|^(css|sc|mui|radix|headlessui|emotion|chakra|ember)-|^[0-9a-f]{16,}$|\d{6,}/i;
const isStableId = (id) => typeof id === "string" && id !== "" && !GENERATED_ID.test(id);
const attrOf = (node, name) => {
  if (node && typeof node.getAttribute === "function") {
    return node.getAttribute(name);
  }
  return null;
};

/**
 * The element's own words. This is what a control is called on screen, so it is
 * the label a reader of the trace recognises. Long text means the click landed
 * on a container rather than a control, and a paragraph is not a name.
 */
export function visibleText(element, max = LIMITS.maxTargetLength) {
  let raw = "";
  if (element && typeof element.textContent === "string") {
    raw = element.textContent;
  }
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text || text.length > LIMITS.maxTextScan) {
    return undefined;
  }
  return sanitizeText(text, max);
}

/** Position among same-tag siblings, omitted when it is the only one. */
function nthOfType(node) {
  const parent = node.parentElement;
  const tag = String(node.tagName).toLowerCase();
  if (!parent || !parent.children) {
    return "";
  }
  let total = 0;
  let index = 0;
  for (const child of parent.children) {
    if (!child.tagName || String(child.tagName).toLowerCase() !== tag) {
      continue;
    }
    total += 1;
    if (child === node) {
      index = total;
    }
  }
  if (total > 1 && index > 0) {
    return `:nth-of-type(${index})`;
  }
  return "";
}

// A stable ID is already unique, so the selector can stop there.
export function cssPath(element, maxDepth = LIMITS.maxSelectorDepth) {
  if (!element || !element.tagName) {
    return undefined;
  }
  const parts = [];
  let node = element;
  for (let depth = 0; node && node.tagName && depth < maxDepth; depth++) {
    const tag = String(node.tagName).toLowerCase();
    if (tag === "html" || tag === "body") {
      break;
    }
    const id = attrOf(node, "id") || node.id;
    if (isStableId(id)) {
      parts.unshift(`#${id}`);
      return sanitizeText(parts.join(" > "), LIMITS.maxSelectorLength);
    }
    parts.unshift(tag + nthOfType(node));
    node = node.parentElement;
  }
  if (parts.length) {
    return sanitizeText(parts.join(" > "), LIMITS.maxSelectorLength);
  }
  return undefined;
}

// Prefer a control's own label to its container's ID.
export function labelTarget(element, maxWalk = LIMITS.maxAncestorWalk) {
  if (!element) {
    return undefined;
  }
  const own =
    attrOf(element, "data-openworks-label") ||
    attrOf(element, "data-track") ||
    attrOf(element, "aria-label") ||
    visibleText(element) ||
    attrOf(element, "title") ||
    attrOf(element, "placeholder") ||
    attrOf(element, "alt") ||
    attrOf(element, "name") ||
    attrOf(element, "data-testid");
  if (own) {
    return sanitizeText(own);
  }
  if (isStableId(element.id)) {
    return sanitizeText(element.id);
  }
  let node = element.parentElement;
  for (let depth = 1; node && depth <= maxWalk; depth++) {
    const label =
      attrOf(node, "data-openworks-label") ||
      attrOf(node, "data-track") ||
      stableId(node.id) ||
      attrOf(node, "aria-label") ||
      attrOf(node, "name") ||
      attrOf(node, "data-testid");
    if (label) {
      return sanitizeText(label);
    }
    node = node.parentElement;
  }
  let tag;
  if (element.tagName) {
    tag = String(element.tagName).toLowerCase();
  }
  return sanitizeText(tag);
}

export function describeTarget(element) {
  const label = labelTarget(element);
  let text = visibleText(element);
  if (!text || text === label) {
    text = undefined;
  }
  return {
    label,
    selector: cssPath(element),
    // Only when it is not already the label, because the payload carries every
    // event of every visit and a duplicated string is pure weight.
    text,
    role: elementRole(element),
  };
}

export function elementRole(element) {
  if (!element || !element.tagName) {
    return undefined;
  }
  const tag = String(element.tagName).toLowerCase();
  const type = attrOf(element, "type");
  if (type) {
    return `${tag}:${sanitizeText(type, 16)}`;
  }
  return tag;
}

export function isOutbound(href, currentHost) {
  if (typeof href !== "string" || !/^https?:\/\//i.test(href)) {
    return false;
  }
  try {
    return new URL(href).host !== currentHost;
  } catch {
    return false;
  }
}

/** Milestones newly crossed by this scroll position, in ascending order. */
export function nextScrollMilestones(previousMax, ratio) {
  const percent = Math.max(0, Math.min(100, Math.round(ratio * 100)));
  return SCROLL_MILESTONES.filter((m) => m > previousMax && m <= percent);
}

export function scrollRatio(scrollY, viewportHeight, documentHeight) {
  const scrollable = documentHeight - viewportHeight;
  if (!Number.isFinite(scrollable) || scrollable <= 0) {
    return 1;
  }
  return Math.max(0, Math.min(1, (scrollY + viewportHeight) / documentHeight));
}

export function utmFromSearch(search) {
  const out = {};
  if (!search) {
    return out;
  }
  const params = new URLSearchParams(search);
  for (const key of ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"]) {
    const value = sanitizeText(params.get(key), 48);
    if (value) {
      out[key.slice(4)] = value;
    }
  }
  return out;
}

// Time accrues only while visible, with a short grace period after activity.
export function createActiveTimer({ graceMs = 60000 } = {}) {
  let accumulated = 0;
  let anchor = null;
  let lastActivity = null;
  const ceiling = (now) => Math.min(now, lastActivity + graceMs);
  const settle = (now) => {
    if (anchor === null) {
      return;
    }
    accumulated += Math.max(0, ceiling(now) - anchor);
    anchor = null;
  };
  return {
    start(now) {
      if (anchor !== null) {
        return;
      }
      anchor = now;
      lastActivity = now;
    },
    /** A scroll, click, key or pointer move: the reader is still there. */
    activity(now) {
      if (anchor === null) {
        anchor = now;
        lastActivity = now;
        return;
      }
      // Close the previous stretch at its own deadline so the idle gap between
      // then and now is never counted.
      if (now - lastActivity > graceMs) {
        settle(now);
        anchor = now;
      }
      lastActivity = now;
    },
    stop(now) {
      settle(now);
    },
    total(now) {
      if (anchor === null) {
        return accumulated;
      }
      return accumulated + Math.max(0, ceiling(now) - anchor);
    },
  };
}

/**
 * Buffers events and hands them to onFlush in batches.
 *
 * @param {{ limit?: number, onFlush?: (batch: object[]) => void }} [options]
 */
export function createQueue({ limit = LIMITS.maxBatch, onFlush } = {}) {
  let buffer = [];
  let seq = 0;
  return {
    push(event) {
      buffer.push({ ...event, seq: seq++ });
      if (buffer.length >= limit) {
        this.flush();
      }
    },
    flush() {
      if (buffer.length === 0) {
        return [];
      }
      const batch = buffer;
      buffer = [];
      if (onFlush) {
        onFlush(batch);
      }
      return batch;
    },
    get size() {
      return buffer.length;
    },
    get sequence() {
      return seq;
    },
  };
}

function stableId(id) {
  if (isStableId(id)) {
    return id;
  }
  return null;
}
