import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import App from "../src/App";

vi.mock("convex/react", () => import("../demo/convex-stub"));
vi.mock("../src/DrawingsView", () => ({ DrawingsView: () => null }));

it("opens a recent review from the demo Dashboard without a deployment", async () => {
  window.history.replaceState(null, "", "/?tab=dashboard");
  render(<App />);
  expect(await screen.findByText("Open PRs")).toBeVisible();
  expect(screen.getByText("Projects")).toBeVisible();
  fireEvent.click(screen.getByRole("link", { name: /Workshop batch/ }));
  expect(window.location.search).toContain("research=workshop-batch");
  expect(screen.getByRole("button", { name: "Reviews" })).toHaveClass("text-rust");
  expect(screen.getByText("Workshop batch, second round")).toBeVisible();
});
