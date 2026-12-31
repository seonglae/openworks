import { lazy, Suspense, useState, useEffect, useEffectEvent, useCallback, useContext, useMemo, useRef } from "react";
import { useQuery, useMutation, usePaginatedQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id, Doc } from "../../convex/_generated/dataModel";
import { MailboxModal } from "./MailboxModal";
import { SettingsModal } from "./SettingsModal";
import { Onboarding } from "./Onboarding";
import { UI_LABELS, type UiLabelKey, asUiLanguage, uiLabel } from "@openworks/domain";
import { DrawingsView } from "./DrawingsView";
import { DietView } from "./views/DietView";
import { VocabView } from "./views/VocabView";
import { InsightsView } from "./views/InsightsView";
import { DashboardView } from "./views/DashboardView";
import { FeedView } from "./views/FeedView";
import { TopicCards } from "./views/TopicCards";
import { UsageView } from "./views/UsageView";
import type { WorkflowsHandle } from "./views/WorkflowsView";
import { useUsageTracker } from "./shared/usage";
import { ClerkEnabledContext } from "./shared/clerk";
import { UiLanguageContext } from "./shared/useUiText.ts";
import { AuthorsView, PaperSubNav } from "./views/AuthorsView";
import { PRView } from "./views/PRView";
import { ScreenshotUndo, type DeclinedScreenshot } from "./views/ScreenshotReview";
import { usePRData } from "./views/usePRData";
import { ResearchView } from "./views/ResearchView";
import { PlansView } from "./views/PlansView";
import {
  NewsletterDistribution,
  DateDistribution,
  FeedsButton,
  JobTotal,
  parseScoreBand,
  ScoreDistribution,
  JobListSkeleton,
  ContentModal,
  JobRow,
} from "./views/JobsView";
import { MODE_KEYS, type Mode } from "./shared/types";
import { MODES, fallbackMode } from "./shared/modes";
import { useInfiniteScroll, useCachedQuery } from "./shared/hooks";
import { AgentFilter, isTypingTarget } from "./shared/ui";
import { Rail } from "./shared/shell/Rail";
import { TabBar } from "./shared/shell/TabBar";
import { ThemeToggle } from "./shared/shell/ThemeToggle";
import { CaptureSheet, type CaptureSeed } from "./shared/shell/CaptureSheet";
import { CAPTURE_KINDS, captureKindFor } from "./shared/shell/capture";
import { CommandPalette } from "./shared/shell/CommandPalette";
import { ShortcutsHelp } from "./shared/shell/ShortcutsHelp";
import { SignedIn, SignedOut, SignInButton, UserButton } from "@clerk/clerk-react";
const WorkflowsView = lazy(async () => ({
  default: (await import("./views/WorkflowsView")).WorkflowsView,
}));
import {
  FileText,
  Archive,
  Keyboard,
  Search,
  Mail,
  Pencil,
  Settings as SettingsIcon,
  ChevronDown,
  ChevronRight,
} from "lucide-react";

// ── LaTeX Copy Context Menu ────────────────────────────────────────────

function useLatexContextMenu() {
  const [menu, setMenu] = useState<{ x: number; y: number; latex: string } | null>(null);

  const handleContextMenu = useCallback((e: MouseEvent) => {
    const target = e.target as HTMLElement;
    const katexEl = target.closest(".katex");
    if (!katexEl) return;

    // Extract LaTeX from KaTeX's MathML annotation
    const annotation = katexEl.querySelector("annotation[encoding='application/x-tex']");
    if (!annotation?.textContent) return;

    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, latex: annotation.textContent });
  }, []);

  const handleClick = useCallback(() => setMenu(null), []);

  useEffect(() => {
    document.addEventListener("contextmenu", handleContextMenu);
    document.addEventListener("click", handleClick);
    return () => {
      document.removeEventListener("contextmenu", handleContextMenu);
      document.removeEventListener("click", handleClick);
    };
  }, [handleContextMenu, handleClick]);

  const copyLatex = useCallback(() => {
    if (menu) {
      navigator.clipboard.writeText(menu.latex);
      setMenu(null);
    }
  }, [menu]);

  // Intercept copy: replace rendered KaTeX glyphs with $latex-source$
  useEffect(() => {
    const handleCopy = (e: ClipboardEvent) => {
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0) return;
      const range = selection.getRangeAt(0);

      // Find katex elements in original DOM that intersect selection
      const katexEls = document.querySelectorAll(".katex");
      let hasKatex = false;
      katexEls.forEach((el) => {
        if (range.intersectsNode(el)) hasKatex = true;
      });
      if (!hasKatex) return;

      // Inject $source$ markers into the DOM temporarily, copy, then remove
      const markers: { katex: Element; marker: Text; ann: string; isBlock: boolean }[] = [];
      katexEls.forEach((el) => {
        if (!range.intersectsNode(el)) return;
        const ann = el.querySelector("annotation[encoding='application/x-tex']");
        if (!ann?.textContent) return;
        const isBlock = el.closest(".katex-display") !== null;
        const latex = isBlock ? `$$${ann.textContent}$$` : `$${ann.textContent}$`;
        // Hide katex-html, insert text marker
        const htmlEl = el.querySelector(".katex-html") as HTMLElement;
        if (!htmlEl) return;
        htmlEl.style.display = "none";
        const marker = document.createTextNode(latex);
        el.appendChild(marker);
        markers.push({ katex: el, marker, ann: ann.textContent, isBlock });
      });

      if (markers.length === 0) return;

      // Now selection.toString() will have $source$ instead of rendered glyphs
      const text = selection.toString();

      // Restore DOM
      markers.forEach(({ katex, marker }) => {
        const htmlEl = katex.querySelector(".katex-html") as HTMLElement;
        if (htmlEl) htmlEl.style.display = "";
        marker.remove();
      });

      e.preventDefault();
      e.clipboardData?.setData("text/plain", text);
    };

    document.addEventListener("copy", handleCopy);
    return () => document.removeEventListener("copy", handleCopy);
  }, []);

  return { menu, copyLatex };
}

function LatexContextMenu({ menu, onCopy }: { menu: { x: number; y: number; latex: string }; onCopy: () => void }) {
  return (
    <div className="fixed z-[100] glass rounded-xl py-1 min-w-[160px]" style={{ left: menu.x, top: menu.y }}>
      <button
        onClick={onCopy}
        className="w-full text-left px-3 py-1.5 mono text-xs hover:bg-paper-warm transition-colors flex items-center gap-2"
      >
        Copy LaTeX
      </button>
      <div className="px-3 py-1 mono text-[11px] text-ink-4 truncate max-w-[300px] border-t border-rule-light mt-1 pt-1 rounded-full">
        {menu.latex}
      </div>
    </div>
  );
}

// Search runs a fan-out over four search indexes, so firing it on every
// keystroke queues a query per character. Wait for a pause in typing instead.
function useDebounced<T>(value: T, ms = 250) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

// ── Main App ───────────────────────────────────────────────────────────

const PAGE_SIZE = 20;

type ChartKey = "date" | "source" | "score";
type ListFilter = { key: ChartKey; value: string } | { key: "topic"; value: string; scoped: boolean } | null;

function readFilter(params: URLSearchParams, mode: Mode): ListFilter {
  const topic = params.get("topic");
  if ((mode === "paper" || mode === "article") && topic)
    return { key: "topic", value: topic, scoped: !!params.get("q")?.trim() && params.get("scope") === "topic" };
  const score = params.get("score");
  if ((mode === "paper" || mode === "article") && score && parseScoreBand(score)) return { key: "score", value: score };
  const source = params.get("source");
  if (mode === "newsletter" && source) return { key: "source", value: source };
  const date = params.get("date");
  return date ? { key: "date", value: date } : null;
}

// The full URL-persisted view state. Every list filter lives here so a refresh
// (or a link shared mid-investigation) restores the exact same view.
type ViewState = {
  mode: Mode;
  showDraw: boolean;
  drawingId: Id<"drawings"> | null;
  q: string;
  searchContent: boolean;
  archived: boolean;
  filter: ListFilter;
  agents: string[];
  basis: "created" | "published";
  item: string | null;
  reviewEdits: boolean;
  research: string | null;
  expr: string | null;
  pr: string | null;
};

function readURL(): ViewState {
  const p = new URLSearchParams(window.location.search);
  const tab = p.get("tab");
  // A focus param names its own tab, so a link can carry just the target.
  // `?research=<slug>` predates the others and has been printed as the share
  // URL all along while nothing read it, which is why it needs no `tab=`.
  const research = p.get("research");
  const expr = p.get("expr");
  const pr = p.get("pr");
  const focusTab = research ? "research" : expr ? "vocab" : pr ? "pr" : null;
  const mode: Mode = (tab && (MODE_KEYS as readonly string[]).includes(tab) ? tab : (focusTab ?? "feed")) as Mode;
  // Drawing param: prefer the short `d` form; fall back to legacy `drawing`
  // for old shared links.
  const drawingId = (p.get("d") || p.get("drawing") || null) as Id<"drawings"> | null;
  const showDraw = tab === "draw" || drawingId !== null;
  return {
    mode,
    showDraw,
    drawingId,
    q: p.get("q") ?? "",
    searchContent: p.get("sc") === "1",
    archived: p.get("arch") === "1",
    filter: readFilter(p, mode),
    agents: [
      ...new Set(
        (p.get("agent") ?? "")
          .split(",")
          .map((a) => a.trim())
          .filter(Boolean),
      ),
    ],
    basis: p.get("basis") === "published" ? "published" : "created",
    item: p.get("item"),
    reviewEdits: p.get("step") === "suggestion",
    research,
    expr,
    pr,
  };
}

function buildURL(state: ViewState) {
  const url = new URL(window.location.href);
  // Always purge legacy long param so old links don't survive.
  url.searchParams.delete("drawing");
  if (state.drawingId) {
    // d=<id> implies draw mode — no separate tab=draw needed.
    url.searchParams.set("d", state.drawingId);
    url.searchParams.delete("tab");
  } else {
    url.searchParams.delete("d");
    if (state.showDraw) {
      url.searchParams.set("tab", "draw");
    } else if (state.mode !== "feed") {
      url.searchParams.set("tab", state.mode);
    } else {
      url.searchParams.delete("tab");
    }
  }
  const setOrDel = (key: string, val: string | null | undefined, keep: boolean) => {
    if (keep && val) url.searchParams.set(key, val);
    else url.searchParams.delete(key);
  };
  setOrDel("q", state.q, state.q.trim().length > 0);
  setOrDel("sc", "1", state.searchContent);
  setOrDel("arch", "1", state.archived);
  for (const key of ["date", "source", "score", "topic"]) setOrDel(key, state.filter?.value, state.filter?.key === key);
  setOrDel("scope", "topic", state.filter?.key === "topic" && state.filter.scoped && !!state.q.trim());
  setOrDel("agent", state.agents.join(","), state.agents.length > 0);
  setOrDel("basis", state.basis, state.basis === "published" && state.mode === "paper");
  setOrDel("item", state.item, Boolean(state.item));
  setOrDel("step", "suggestion", Boolean(state.item && state.reviewEdits));
  setOrDel("research", state.research, Boolean(state.research));
  setOrDel("expr", state.expr, Boolean(state.expr));
  setOrDel("pr", state.pr, Boolean(state.pr));
  return url.toString();
}

export default function App() {
  const clerkEnabled = useContext(ClerkEnabledContext);
  const initial = readURL();
  const [mode, setModeState] = useState<Mode>(initial.mode);
  const jobType = mode === "paper" || mode === "article" || mode === "newsletter" ? mode : null;
  const workflowEditor = useRef<WorkflowsHandle>(null);
  const historyIndex = useRef<number>(window.history.state?.openworksIndex ?? 0);
  const [showDraw, setShowDrawState] = useState(initial.showDraw);
  const [activeDrawingId, setActiveDrawingIdState] = useState<Id<"drawings"> | null>(initial.drawingId);
  const [search, setSearch] = useState(initial.q);
  const [searchContent, setSearchContent] = useState(initial.searchContent);
  const [showArchived, setShowArchived] = useState(initial.archived);
  const [filter, setFilter] = useState(initial.filter);
  const chart = filter?.key === "topic" ? null : filter;
  const topicFilter = filter?.key === "topic" ? filter : null;
  const [agents, setAgents] = useState(initial.agents);
  const [paperDateBasis, setPaperDateBasis] = useState<"created" | "published">(initial.basis);
  // A link gets a fresh row above the charts, even when search opens the
  // same item again. Rows opened by hand stay in the list with a shareable URL.
  const [{ item: openItem, linkKey, reviewEdits }, setSelection] = useState({
    item: initial.item,
    linkKey: initial.item ? 1 : 0,
    reviewEdits: initial.reviewEdits,
  });
  const followLink = useCallback((item: string | null, reviewEdits = false) => {
    setSelection((prev) => ({ item, linkKey: item ? prev.linkKey + 1 : 0, reviewEdits }));
  }, []);
  // The same idea for the tabs whose rows are not jobs, so the digest can land
  // on a project, a card or a pull request instead of just its tab.
  const [focusResearch, setFocusResearch] = useState<string | null>(initial.research);
  const [focusExpr, setFocusExpr] = useState<string | null>(initial.expr);
  const [focusPR, setFocusPR] = useState<string | null>(initial.pr);
  const dateBasis = mode === "newsletter" ? "issue" : mode === "paper" ? paperDateBasis : "created";

  // Records which view is open and how long it is actually looked at. Mounted
  // here because the shell is the one place that always knows the current
  // view; the drawing surface is its own destination rather than a tab, so it
  // is reported as one.
  useUsageTracker(showDraw ? "draw" : mode);

  // The complete current view as a ViewState, with optional overrides. Both the
  // history writers below build their URL from this so no filter is ever dropped.
  const viewState = (o: Partial<ViewState> = {}): ViewState => ({
    mode,
    showDraw,
    drawingId: activeDrawingId,
    q: search,
    searchContent,
    archived: showArchived,
    filter,
    agents,
    basis: paperDateBasis,
    item: openItem,
    reviewEdits,
    research: focusResearch,
    expr: focusExpr,
    pr: focusPR,
    ...o,
  });

  const canNavigate = (next: ViewState) =>
    (next.mode === mode && !next.showDraw) || workflowEditor.current?.confirmDiscard() !== false;

  const replaceURL = (url?: string) => {
    window.history.replaceState({ ...window.history.state, openworksIndex: historyIndex.current }, "", url);
  };

  const nav = (
    patch: { mode?: Mode; showDraw?: boolean; drawingId?: Id<"drawings"> | null; item?: string; research?: string },
    opts?: { replace?: boolean },
  ) => {
    const resetList =
      (patch.mode !== undefined && patch.mode !== mode) || patch.item !== undefined || patch.research !== undefined;
    const next = viewState({
      ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
      ...(patch.showDraw !== undefined ? { showDraw: patch.showDraw } : {}),
      ...(patch.drawingId !== undefined ? { drawingId: patch.drawingId } : {}),
      ...(resetList
        ? {
            q: "",
            searchContent: false,
            filter: null,
            agents: [],
            item: patch.item ?? null,
            reviewEdits: false,
            research: patch.research ?? null,
            expr: null,
            pr: null,
          }
        : {}),
      ...(patch.item ? { archived: false } : {}),
    });
    if (!canNavigate(next)) return;
    if (patch.mode !== undefined) setModeState(next.mode);
    if (patch.showDraw !== undefined) setShowDrawState(next.showDraw);
    if (patch.drawingId !== undefined) setActiveDrawingIdState(next.drawingId);
    if (resetList) {
      setSearch("");
      setSearchContent(false);
      setFilter(null);
      setAgents([]);
      followLink(next.item);
      setShowArchived(next.archived);
      setFocusResearch(next.research);
      setFocusExpr(null);
      setFocusPR(null);
    }
    const url = buildURL(next);
    // Never stack an entry identical to the current URL (re-clicking the
    // active tab, keystroke page resets). Duplicate entries make the browser
    // back button appear dead.
    if (url === window.location.href) return;
    // Programmatic corrections (data-driven page clamp, disabled-tab fallback)
    // must replace: a pushState without user activation trips Chrome's history
    // manipulation intervention, which flags every same-document entry as
    // skippable and silently disables back / ctrl+back for the whole app.
    if (opts?.replace) replaceURL(url);
    else {
      historyIndex.current++;
      window.history.pushState({ openworksIndex: historyIndex.current }, "", url);
    }
  };

  const setMode = (m: Mode) => nav({ mode: m, showDraw: false, drawingId: null });
  // Anchor hrefs mirroring what nav() would push, so nav controls can be real
  // links whose modifier clicks open the same view in a new tab.
  const modeHref = (m: Mode, research: string | null = null) =>
    buildURL(
      viewState({
        mode: m,
        showDraw: false,
        drawingId: null,
        q: "",
        searchContent: false,
        filter: null,
        agents: [],
        item: null,
        research,
        expr: null,
        pr: null,
      }),
    );
  const setActiveDrawingId = (id: Id<"drawings"> | null) => nav({ drawingId: id, showDraw: id !== null || showDraw });

  // Compare both views in the same encoding so restoring filters with Back
  // or Forward doesn't rewrite a shared link (for example, commas in agent).
  useEffect(() => {
    const url = buildURL(viewState());
    if (url !== buildURL(initial)) replaceURL(url);
    else if (window.history.state?.openworksIndex == null) replaceURL();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    search,
    searchContent,
    showArchived,
    filter,
    agents,
    paperDateBasis,
    openItem,
    reviewEdits,
    focusResearch,
    focusExpr,
    focusPR,
  ]);

  const onPop = useEffectEvent(() => {
    const s = readURL();
    const index = window.history.state?.openworksIndex ?? historyIndex.current;
    if (!canNavigate(s)) {
      // The browser has already moved. Go back to the editor's entry so
      // cancelling keeps both destinations available for the next attempt.
      const delta = historyIndex.current - index;
      if (delta) window.history.go(delta);
      else replaceURL(buildURL(viewState()));
      return;
    }
    historyIndex.current = index;
    setModeState(s.mode);
    setShowDrawState(s.showDraw);
    setActiveDrawingIdState(s.drawingId);
    setSearch(s.q);
    setSearchContent(s.searchContent);
    setShowArchived(s.archived);
    setFilter(s.filter);
    setAgents(s.agents);
    setPaperDateBasis(s.basis);
    followLink(s.item, s.reviewEdits);
    setFocusResearch(s.research);
    setFocusExpr(s.expr);
    setFocusPR(s.pr);
  });
  useEffect(() => {
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const deleteJob = useMutation(api.jobs.remove);
  const archiveJob = useMutation(api.jobs.archive);
  const unarchiveJob = useMutation(api.jobs.unarchive);
  const retryJob = useMutation(api.jobs.retry);
  const [declined, setDeclined] = useState<DeclinedScreenshot | null>(null);
  // Deep-linked job (?item=). Fetched directly so it opens expanded even when
  // it is not on the current page / in the current filter.
  const openJob = useQuery(api.jobs.getById, linkKey && openItem ? { jobId: openItem, includeAwaiting: true } : "skip");
  // Switch to the item's own tab so the surrounding list matches it.
  useEffect(() => {
    if (!openJob) return;
    const t = openJob.type === "pr-fix" ? "pr" : (openJob.type ?? "newsletter");
    if (t !== mode) {
      setModeState(t as Mode);
      // The linked item may have changed type since this URL was saved.
      setFilter(null);
      setAgents([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openJob?._id]);
  const [contentModal, setContentModal] = useState<Id<"jobs"> | null>(null);
  const [showMailbox, setShowMailbox] = useState(false);
  // Back from a Notion sign-in started in Settings, Settings opens again.
  const [showSettings, setShowSettings] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("settings") !== "connections") return false;
    params.delete("settings");
    params.delete("connector");
    const query = params.toString();
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
    return true;
  });
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [capture, setCapture] = useState<CaptureSeed | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  // Optimistic tab order applied synchronously on drag end. Without it the new
  // order only lands after the Convex round-trip, so dnd-kit renders one frame
  // in the old order (the tab snaps back) then reflows when the server reply
  // arrives (it looks like it re-drags itself). Cleared once the server order
  // matches.
  const [orderOverride, setOrderOverride] = useState<Mode[] | null>(null);

  // Cached across loads: without it the first paint of every page load falls
  // back to the built-in MODES order, so the sidebar visibly reshuffles into
  // the user's saved order once the query resolves.
  const appSettingsRaw = useQuery(api.settings.get, {});
  const appSettings = useCachedQuery("cache:settings:get", appSettingsRaw);
  const setTabsMutation = useMutation(api.settings.setTabs);
  const uiLang = asUiLanguage(appSettings?.uiLanguage);
  const visibleModes = useMemo(() => {
    const modes = MODES.map((m) => ({
      ...m,
      label: m.key in UI_LABELS ? uiLabel(m.key as UiLabelKey, uiLang) : m.label,
    }));
    if (!appSettings) return modes;
    const byKey = new Map(modes.map((m) => [m.key, m] as const));
    const enabled = appSettings.tabs
      .filter((t) => t.enabled)
      .map((t) => byKey.get(t.key as Mode))
      .filter((m): m is (typeof MODES)[number] => Boolean(m));
    // Append modes that ship after the user's saved tab list was written, so
    // new tabs (e.g. Diet) appear automatically without a settings migration.
    const known = new Set(appSettings.tabs.map((t) => t.key));
    const fresh = modes.filter((m) => !known.has(m.key));
    return [...enabled, ...fresh];
  }, [appSettings, uiLang]);

  // Render order: optimistic override while a reorder is in flight, otherwise
  // the server order. Maps override keys through the current enabled set so a
  // tab toggled off elsewhere can't reappear.
  const displayModes = useMemo(() => {
    if (!orderOverride) return visibleModes;
    const byKey = new Map(visibleModes.map((m) => [m.key, m] as const));
    const inOverride = new Set(orderOverride);
    const ordered = orderOverride.map((k) => byKey.get(k)).filter((m): m is (typeof MODES)[number] => Boolean(m));
    const extra = visibleModes.filter((m) => !inOverride.has(m.key));
    return ordered.length > 0 ? [...ordered, ...extra] : visibleModes;
  }, [orderOverride, visibleModes]);

  const numberedModes = displayModes.slice(0, 9);
  const goHome = () => {
    setSidebarOpen(false);
    if (displayModes.length) setMode(displayModes[0].key);
    else setShowSettings(true);
  };

  useEffect(() => {
    if (!orderOverride) return;
    if (visibleModes.map((m) => m.key).join(",") === orderOverride.join(",")) {
      setOrderOverride(null);
    }
  }, [visibleModes, orderOverride]);

  useEffect(() => {
    if (!appSettings) return;
    if (showDraw || linkKey) return;
    const fallback = fallbackMode(mode, visibleModes);
    if (fallback) nav({ mode: fallback, showDraw: false, drawingId: null }, { replace: true });
    // We intentionally exclude `mode` from deps: this only fires when the
    // enabled-set changes, not on every navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appSettings, showDraw, visibleModes]);
  const { menu: latexMenu, copyLatex } = useLatexContextMenu();
  const searchRef = useRef<HTMLInputElement>(null);
  const prData = usePRData();

  const providers = agents.length ? agents : undefined;
  const scope = { archived: showArchived, ...(providers ? { providers } : {}) };
  const listScope = jobType === "article" ? { ...scope, includeAwaiting: true } : scope;
  const listArgs = jobType && { type: jobType, ...listScope };
  const isSearching = search.trim().length > 0;
  const debouncedSearch = useDebounced(search.trim());
  const searchArgs =
    isSearching && debouncedSearch === search.trim() ? { query: debouncedSearch, includeContent: searchContent } : null;
  const isTopicFiltered = !!topicFilter && (!isSearching || topicFilter.scoped);
  const paged = !isSearching && !filter;
  const {
    results: allJobs,
    status: jobsStatus,
    loadMore: loadMoreJobs,
  } = usePaginatedQuery(api.jobs.list, listArgs && paged ? listArgs : "skip", { initialNumItems: PAGE_SIZE });
  const jobsSentinelRef = useInfiniteScroll(jobsStatus, loadMoreJobs, PAGE_SIZE);
  const tally = useQuery(api.flow.counts, jobType ? { kind: jobType, ...listScope } : "skip");

  // Subscribe to expensive charts after the first list page so Convex's
  // consistent snapshot doesn't hold the rows behind a chart calculation.
  const chartsReady = !paged || jobsStatus !== "LoadingFirstPage";
  const topics = useQuery(
    api.topics.list,
    chartsReady && (mode === "paper" || mode === "article") ? { kind: mode, ...scope } : "skip",
  );
  // A saved id can be malformed, belong to another list or have merged.
  const topic = topics?.find((row) => row._id === topicFilter?.value);
  const members = useQuery(
    api.topics.members,
    isTopicFiltered && topic && (!isSearching || searchArgs) ? { topicId: topic._id, ...scope, ...searchArgs } : "skip",
  );
  const topicJobs = topics && !topic ? [] : members;

  // A search covers the selected agents across the tab unless the reader
  // explicitly limits it to a topic. Clearing it restores the selection.
  const searchResults = useQuery(
    api.jobs.searchWithContent,
    listArgs && searchArgs && !isTopicFiltered ? { ...listArgs, ...searchArgs } : "skip",
  );
  const dateJobs = useQuery(
    api.jobs.listByDate,
    listArgs && !isSearching && chart && chart.key !== "score"
      ? {
          ...listArgs,
          basis: dateBasis,
          ...(chart.key === "date" ? { dateKey: chart.value } : { source: chart.value }),
        }
      : "skip",
  );
  const band = chart?.key === "score" ? parseScoreBand(chart.value) : null;
  const scoreJobs = useQuery(
    api.jobs.listByScore,
    !isSearching && band && (mode === "paper" || mode === "article")
      ? { type: mode, ...scope, minScore: band.min, ...(band.max !== undefined ? { maxScore: band.max } : {}) }
      : "skip",
  );
  const matches = isTopicFiltered ? topicJobs : isSearching ? searchResults : band ? scoreJobs : dateJobs;
  const jobs = paged ? allJobs : (matches ?? []);
  const effectiveCount = paged ? tally?.total : matches?.length;
  const loading = paged ? jobsStatus === "LoadingFirstPage" : matches === undefined;
  const [statsOpen, setStatsOpen] = useState(() => {
    try {
      return localStorage.getItem("openworks:stats-open") === "1";
    } catch {
      return false;
    }
  });
  const showStats = statsOpen || chart !== null;
  const toggleStats = () =>
    setStatsOpen((open) => {
      try {
        localStorage.setItem("openworks:stats-open", open ? "0" : "1");
      } catch {}
      return !open;
    });
  const changeBasis = (b: "created" | "published") => {
    setPaperDateBasis(b);
    if (chart?.key === "date") setFilter(null);
  };
  const toggleArchived = (v: boolean) => {
    setShowArchived(v);
    followLink(null);
    setFilter(null);
  };
  const selectChart = (key: ChartKey) => (value: string | null) => {
    setFilter(value ? { key, value } : null);
  };
  const selectTopic = (id: string | null) => {
    setFilter(id ? { key: "topic", value: id, scoped: false } : null);
    if (id) setSearch("");
  };
  const changeSearch = (value: string) => {
    setSearch(value);
    if (!value.trim() && topicFilter?.scoped) setFilter({ ...topicFilter, scoped: false });
  };

  const itemInList = openItem ? jobs.find((j) => j._id === openItem) : undefined;
  const target = linkKey ? (openJob ?? itemInList) : null;
  const linkedJob = target && (target.type ?? "newsletter") === mode ? target : null;
  // Wait for the filtered results before dropping a selection outside them.
  const filterResolved = !loading && (!paged || agents.length > 0);
  useEffect(() => {
    if (linkKey && !linkedJob) return;
    // A link can point past the first page of a matching agent's results.
    if (paged && linkedJob && agents.includes(linkedJob.provider ?? "")) return;
    if (filterResolved && openItem && !itemInList) followLink(null);
  }, [filterResolved, openItem, itemInList, followLink, linkKey, linkedJob, agents, paged]);
  const displayJobs = linkedJob ? jobs.filter((job) => job._id !== linkedJob._id) : jobs;
  const activeJob = linkedJob ?? itemInList;
  const activeJobId = activeJob?.status === "awaiting" ? undefined : activeJob?._id;
  const onboarding = appSettingsRaw && !appSettingsRaw.onboarding?.doneAt;
  const overlayOpen = () =>
    capture ||
    paletteOpen ||
    helpOpen ||
    showSettings ||
    showMailbox ||
    contentModal ||
    sidebarOpen ||
    onboarding ||
    document.querySelector('[aria-modal="true"], dialog[open]');
  const pendingG = useRef<number | null>(null);
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    const prefix = pendingG.current;
    pendingG.current = null;
    if (e.defaultPrevented || e.isComposing || e.repeat || e.altKey) return;
    if (e.metaKey || e.ctrlKey) {
      if (e.key.toLowerCase() !== "k" || (!paletteOpen && overlayOpen())) return;
      e.preventDefault();
      setPaletteOpen((open) => !open);
      return;
    }
    if (e.key === "?" && helpOpen) {
      e.preventDefault();
      setHelpOpen(false);
      return;
    }
    if (showDraw || isTypingTarget(e.target) || isTypingTarget(document.activeElement)) return;
    if (overlayOpen()) return;
    // Some keyboards need Shift for digits and punctuation.
    if (/^[1-9]$/.test(e.key)) {
      const tab = numberedModes[Number(e.key) - 1];
      if (!tab) return;
      setMode(tab.key);
    } else if (e.key === "?") {
      setHelpOpen(true);
    } else if (e.key === "/") {
      if (searchRef.current) searchRef.current.focus();
      else setPaletteOpen(true);
    } else if (e.shiftKey) return;
    else if (prefix !== null && Date.now() - prefix < 1000 && (e.key === "d" || e.key === "h")) {
      if (e.key === "d") setMode("dashboard");
      else goHome();
    } else if (e.key === "g") {
      pendingG.current = Date.now();
    } else if (e.key === "c") {
      setCapture({});
    } else if (e.key === "e" && activeJobId && !showArchived) {
      followLink(null);
      void archiveJob({ jobId: activeJobId, afterReview: false });
    } else return;
    e.preventDefault();
  });
  const onPaste = useEffectEvent((e: ClipboardEvent) => {
    if (showDraw || overlayOpen() || isTypingTarget(e.target)) return;
    const files = Array.from(e.clipboardData?.items ?? [])
      .filter((item) => item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
    const text = e.clipboardData?.getData("text/plain") ?? "";
    if (!text.trim() && files.length === 0) return;
    e.preventDefault();
    setCapture({ text, files });
  });
  useEffect(() => {
    document.addEventListener("keydown", onKey);
    document.addEventListener("paste", onPaste);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("paste", onPaste);
    };
  }, []);

  const flushIfOpen = (id: Id<"jobs">) => {
    setSelection((current) => (current.item === id ? { item: null, linkKey: 0, reviewEdits: false } : current));
  };
  const renderJobRow = (job: Doc<"jobs">) => (
    <JobRow
      key={job._id}
      job={job}
      defaultExpanded={job._id === openItem}
      reviewEdits={job._id === openItem && reviewEdits}
      onContentClick={setContentModal}
      onDecline={setDeclined}
      onRetry={(id) => retryJob({ jobId: id })}
      onArchive={
        job.archived
          ? undefined
          : (id) => {
              flushIfOpen(id);
              archiveJob({ jobId: id, afterReview: false });
            }
      }
      onUnarchive={
        job.archived
          ? (id) => {
              flushIfOpen(id);
              unarchiveJob({ jobId: id });
            }
          : undefined
      }
      onDelete={(id) => {
        flushIfOpen(id);
        deleteJob({ jobId: id });
      }}
      onActiveChange={(open) => {
        if (!open) return flushIfOpen(job._id);
        if (openItem !== job._id) setSelection({ item: job._id, linkKey: 0, reviewEdits: false });
      }}
    />
  );

  const emptyMessage = {
    newsletter: {
      title: "Paste a newsletter URL or content to get started",
      sub: "AlphaSignal, TLDR, or any newsletter",
    },
    paper: { title: "Paste an arXiv link, DOI, or paper title", sub: "summarized by claude -p, no API key needed" },
    article: { title: "Paste an article URL or text", sub: "summarized by claude -p, no API key needed" },
    pr: { title: "", sub: "" },
  };

  const shell = (
    <div className="pb-[calc(52px+env(safe-area-inset-bottom))] sm:flex sm:pb-0">
      {latexMenu && <LatexContextMenu menu={latexMenu} onCopy={copyLatex} />}
      {contentModal && <ContentModal jobId={contentModal} onClose={() => setContentModal(null)} />}
      {showMailbox && <MailboxModal onClose={() => setShowMailbox(false)} />}
      {onboarding && <Onboarding />}
      {showSettings && <SettingsModal onClose={() => setShowSettings(false)} />}
      {helpOpen && <ShortcutsHelp tabs={numberedModes} onClose={() => setHelpOpen(false)} />}
      {capture && (
        <CaptureSheet
          seed={capture}
          defaultKind={captureKindFor(mode)}
          onClose={() => setCapture(null)}
          onDone={(kind) => {
            setCapture(null);
            const tab = CAPTURE_KINDS.find((k) => k.key === kind)!.tab;
            if (tab !== mode || showDraw) nav({ mode: tab, showDraw: false, drawingId: null });
          }}
        />
      )}
      {paletteOpen && (
        <CommandPalette
          modes={displayModes}
          onClose={() => setPaletteOpen(false)}
          onMode={(mode, research) => nav({ mode, research, showDraw: false, drawingId: null })}
          onCapture={() => setCapture({})}
          onSettings={() => setShowSettings(true)}
          onDraw={() => nav({ showDraw: true })}
          hrefFor={modeHref}
          onOpen={(item, mode) => nav({ mode, item, showDraw: false, drawingId: null })}
        />
      )}
      <Rail
        active={showDraw ? null : mode === "authors" ? "paper" : mode}
        onSelect={setMode}
        tabHref={modeHref}
        modes={displayModes}
        onCapture={() => setCapture({})}
        onSearch={() => setPaletteOpen(true)}
        onHome={goHome}
        footer={
          <>
            <button
              onClick={() => {
                setSidebarOpen(false);
                nav({ showDraw: !showDraw, drawingId: null });
              }}
              aria-pressed={showDraw}
              className={`p-2 transition-colors ${showDraw ? "text-rust" : "text-ink-3 hover:text-ink"}`}
              title="Draw"
            >
              <Pencil size={16} />
            </button>
            <button
              onClick={() => {
                setSidebarOpen(false);
                setShowSettings(true);
              }}
              className="p-2 text-ink-3 hover:text-ink"
              title="Settings"
            >
              <SettingsIcon size={16} />
            </button>
            <ThemeToggle />
            <button
              onClick={() => {
                setSidebarOpen(false);
                setHelpOpen(true);
              }}
              className="p-2 text-ink-3 hover:text-ink"
              title={`${uiLabel("shortcuts", uiLang)} (?)`}
            >
              <Keyboard size={16} />
            </button>
            {clerkEnabled && (
              <>
                <SignedOut>
                  <SignInButton mode="modal">
                    <button className="ml-auto text-[11px] text-ink-3">Sign in</button>
                  </SignInButton>
                </SignedOut>
                <SignedIn>
                  <UserButton appearance={{ elements: { avatarBox: "w-6 h-6" } }} />
                </SignedIn>
              </>
            )}
          </>
        }
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        onReorder={(nextEnabled) => {
          if (!appSettings) return;
          // Apply the new order synchronously so dnd-kit settles in place; the
          // Convex write persists it and the override clears once it round-trips.
          setOrderOverride(nextEnabled);
          // Splice the new visible order back into the full tabs list,
          // keeping disabled tabs at their existing positions relative to
          // the remaining enabled-position slots.
          const remaining = appSettings.tabs.filter((t) => !nextEnabled.includes(t.key as Mode));
          const next = [...nextEnabled.map((key) => ({ key, enabled: true })), ...remaining];
          void setTabsMutation({ tabs: next });
        }}
      />
      <div className="min-w-0 flex-1">
        <div className="max-w-4xl mx-auto px-4 pt-6 pb-10 sm:px-6 sm:pt-8">
          {declined && (
            <ScreenshotUndo
              key={declined.jobId}
              entry={declined}
              close={() => setDeclined((current) => (current === declined ? null : current))}
            />
          )}
          {showDraw ? (
            <DrawingsView
              activeId={activeDrawingId}
              onActiveIdChange={setActiveDrawingId}
              backHref={buildURL(viewState({ drawingId: null, showDraw: true }))}
            />
          ) : mode === "dashboard" ? (
            <DashboardView
              prData={prData}
              modes={displayModes}
              hrefFor={modeHref}
              onGo={(mode, research) => nav({ mode, research })}
            />
          ) : !visibleModes.length && !openItem && !focusResearch && !focusExpr && !focusPR && mode !== "authors" ? (
            <div className="py-16 text-center">
              <p className="serif text-xl text-ink-3">
                {uiLang === "ko" ? "모든 탭이 숨겨져 있어요." : "All tabs are hidden."}
              </p>
              <button className="mt-3 text-sm text-rust" onClick={() => setShowSettings(true)}>
                {uiLang === "ko" ? "설정에서 탭 선택" : "Choose tabs in Settings"}
              </button>
            </div>
          ) : mode === "feed" ? (
            <FeedView
              onOpen={(tab, item) => {
                if ((MODE_KEYS as readonly string[]).includes(tab)) nav({ mode: tab as Mode, item });
              }}
            />
          ) : mode === "research" ? (
            <ResearchView focusSlug={focusResearch} />
          ) : mode === "plan" ? (
            <PlansView />
          ) : mode === "diet" ? (
            <DietView />
          ) : mode === "vocab" ? (
            <VocabView focusId={focusExpr} />
          ) : mode === "insights" ? (
            <InsightsView />
          ) : mode === "workflows" ? (
            <Suspense fallback={<div className="panel text-ink-3">Loading…</div>}>
              <WorkflowsView ref={workflowEditor} lang={uiLang} />
            </Suspense>
          ) : mode === "usage" ? (
            <UsageView />
          ) : mode === "authors" ? (
            <AuthorsView subNav={<PaperSubNav active="authors" hrefFor={modeHref} onSelect={setMode} />} />
          ) : mode === "pr" ? (
            <div className="panel anim d2">
              <PRView prData={prData} focus={focusPR} />
            </div>
          ) : (
            <>
              {linkedJob && (
                <div key={linkKey} className="panel anim d1 mb-4 [&>.ruled]:border-b-0">
                  {renderJobRow(linkedJob)}
                </div>
              )}
              {mode === "paper" && <PaperSubNav active="paper" hrefFor={modeHref} onSelect={setMode} />}
              {mode === "article" && <FeedsButton />}
              <div className="flex flex-wrap items-center gap-2 mb-3">
                <button
                  onClick={toggleStats}
                  aria-expanded={showStats}
                  className="flex items-center gap-1.5 text-[12px] text-ink-3 hover:text-ink"
                >
                  {showStats ? <ChevronDown size={13} /> : <ChevronRight size={13} />} Stats
                </button>
                {chart && (
                  <button
                    className="mono text-[11px] text-rust hover:underline"
                    aria-label={uiLabel("clearChart", uiLang)}
                    onClick={() => setFilter(null)}
                  >
                    {chart.value} ✕
                  </button>
                )}
              </div>
              {showStats && chartsReady && (mode === "paper" || mode === "article") && (
                <ScoreDistribution
                  kind={mode}
                  {...scope}
                  selected={chart?.key === "score" ? chart.value : null}
                  onSelect={selectChart("score")}
                />
              )}
              {showStats && chartsReady && (mode === "paper" || mode === "article") && (
                <DateDistribution
                  kind={mode}
                  basis={mode === "paper" ? paperDateBasis : "created"}
                  onBasisChange={changeBasis}
                  selected={chart?.key === "date" ? chart.value : null}
                  onSelect={selectChart("date")}
                  {...scope}
                />
              )}
              {showStats && chartsReady && mode === "newsletter" && (
                <NewsletterDistribution
                  selected={chart?.key === "date" ? chart.value : null}
                  onSelect={selectChart("date")}
                  selectedSource={chart?.key === "source" ? chart.value : null}
                  onSelectSource={selectChart("source")}
                  {...scope}
                />
              )}

              {topics && (
                <TopicCards
                  key={mode}
                  topics={topics}
                  archived={showArchived}
                  selected={topicFilter?.value ?? null}
                  searching={isSearching && !isTopicFiltered}
                  onSelect={selectTopic}
                />
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div className="flex items-center gap-1 flex-1 min-w-[140px] mr-3">
                  <Search size={10} className="text-ink-4 shrink-0" />
                  <input
                    ref={searchRef}
                    type="text"
                    value={search}
                    onChange={(e) => changeSearch(e.target.value)}
                    placeholder="Filter... (/)"
                    className="bg-transparent outline-none mono text-[11px] text-ink-2 placeholder:text-ink-4 w-full border-b border-transparent focus:border-rule-light transition-colors"
                  />
                  {isSearching && (
                    <button className="text-xs text-rust whitespace-nowrap" onClick={() => changeSearch("")}>
                      {uiLang === "ko" ? "검색 지우기" : "Clear search"}
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap items-center justify-end gap-1">
                  <JobTotal total={effectiveCount} archived={showArchived} searching={isSearching} />
                  <AgentFilter counts={tally?.providers} selected={agents} onChange={setAgents} />
                  {topicFilter && topic && isSearching && (
                    <button
                      aria-pressed={topicFilter.scoped}
                      className="mono text-[11px] px-2 py-0.5 text-ink-3 hover:text-rust aria-pressed:text-rust aria-pressed:underline"
                      onClick={() => setFilter({ ...topicFilter, scoped: !topicFilter.scoped })}
                    >
                      {uiLang === "ko" ? "이 주제만" : "This topic only"}
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setSearchContent((v) => !v);
                    }}
                    className={`mono text-[11px] tracking-wider px-2 py-0.5 transition-colors ${searchContent ? "droplet text-rust" : "text-ink-4 hover:text-ink-3"} rounded-full`}
                    title={
                      searchContent
                        ? "Filter scope: title + summary + chat + full content"
                        : "Filter scope: title + summary + chat (click to also search content)"
                    }
                  >
                    <FileText size={10} className="inline mr-1" />
                    {searchContent ? "Detail on" : "Detail"}
                  </button>
                  {mode === "newsletter" && (
                    <button
                      onClick={() => setShowMailbox(true)}
                      className="mono text-[11px] tracking-wider px-2 py-0.5 text-ink-4 hover:text-ink-3 transition-colors rounded-full"
                      title="Open inbox of unread newsletters"
                    >
                      <Mail size={10} className="inline mr-1" />
                      Mailbox
                    </button>
                  )}
                  <button
                    onClick={() => {
                      toggleArchived(!showArchived);
                    }}
                    className={`mono text-[11px] tracking-wider px-2 py-0.5 transition-colors ${showArchived ? "droplet text-rust" : "text-ink-4 hover:text-ink-3"} rounded-full`}
                  >
                    <Archive size={10} className="inline mr-1" />
                    {showArchived ? "Viewing archived" : "Archived"}
                  </button>
                </div>
              </div>

              {displayJobs.length > 0 || (paged && jobsStatus === "CanLoadMore") ? (
                <div className="panel anim d3">
                  <div className="[&>.ruled:last-child]:border-b-0">{displayJobs.map(renderJobRow)}</div>
                  {paged && (
                    <div ref={jobsSentinelRef} className="py-6 text-center mono text-[10px] tracking-wider text-ink-4">
                      {jobsStatus === "LoadingMore"
                        ? "loading…"
                        : jobsStatus === "Exhausted" && effectiveCount !== undefined
                          ? `${jobs.length} of ${effectiveCount}`
                          : ""}
                    </div>
                  )}
                </div>
              ) : loading ? (
                <JobListSkeleton count={4} />
              ) : linkedJob ? null : search.trim() ? (
                <div className="text-center py-16 anim d3">
                  <p className="serif text-xl text-ink-3">No matches for "{search.trim()}"</p>
                  <p className="mono text-xs text-ink-4 mt-2">
                    searched title, summaries, chat{searchContent ? ", and full content" : ""}
                  </p>
                </div>
              ) : isTopicFiltered ? (
                <p className="py-10 text-center text-sm text-ink-3">
                  {uiLang === "ko" ? "이 주제에 항목이 없어요." : "No items in this topic."}
                </p>
              ) : openItem ? null : chart || agents.length ? (
                <p className="text-center py-16 serif text-xl text-ink-3">{uiLabel("noFilterMatches", uiLang)}</p>
              ) : (
                <div className="text-center py-16 anim d3">
                  <p className="serif text-xl text-ink-3">{emptyMessage[mode].title}</p>
                  <p className="mono text-xs text-ink-4 mt-2">{emptyMessage[mode].sub}</p>
                </div>
              )}
            </>
          )}
        </div>
      </div>
      <TabBar
        onHome={goHome}
        onDashboard={() => setMode("dashboard")}
        onSearch={() => setPaletteOpen(true)}
        onCapture={() => setCapture({})}
        onDraw={() => nav({ showDraw: !showDraw, drawingId: null })}
        onMenu={() => setSidebarOpen(true)}
        active={
          showDraw ? "draw" : mode === "dashboard" ? "dashboard" : mode === displayModes[0]?.key ? "home" : undefined
        }
      />
    </div>
  );
  return <UiLanguageContext.Provider value={uiLang}>{shell}</UiLanguageContext.Provider>;
}
