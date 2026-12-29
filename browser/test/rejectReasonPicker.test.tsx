import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { RejectReasonPicker } from "../src/shared/RejectReasonPicker.tsx";

function setup() {
  const decide = vi.fn();
  render(
    <div style={{ width: 375 }}>
      <RejectReasonPicker onReject={decide}>Reject</RejectReasonPicker>
      <input aria-label="Search" />
    </div>,
  );
  const trigger = screen.getByRole("button", { name: "Reject" });
  fireEvent.click(trigger);
  const group = screen.getByRole("group", { name: "Why reject?" });
  return { decide, trigger, group };
}

describe("rejecting a suggestion", () => {
  it("focuses the first of four named buttons, then returns focus after one click", () => {
    const { decide, trigger, group } = setup();
    expect(trigger).toHaveAttribute("aria-controls", group.id);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(decide).not.toHaveBeenCalled();
    const buttons = within(group).getAllByRole("button");
    expect(buttons).toHaveLength(4);
    expect(buttons[0]).toHaveFocus();
    expect(buttons[0]).toHaveAccessibleName("Wrong fact");
    fireEvent.click(within(group).getByRole("button", { name: "Duplicate" }));
    expect(decide).toHaveBeenCalledExactlyOnceWith("duplicate");
    expect(group).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
  });

  it.each([
    ["1", "wrong-fact"],
    ["2", "not-worth-it"],
    ["3", "wrong-place"],
    ["4", "duplicate"],
  ])("takes %s only while open and consumes the shortcut", (key, reason) => {
    const { decide, trigger, group } = setup();
    expect(within(group).getAllByRole("button")[Number(key) - 1]).toHaveAttribute("aria-keyshortcuts", key);
    const otherShortcut = vi.fn();
    document.addEventListener("keydown", otherShortcut);
    try {
      fireEvent.keyDown(document.activeElement!, { key });
      expect(otherShortcut).not.toHaveBeenCalled();
      expect(trigger).toHaveFocus();
      fireEvent.keyDown(trigger, { key });
      expect(otherShortcut).toHaveBeenCalledOnce();
      expect(decide).toHaveBeenCalledExactlyOnceWith(reason);
    } finally {
      document.removeEventListener("keydown", otherShortcut);
    }
  });

  it("cancels on Escape and ignores modified digits", () => {
    const { decide, trigger, group } = setup();
    fireEvent.keyDown(group, { key: "2", ctrlKey: true });
    expect(group).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(group).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(decide).not.toHaveBeenCalled();
  });

  it("cancels on an outside click", () => {
    const { trigger, group, decide } = setup();
    fireEvent.click(document.body);
    expect(group).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(decide).not.toHaveBeenCalled();
  });

  it.each([false, true])("releases shortcuts on leaving for a field (via trigger: %s)", (viaTrigger) => {
    const { decide, group, trigger } = setup();
    const input = screen.getByRole("textbox");
    if (viaTrigger) act(() => trigger.focus());
    act(() => input.focus());
    fireEvent.keyDown(input, { key: "1" });
    expect(input).toHaveFocus();
    expect(group).not.toBeInTheDocument();
    expect(decide).not.toHaveBeenCalled();
  });
});
