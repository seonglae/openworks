import { X } from "lucide-react";
import type { MODES } from "../modes";
import { useUiText } from "../useUiText";
import { useDialog } from "./useDialog";

export function ShortcutsHelp({ tabs, onClose }: { tabs: typeof MODES; onClose: () => void }) {
  const dialog = useDialog(onClose);
  const { lang, t } = useUiText();
  const ko = lang === "ko";
  const keys = [
    ["g d", t("dashboard")],
    ["g h", tabs.length ? `${ko ? "홈" : "Home"} · ${tabs[0].label}` : t("settings")],
    ...tabs.map((tab, index) => [String(index + 1), tab.label]),
    ["⌘K / Ctrl K", ko ? "검색 및 이동" : "Search for items, tabs and actions"],
    ["/", ko ? "목록 필터 또는 검색" : "Focus the list filter or open Search"],
    ["↑ ↓", ko ? "검색 결과 이동" : "Move through search results"],
    ["Enter", ko ? "선택한 결과 열기" : "Open the selected result"],
    ["c", ko ? "추가" : "Add an item"],
    ["e", ko ? "열린 항목 보관" : "Archive the open reading item"],
    ["1–4", ko ? "거절 이유 선택 메뉴에서 선택" : "Choose a reason when rejecting an edit"],
    ["Esc", ko ? "닫기" : "Close a dialog"],
    ["?", ko ? "단축키 목록 열기 또는 닫기" : "Show or hide this list"],
  ];
  return (
    <div className="fixed inset-0 z-[70] grid place-items-center bg-ink/30 p-4" onClick={onClose}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t("shortcuts")}
        className="glass-strong w-full max-w-md max-h-[85dvh] overflow-y-auto rounded-2xl p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="serif text-xl">{t("shortcuts")}</h2>
          <button onClick={onClose} aria-label={t("close")} className="p-1 text-ink-3 hover:text-ink">
            <X size={16} />
          </button>
        </div>
        <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-2 text-[13px] text-ink-2">
          {keys.map(([key, action]) => (
            <div key={key} className="contents">
              <dt>
                <kbd className="mono rounded border border-rule px-1.5 py-0.5 text-[11px]">{key}</kbd>
              </dt>
              <dd>{action}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
