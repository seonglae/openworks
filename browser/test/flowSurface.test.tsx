import { fireEvent, render, screen } from "@testing-library/react";
import { ReactFlow, type ReactFlowInstance } from "@xyflow/react";
import { afterEach, expect, it, vi } from "vitest";
import { Canvas } from "../src/views/workflows/Canvas";
import { newWorkflow } from "../src/views/workflows/editor";

vi.mock("@xyflow/react", () => ({ ReactFlow: vi.fn(() => null) }));
afterEach(() => vi.unstubAllGlobals());

it("refits the workflow on wrapper resize with the same zoom limits as initial and manual fit", () => {
  const observe = vi.fn();
  const disconnect = vi.fn();
  let resize!: () => void;
  vi.stubGlobal("ResizeObserver", function (callback: () => void) {
    resize = callback;
    return { observe, disconnect };
  });

  const { unmount } = render(
    <Canvas doc={newWorkflow()} problems={[]} selection={{}} select={vi.fn()} remove={vi.fn()} />,
  );
  expect(observe).toHaveBeenCalledWith(screen.getByLabelText("Workflow canvas"));
  const { onInit, fitView, fitViewOptions } = vi.mocked(ReactFlow).mock.calls[0][0];
  expect(fitView).toBe(true);
  expect(fitViewOptions).toMatchObject({ minZoom: 0.6, maxZoom: 1 });
  const flow: Pick<ReactFlowInstance, "fitView"> = { fitView: vi.fn() };
  onInit!(flow as ReactFlowInstance);
  resize();
  expect(flow.fitView).toHaveBeenCalledExactlyOnceWith(fitViewOptions);
  fireEvent.click(screen.getByRole("button", { name: "Fit" }));
  expect(flow.fitView).toHaveBeenNthCalledWith(2, fitViewOptions);
  unmount();
  expect(disconnect).toHaveBeenCalledOnce();
});
