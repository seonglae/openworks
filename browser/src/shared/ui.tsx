import { AgentIcon } from "../AgentIcons";
import { useUiText } from "./useUiText";

// Rows outside the viewport skip layout and paint, which is most of the win of
// a virtualized grid. Unlike virtualization the rows stay in the DOM, so
// find-in-page, expand state, and anchor links keep working.
export const OFFSCREEN_SKIP = "content-visibility-auto";

// Modifier / middle clicks fall through to the anchor so the browser opens a
// new tab; a plain click never reloads the page.
export function isModifiedClick(e: React.MouseEvent) {
  return e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0;
}

export function isTypingTarget(el: EventTarget | null): boolean {
  return (
    el instanceof HTMLElement &&
    (el.isContentEditable ||
      Boolean(el.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')))
  );
}

// Keep the buttons in place as counts change. A selected agent with no
// remaining rows must still be available to deselect.
const agentOrder = ["claude", "gemini", "antigravity", "codex"];
export function AgentFilter({
  counts,
  selected,
  onChange,
}: {
  counts?: Record<string, number>;
  selected: string[];
  onChange: (providers: string[]) => void;
}) {
  const { t, lang } = useUiText();
  const names = new Set([...Object.keys(counts ?? {}), ...selected]);
  if (!names.size) return null;
  const known = agentOrder.filter((name) => names.has(name));
  const others = [...names].filter((name) => !agentOrder.includes(name)).sort();
  return (
    <div role="group" aria-label={t("filterByAgent")} className="flex flex-wrap items-center gap-1">
      {[...known, ...others].map((agent) => {
        const active = selected.includes(agent);
        const count = counts && Object.hasOwn(counts, agent) ? counts[agent] : 0;
        return (
          <button
            key={agent}
            aria-pressed={active}
            title={t("processedBy", agent)}
            className={`mono flex items-center gap-1 rounded-full px-2 py-1 text-[11px] transition-colors ${active ? "droplet text-rust" : "text-ink-3 hover:text-ink"}`}
            onClick={() => onChange(active ? selected.filter((name) => name !== agent) : [...selected, agent])}
          >
            <span aria-hidden>
              <AgentIcon provider={agent} size={11} />
            </span>
            {agent === "antigravity" ? "agy" : agent}
            {counts && <span className="opacity-80">{count.toLocaleString(lang)}</span>}
          </button>
        );
      })}
      {selected.length > 0 && (
        <button
          className="px-1 text-xs text-rust"
          aria-label={t("showAllAgents")}
          title={t("showAllAgents")}
          onClick={() => onChange([])}
        >
          ✕
        </button>
      )}
    </div>
  );
}

// Footer under a paginated list. Doubles as the infinite-scroll sentinel, so
// it takes the ref `useInfiniteScroll` returns. The empty state stays with the
// list itself, since each one words it differently.
export function PaginationFooter({
  status,
  count,
  sentinelRef,
}: {
  status: string;
  count: number;
  sentinelRef: React.Ref<HTMLDivElement>;
}) {
  return (
    <div ref={sentinelRef} className="py-6 text-center mono text-[11px] tracking-wider text-ink-4">
      {status === "LoadingFirstPage" || status === "LoadingMore"
        ? "loading…"
        : status === "Exhausted" && count > 0
          ? `${count} shown`
          : ""}
    </div>
  );
}

// Generic skeleton block — rows of pulsing bars. Used in place of text
// "Loading..." indicators across the app.
export function BlockSkeleton({ rows = 3, className = "" }: { rows?: number; className?: string }) {
  return (
    <div className={`space-y-1.5 ${className}`} aria-busy="true">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="h-3 bg-ink/[0.07] animate-pulse rounded" style={{ width: `${100 - i * 12}%` }} />
      ))}
    </div>
  );
}
