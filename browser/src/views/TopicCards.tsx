import { useState } from "react";
import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../convex/_generated/api";
import { useUiText } from "../shared/useUiText";

const collapsedSize = 6;

export function TopicCards({
  topics,
  archived,
  selected,
  searching,
  onSelect,
}: {
  topics: FunctionReturnType<typeof api.topics.list>;
  archived: boolean;
  selected: string | null;
  searching: boolean;
  onSelect: (id: string | null) => void;
}) {
  const { lang } = useUiText();
  const [expanded, setExpanded] = useState(false);
  const rows = topics.filter((topic) => (archived ? topic.archivedCount : topic.count) > 0);
  // The last archive or a merge can empty the selection. Leave Clear in reach.
  if (!selected && rows.length < 2) return null;
  const shown = expanded ? rows : rows.slice(0, collapsedSize);
  const current = rows.find((topic) => topic._id === selected);
  if (current && !shown.includes(current)) shown[shown.length - 1] = current;
  const ko = lang === "ko";

  return (
    <section className="panel mb-3 anim d2" aria-label={ko ? "주제" : "Topics"}>
      <div className="flex items-center gap-3 text-xs mb-2">
        <h2 className="text-ink-2">{ko ? "주제" : "Topics"}</h2>
        {selected && searching && (
          <span className="text-ink-3">{ko ? "모든 주제 검색 중" : "Searching all topics"}</span>
        )}
        {selected && (
          <button className="text-rust hover:underline" onClick={() => onSelect(null)}>
            {ko ? "주제 해제" : "Clear topic"}
          </button>
        )}
        {rows.length > collapsedSize && (
          <button
            className="ml-auto text-ink-3 hover:text-rust"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded
              ? ko
                ? "접기"
                : "Fewer"
              : ko
                ? `${rows.length - collapsedSize}개 더 보기`
                : `${rows.length - collapsedSize} more`}
          </button>
        )}
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
        {shown.map((topic) => {
          const active = !searching && topic._id === selected;
          return (
            <button
              key={topic._id}
              aria-pressed={active}
              title={topic.recent.map((row) => row.title).join("\n")}
              onClick={() => onSelect(active ? null : topic._id)}
              className={`droplet rounded-xl text-left px-3 py-2 hover:brightness-105 ${active ? "ring-1 ring-rust/50 text-rust" : "text-ink-2"}`}
            >
              <span className="flex items-baseline gap-1.5 justify-between">
                <span className="text-xs line-clamp-2 break-words">{topic.label}</span>
                <span className="mono text-[11px]">{archived ? topic.archivedCount : topic.count}</span>
              </span>
              <span className="block mt-1 truncate text-[11px] text-ink-3">{topic.recent[0]?.title}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
