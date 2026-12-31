import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const convex = vi.hoisted(() => ({
  calls: [] as [string, unknown][],
  connectors: [] as unknown[],
  envNotion: false,
  settings: {} as Record<string, unknown>,
}));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  const name = (ref: unknown) => getFunctionName(ref as never);
  return {
    useQuery: (ref: unknown) => {
      if (name(ref) === "settings:get") return convex.settings;
      if (name(ref) === "connectors:list") return convex.connectors;
      if (name(ref) === "connectors:hasEnvNotion") return convex.envNotion;
      return null;
    },
    useMutation: (ref: unknown) => async (args: unknown) => void convex.calls.push([name(ref), args]),
    useAction: (ref: unknown) => async () =>
      name(ref) === "notion:searchPages" ? [{ id: "01234567-89ab-cdef-0123-456789abcdef", title: "Drafts" }] : null,
  };
});

import { Onboarding } from "../src/Onboarding";
import { ConnectionsSection } from "../src/Connections";

const fresh = () => ({
  _id: null,
  tabs: [
    { key: "article", enabled: true },
    { key: "vocab", enabled: false },
  ],
  onboarding: undefined,
});

const click = async (text: string) => {
  await act(async () => {
    fireEvent.click(screen.getByText(text));
  });
};

afterEach(() => {
  convex.calls = [];
  convex.connectors = [];
  convex.envNotion = false;
  window.history.replaceState(null, "", "/");
});

it("lets Settings use the deployment token to manage exclusions without pasting it", async () => {
  const { rerender } = render(<ConnectionsSection lang="en" />);
  fireEvent.click(screen.getAllByText("Notion")[0]);
  expect(screen.queryByText("Use NOTION_TOKEN")).toBeNull();
  convex.envNotion = true;
  rerender(<ConnectionsSection lang="en" />);
  await click("Use NOTION_TOKEN");
  expect(convex.calls).toEqual([["connectors:adoptEnvNotion", {}]]);
  convex.connectors = [{ type: "notion", status: "connected", auth: "env", name: "Notion" }];
  rerender(<ConnectionsSection lang="en" />);
  expect(screen.getByText("Excluded pages")).toBeVisible();
  expect(screen.queryByText("Use NOTION_TOKEN")).toBeNull();
});

it("lets a connected workspace exclude a page and allow writes again in Settings", async () => {
  const id = "0123456789abcdef0123456789abcdef";
  convex.connectors = [
    { type: "notion", status: "connected", name: "Notes", config: { excludePages: [{ id, name: "Journal" }] } },
  ];
  render(<ConnectionsSection lang="en" />);
  fireEvent.click(screen.getAllByText("Notion")[0]);
  expect(screen.getByText("Journal")).toBeVisible();
  const page = "https://www.notion.so/Reading-123456789abcdef0123456789abcdef0";
  fireEvent.change(screen.getByPlaceholderText("Page or database URL or ID"), { target: { value: page } });
  await click("Exclude");
  expect(convex.calls.at(-1)).toEqual(["connectors:setNotionExclusion", { page, excluded: true }]);
  await click("Allow writes");
  expect(convex.calls.at(-1)).toEqual(["connectors:setNotionExclusion", { page: id, excluded: false }]);
});

it("explains which Notion pages need their own exclusion in both languages", () => {
  convex.connectors = [{ type: "notion", status: "connected", name: "Notes" }];
  const { rerender } = render(<ConnectionsSection lang="en" />);
  fireEvent.click(screen.getAllByText("Notion")[0]);
  expect(screen.getByText(/database.*existing pages and subpages separately/i)).toBeVisible();
  rerender(<ConnectionsSection lang="ko" />);
  expect(screen.getByText(/데이터베이스.*하위 페이지는 따로 제외/)).toBeVisible();
});

describe("the first-run onboarding", () => {
  it("asks the language first, then what comes in and goes out, connects those, then which tabs to keep", async () => {
    convex.settings = fresh();
    render(<Onboarding />);
    expect(screen.getByText("Language")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getAllByText("한국어")[0]);
    });
    expect(convex.calls.at(-1)).toEqual(["settings:setUiLanguage", { uiLanguage: "ko" }]);
    await act(async () => {
      fireEvent.click(screen.getAllByText("日本語")[0]);
    });
    expect(convex.calls.at(-1)).toEqual(["settings:setLanguage", { language: "ja" }]);
    await click("Next");

    expect(screen.getByText("What comes in?")).toBeTruthy();
    await click("Gmail");
    await click("Next");
    expect(convex.calls.at(-1)).toEqual(["settings:saveOnboarding", { inputs: ["links", "gmail"], outputs: [] }]);

    expect(screen.getByText("Where does it go?")).toBeTruthy();
    await click("Notion");
    await click("Next");
    expect(screen.getByText("Sign in with Notion")).toBeTruthy();
    expect(screen.getByText("Check")).toBeTruthy();
    expect(screen.queryByText(/auth login/)).toBeNull();

    await click("Next");
    await click("Vocab");
    expect(convex.calls.at(-1)).toEqual([
      "settings:setTabs",
      {
        tabs: [
          { key: "article", enabled: true },
          { key: "vocab", enabled: true },
        ],
      },
    ]);
    await click("Start");
    expect(convex.calls.at(-1)).toEqual([
      "settings:saveOnboarding",
      { inputs: ["links", "gmail"], outputs: ["notion"], done: true },
    ]);
  });

  it("speaks the language the deployment is set to", () => {
    convex.settings = { ...fresh(), uiLanguage: "ko" };
    render(<Onboarding />);
    expect(screen.getByText("언어")).toBeTruthy();
    expect(screen.getByText("다음")).toBeTruthy();
  });

  it("resumes at the connect step when a Notion sign-in returns", async () => {
    convex.settings = { ...fresh(), onboarding: { inputs: ["links"], outputs: ["notion"] } };
    window.history.replaceState(null, "", "/?connector=notion");
    render(<Onboarding />);
    expect(screen.getByRole("heading", { name: "Connect" })).toBeTruthy();
    expect(screen.queryByLabelText("Suggestion language")).toBeNull();
    expect(window.location.search).toBe("");
  });

  it.each(["connected", "error"])("can disconnect a deployment token while its status is %s", async (status) => {
    convex.connectors = [{ _id: "n", name: "Notebook", type: "notion", auth: "env", status }];
    convex.settings = { ...fresh(), onboarding: { inputs: ["links"], outputs: ["notion"] } };
    window.history.replaceState(null, "", "/?connector=notion");
    render(<Onboarding />);
    if (status === "connected") await click("Connect another way");
    expect(screen.getByText("Sign in with Notion")).toBeTruthy();
    await click("Disconnect");
    expect(convex.calls.at(-1)).toEqual(["connectors:remove", { id: "n" }]);
  });

  it("sets a separate language and adds and removes page exclusions on a connected output", async () => {
    const blocked = { id: "b", name: "Private" };
    convex.connectors = [
      {
        _id: "n",
        name: "Notebook",
        type: "notion",
        auth: "token",
        status: "connected",
        config: { language: "ja", rootPageId: "root", excludePages: [blocked] },
      },
    ];
    convex.settings = { ...fresh(), onboarding: { inputs: ["links"], outputs: ["notion"] } };
    window.history.replaceState(null, "", "/?connector=notion");
    render(<Onboarding />);
    const select = screen.getByLabelText("Suggestion language");
    expect(select).toHaveValue("ja");
    await act(async () => {
      fireEvent.change(select, { target: { value: "ko" } });
    });
    expect(convex.calls.at(-1)).toEqual(["connectors:setNotionConfig", { language: "ko" }]);
    fireEvent.change(screen.getByPlaceholderText("Page name"), { target: { value: "Drafts" } });
    await click("Search");
    await click("Exclude Drafts");
    expect(convex.calls.at(-1)).toEqual([
      "connectors:setNotionExclusion",
      { page: "01234567-89ab-cdef-0123-456789abcdef", name: "Drafts", excluded: true },
    ]);
    await click("Allow writes");
    expect(convex.calls.at(-1)).toEqual(["connectors:setNotionExclusion", { page: blocked.id, excluded: false }]);
    await click("Clear root");
    expect(convex.calls.at(-1)).toEqual(["connectors:setNotionConfig", { rootPageId: "" }]);
  });
});
