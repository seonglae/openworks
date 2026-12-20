// Optional, dependency-free telemetry for the static site.
import {
  LIMITS,
  createActiveTimer,
  createQueue,
  deviceClass,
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
} from "./telemetry-core.js";
const ENDPOINT = "/api/track";
const SESSION_KEY = "openworks.session";
const VISITOR_KEY = "openworks.visitor";
const OWNER_KEY = "openworks.owner";
const INTERACTIVE = 'button, input, select, textarea, summary, canvas, [role="button"], [data-openworks-event]';

function readStore(store, key) {
  try {
    return window[store].getItem(key);
  } catch {
    return null;
  }
}

function writeStore(store, key, value) {
  try {
    window[store].setItem(key, value);
  } catch {
    /* private mode: fall back to an in-memory id for this page only */
  }
}

function stableId(store, key) {
  const existing = readStore(store, key);
  if (existing) {
    return existing;
  }
  const id = randomId();
  writeStore(store, key, id);
  return id;
}

function isFramed() {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

// The owner's admin is on another origin, so it cannot set this origin's marker:
// one visit with ?owner=1 sets it for this browser, ?owner=0 clears it. Returns
// true for the ?owner=1 visit itself, which must not count even where storage
// is unavailable and the marker could not be kept.
function applyOwnerPreference() {
  const url = new URL(location.href);
  const owner = url.searchParams.get("owner");
  if (owner !== "1" && owner !== "0") {
    return false;
  }
  if (owner === "1") {
    writeStore("localStorage", OWNER_KEY, "1");
  } else {
    try {
      window.localStorage.removeItem(OWNER_KEY);
    } catch {
      /* nothing could have been stored either */
    }
  }
  url.searchParams.delete("owner");
  window.history.replaceState(window.history.state, "", url);
  return owner === "1";
}

function shouldTrack(pageId, declaredPath) {
  // Under /demo only the demo app itself, which declares /demo, counts: a
  // missing demo asset can be answered with the site's static 404 document.
  if (!pageId || (declaredPath !== "/demo" && /^\/demo(?:\/|$)/.test(location.pathname))) {
    return false;
  }
  if (window.__openworksTelemetryDisabled) {
    return false;
  }
  // The owner marker is a local opt-out, never a server-side identity claim.
  if (readStore("localStorage", OWNER_KEY) === "1") {
    return false;
  }
  if (navigator.globalPrivacyControl === true) {
    return false;
  }
  if (isBotAgent(navigator.userAgent, navigator.webdriver)) {
    return false;
  }
  const isLocal = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  return !isLocal || new URLSearchParams(location.search).get("openworkstrack") === "1";
}

function boot() {
  if (isFramed() || applyOwnerPreference()) {
    return;
  }
  const declaredPath = document.querySelector("script[data-telemetry-page]")?.getAttribute("data-telemetry-page");
  const pageId = pageIdFromPath(declaredPath || location.pathname);
  if (!shouldTrack(pageId, declaredPath)) {
    return;
  }
  const sessionId = stableId("sessionStorage", SESSION_KEY);
  const visitorId = stableId("localStorage", VISITOR_KEY);
  const timer = createActiveTimer();
  const seenSections = new Set();
  let maxScroll = 0;
  let deepestSection = null;
  let ended = false;
  // Include engaged time on every batch in case the exit beacon is lost.
  const send = (batch) => {
    const body = JSON.stringify({
      articleId: pageId,
      sessionId,
      visitorId,
      activeMs: Math.round(timer.total(Date.now())),
      events: batch,
    });
    try {
      if (navigator.sendBeacon && navigator.sendBeacon(ENDPOINT, new Blob([body], { type: "application/json" }))) {
        return;
      }
      fetch(ENDPOINT, {
        method: "POST",
        body,
        keepalive: true,
        headers: { "content-type": "application/json" },
      }).catch(() => {});
    } catch {
      /* a dropped batch is preferable to a broken page */
    }
  };
  const queue = createQueue({ onFlush: send });
  const track = (type, fields) => queue.push({ type, ts: Date.now(), ...fields });
  track("pageview", {
    meta: {
      referrer: sanitizeText(document.referrer, 200) ?? null,
      title: sanitizeText(document.title, 120) ?? null,
      language: sanitizeText(navigator.language, 12) ?? null,
      device: deviceClass(window.innerWidth),
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      utm: utmFromSearch(location.search),
    },
  });
  const scrollY = () => Math.round(window.scrollY);
  if (document.visibilityState !== "hidden") timer.start(Date.now());
  let scrollPending = false;
  const onScroll = () => {
    if (scrollPending) {
      return;
    }
    scrollPending = true;
    requestAnimationFrame(() => {
      scrollPending = false;
      const ratio = scrollRatio(window.scrollY, window.innerHeight, document.documentElement.scrollHeight);
      for (const milestone of nextScrollMilestones(maxScroll, ratio)) {
        maxScroll = milestone;
        // The milestone is the metric; y and h are what a replay has to restore,
        // since the same percentage is a different place on a different viewport.
        track("scroll", {
          value: milestone,
          meta: { y: Math.round(window.scrollY), h: document.documentElement.scrollHeight },
        });
      }
    });
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) {
            continue;
          }
          const id = entry.target.id;
          if (!id || seenSections.has(id)) {
            continue;
          }
          seenSections.add(id);
          deepestSection = id;
          track("section", { target: sanitizeText(id) });
        }
      },
      { threshold: 0.35 },
    );
    for (const el of document.querySelectorAll("section[id], h2[id], h3[id]")) {
      observer.observe(el);
    }
  }
  document.addEventListener(
    "click",
    (event) => {
      const anchor = event.target.closest?.("a[href]");
      if (anchor) {
        const href = anchor.getAttribute("href") ?? "";
        if (isOutbound(anchor.href, location.host)) {
          track("outbound", { target: labelTarget(anchor), value: sanitizeText(anchor.href, 200) });
        } else {
          if (href.startsWith("#")) {
            track("click", {
              target: sanitizeText(href, 80),
              meta: { ...describeTarget(anchor), role: "anchor", y: scrollY() },
            });
          }
        }
        return;
      }
      const el = event.target.closest?.(INTERACTIVE);
      if (!el) {
        return;
      }
      const custom = el.getAttribute("data-openworks-event");
      const { label, ...detail } = describeTarget(el);
      track(custom || "click", { target: label, meta: { ...detail, y: scrollY() } });
    },
    { capture: true, passive: true },
  );
  document.addEventListener("copy", () => {
    const length = String(window.getSelection?.() ?? "").length;
    if (length > 0) {
      track("copy", { value: length });
    }
  });
  // Any of these means the reader is still present. Passive and capture so a
  // stopPropagation inside the page cannot hide them from the timer.
  // Throttled to 1Hz because pointermove alone fires a hundred times a second
  // and the timer only needs to know the reader was alive this second.
  let lastMark = 0;
  const onActivity = () => {
    const now = Date.now();
    if (document.visibilityState === "hidden" || now - lastMark < 1000) {
      return;
    }
    lastMark = now;
    timer.activity(now);
  };
  for (const name of ["scroll", "pointerdown", "pointermove", "keydown", "touchstart", "wheel"]) {
    window.addEventListener(name, onActivity, { passive: true, capture: true });
  }
  const onVisibility = () => {
    const now = Date.now();
    if (document.visibilityState === "hidden") {
      timer.stop(now);
      end();
    } else {
      // A reader who comes back can report again; the server keeps the maximum,
      // so the second exit tops up the first rather than replacing it.
      ended = false;
      timer.start(now);
    }
  };
  document.addEventListener("visibilitychange", onVisibility);
  function end() {
    if (ended) {
      return;
    }
    ended = true;
    track("exit", {
      value: Math.round(timer.total(Date.now())),
      meta: { maxScroll, deepestSection, sections: seenSections.size },
    });
    queue.flush();
  }
  window.addEventListener("pagehide", end);
  setInterval(() => queue.flush(), LIMITS.flushIntervalMs);
}
try {
  boot();
} catch {
  /* telemetry must never break the page */
}
