import { REJECT_REASONS, type RejectReason } from "@openworks/domain";
import { useId, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef } from "react";
import { useUiText } from "./useUiText.ts";

type Props = Omit<ComponentPropsWithoutRef<"button">, "onClick" | "onBlur" | "type"> & {
  onReject: (reason: RejectReason) => void;
};

// The group takes its own line in the action row so the proposed text stays visible.
export function RejectReasonPicker({ onReject, ...button }: Props) {
  const { t, lang } = useUiText();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();

  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    if (!open) return;
    const group = panel.current!;
    const choices = group.querySelectorAll("button");
    choices[0].focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
      const choice = choices[Number(event.key) - 1];
      if (!choice && event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (choice) choice.click();
      else close();
    };
    const outside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!group.contains(target) && !trigger.current?.contains(target)) close();
    };
    window.addEventListener("keydown", handleKey, true);
    document.addEventListener("click", outside, true);
    return () => {
      window.removeEventListener("keydown", handleKey, true);
      document.removeEventListener("click", outside, true);
    };
  }, [open]);

  return (
    <>
      <button
        {...button}
        type="button"
        ref={trigger}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => (open ? close() : setOpen(true))}
        onBlur={({ relatedTarget }) => {
          if (!panel.current?.contains(relatedTarget)) setOpen(false);
        }}
      />
      {open && (
        <div
          ref={panel}
          id={id}
          lang={lang}
          role="group"
          aria-labelledby={`${id}-label`}
          className="order-last w-full min-w-0 basis-full rounded-xl border border-rule bg-paper p-2 text-ink"
          onKeyDown={(event) => event.stopPropagation()}
          onBlur={({ relatedTarget, currentTarget }) => {
            if (relatedTarget && relatedTarget !== trigger.current && !currentTarget.contains(relatedTarget)) {
              setOpen(false);
            }
          }}
        >
          <p id={`${id}-label`} className="mb-1 text-xs font-medium text-ink-2">
            {t("whyReject")}
          </p>
          <div className="grid grid-cols-2 gap-1 lg:grid-cols-4">
            {REJECT_REASONS.map((reason, i) => (
              <button
                key={reason}
                type="button"
                aria-keyshortcuts={String(i + 1)}
                className="flex min-h-11 items-center gap-1.5 rounded-lg bg-paper-warm px-2 text-left text-[13px] hover:bg-rust-dim focus-visible:outline-2 focus-visible:outline-rust"
                onClick={() => {
                  close();
                  onReject(reason);
                }}
              >
                <kbd aria-hidden="true" className="mono text-xs text-ink-3">
                  {i + 1}
                </kbd>
                {t(reason)}
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
